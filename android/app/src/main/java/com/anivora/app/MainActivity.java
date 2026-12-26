package com.anivora.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.media.AudioAttributes;
import android.media.MediaScannerConnection;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Debug;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.provider.MediaStore;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.util.Log;
import android.view.Display;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.WebViewListener;
import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private volatile long adClickArmedUntil = 0L;
    private static final int REQ_POST_NOTIFICATIONS = 1001;
    private static final int REQ_STORAGE_PERMISSION = 1002;
    private static final int REQ_RECORD_AUDIO = 1003;
    private static final String OFFICIAL_PACKAGE_NAME = "com.anivora.app";
    private static final String ANIVORA_CHANNEL_ID = "anivora_alerts_channel";
    private static final String ANIVORA_HEADSUP_CHANNEL_ID = "anivora_heads_up_alerts_v3";
    private static final String ANIVORA_DOWNLOAD_CHANNEL_ID = "anivora_downloads_channel";

    private volatile String pendingNotificationMediaId = null;
    private volatile String pendingNotificationActionUrl = null;
    private volatile String pendingNotificationMediaTitle = null;
    private TextToSpeech hindiTts;
    private boolean ttsReady = false;
    private SpeechRecognizer nativeSpeechRecognizer;
    private volatile boolean voiceListeningActive = false;
    private volatile boolean awaitingVoiceIntentResult = false;
    private volatile boolean awaitingVoicePermissionResult = false;
    private volatile String pendingVoiceLang = null;
    private volatile long activeVoiceSessionId = 0L;
    private PermissionRequest pendingWebAudioPermissionRequest = null;
    private ActivityResultLauncher<Intent> voiceIntentLauncher;
    private volatile boolean nativeFullscreenActive = false;
    private volatile boolean playbackWakeLockActive = false;
    private volatile boolean mediaSessionPlaybackActive = false;
    private BroadcastReceiver mediaActionReceiver = null;
    private boolean mediaReceiverRegistered = false;
    private volatile String webViewUserAgent = null;

    private final ExecutorService downloadExecutor = Executors.newFixedThreadPool(2);
    // FIX: notification images ab download threads ke peeche block nahi honge
    private final ExecutorService imageExecutor = Executors.newSingleThreadExecutor();
    private final ConcurrentHashMap<String, AtomicBoolean> activeDownloadCancels = new ConcurrentHashMap<>();
    private final AtomicBoolean apkUpdateInFlight = new AtomicBoolean(false);
    private volatile File pendingUpdateApkFile = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(com.codetrixstudio.capacitor.GoogleAuth.GoogleAuth.class);
        super.onCreate(savedInstanceState);
        // Clear AppTheme.NoActionBarLaunch @drawable/splash window background so no large splash icon shows behind the video player
        try {
            getWindow().setBackgroundDrawable(new ColorDrawable(Color.BLACK));
        } catch (Exception ignored) {
        }
        // Strictly disable WebView remote inspection in all builds
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            WebView.setWebContentsDebuggingEnabled(false);
        }
        if (!verifyReleaseIntegrity()) {
            finishAffinity();
            return;
        }
        if (isAndroidTvDevice()) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
        }
        configurePreferred90FpsDisplayMode();
        configureDarkSystemBars();
        registerVoiceIntentLauncher();
        configureWebViewForSmoothPlayback();
        registerHardwareBackHandler();
        registerWebViewCrashRecovery();
        registerNativeMediaActionReceiver();
        handleIncomingNotificationIntent(getIntent());
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (isFinishing() || isDestroyed()) return;
            createPublicLockScreenNotificationChannel();
            createDownloadNotificationChannel();
            requestAndroidNotificationPermissionIfNeeded();
            initHindiTextToSpeech();
        }, 650L);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingNotificationIntent(intent);
    }

    private void handleIncomingNotificationIntent(Intent intent) {
        if (intent == null) return;
        try {
            final String mediaId = intent.getStringExtra("notification_media_id");
            final String actionUrl = intent.getStringExtra("notification_action_url");
            final String mediaTitle = intent.getStringExtra("notification_media_title");
            Uri dataUri = intent.getData();

            String resolvedMediaId = (mediaId != null && !mediaId.trim().isEmpty()) ? mediaId.trim() : "";
            String resolvedActionUrl = (actionUrl != null && !actionUrl.trim().isEmpty()) ? actionUrl.trim() : "";
            String resolvedMediaTitle = (mediaTitle != null && !mediaTitle.trim().isEmpty()) ? mediaTitle.trim() : "";

            if (dataUri != null) {
                String openMediaParam = dataUri.getQueryParameter("openMedia");
                if (openMediaParam != null && !openMediaParam.trim().isEmpty()) {
                    resolvedMediaId = openMediaParam.trim();
                }
                if (resolvedActionUrl.isEmpty()) {
                    resolvedActionUrl = dataUri.toString();
                }
            }

            if (!resolvedMediaId.isEmpty() || !resolvedActionUrl.isEmpty()) {
                dispatchNotificationClickToWebView(resolvedMediaId, resolvedActionUrl, resolvedMediaTitle);
            }
        } catch (Exception ignored) {
        }
    }

    private void dispatchNotificationClickToWebView(String mediaId, String actionUrl, String mediaTitle) {
        pendingNotificationMediaId = mediaId;
        pendingNotificationActionUrl = actionUrl;
        pendingNotificationMediaTitle = mediaTitle;

        runOnUiThread(() -> {
            try {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    WebView webView = getBridge().getWebView();
                    String safeMediaIdJs = JSONObject.quote(mediaId != null ? mediaId : "");
                    String safeActionUrlJs = JSONObject.quote(actionUrl != null ? actionUrl : "");
                    String safeTitleJs = JSONObject.quote(mediaTitle != null ? mediaTitle : "");

                    String js = "try { window.dispatchEvent(new CustomEvent('anivora-open-media', { detail: { " +
                            "itemId: " + safeMediaIdJs + ", " +
                            "animeId: " + safeMediaIdJs + ", " +
                            "actionUrl: " + safeActionUrlJs + ", " +
                            "url: " + safeActionUrlJs + ", " +
                            "mediaTitle: " + safeTitleJs + ", " +
                            "autoPlay: true } })); } catch(e) {}";
                    webView.evaluateJavascript(js, null);
                }
            } catch (Exception ignored) {
            }
        });
    }

    public boolean isAndroidTvDevice() {
        try {
            android.app.UiModeManager uiModeManager = (android.app.UiModeManager) getSystemService(UI_MODE_SERVICE);
            if (uiModeManager != null && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) {
                return true;
            }
            return getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK)
                    || getPackageManager().hasSystemFeature("android.hardware.type.television");
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    public boolean dispatchKeyEvent(android.view.KeyEvent event) {
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                WebView wv = getBridge().getWebView();
                if (!wv.hasFocus()) {
                    wv.requestFocus();
                }
            }
        } catch (Exception ignored) {
        }
        return super.dispatchKeyEvent(event);
    }

    /**
     * Lightweight release-mode integrity guard:
     * verifies the official package ID and blocks repackaged/debuggable release runs.
     */
    private boolean verifyReleaseIntegrity() {
        try {
            if (!OFFICIAL_PACKAGE_NAME.equals(getPackageName())) {
                return false;
            }
            if (!BuildConfig.DEBUG) {
                boolean isDebuggableFlagSet =
                        (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
                if (isDebuggableFlagSet || Debug.isDebuggerConnected() || Debug.waitingForDebugger()) {
                    return false;
                }
            }
            return true;
        } catch (Exception ignored) {
            return BuildConfig.DEBUG;
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        repaintWebViewAfterResume();
        configurePreferred90FpsDisplayMode();
        if (!nativeFullscreenActive) {
            configureDarkSystemBars();
        }
        if (nativeFullscreenActive || playbackWakeLockActive) {
            try {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } catch (Exception ignored) {
            }
        }
        File pendingApk = pendingUpdateApkFile;
        if (pendingApk != null && pendingApk.exists()) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls()) {
                pendingUpdateApkFile = null;
                launchApkPackageInstaller(pendingApk);
            }
        }
    }

    // Returning from the browser (ad tap) can leave parts of the page blank until
    // WebView redraws. Hiding and showing it forces that redraw; scroll and page state stay.
    private void repaintWebViewAfterResume() {
        if (nativeFullscreenActive || getBridge() == null) return;
        final WebView webView = getBridge().getWebView();
        if (webView == null) return;
        webView.postDelayed(() -> {
            if (isFinishing() || isDestroyed() || nativeFullscreenActive) return;
            webView.setVisibility(View.INVISIBLE);
            webView.post(() -> {
                webView.setVisibility(View.VISIBLE);
                webView.requestFocus();
                webView.invalidate();
            });
        }, 150L);
    }

    private void configureDarkSystemBars() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                getWindow().setStatusBarColor(Color.TRANSPARENT);
                getWindow().setNavigationBarColor(Color.BLACK);
            }
            WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            if (controller != null) {
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
            }
        } catch (Exception ignored) {
        }
    }

    private void configurePreferred90FpsDisplayMode() {
        try {
            getWindow().setFlags(
                    WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                    WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
            );
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Display display = getDisplay();
                if (display != null) {
                    Display.Mode[] modes = display.getSupportedModes();
                    Display.Mode current = display.getMode();
                    if (modes != null && modes.length > 0 && current != null) {
                        Display.Mode bestHighRateMode = null;
                        float bestRate = 0.0f;
                        for (Display.Mode mode : modes) {
                            if (mode.getPhysicalWidth() == current.getPhysicalWidth()
                                    && mode.getPhysicalHeight() == current.getPhysicalHeight()) {
                                float rate = mode.getRefreshRate();
                                if (rate >= 88.0f && rate <= 125.0f && rate > bestRate) {
                                    bestRate = rate;
                                    bestHighRateMode = mode;
                                }
                            }
                        }
                        if (bestHighRateMode != null) {
                            WindowManager.LayoutParams params = getWindow().getAttributes();
                            if (params.preferredDisplayModeId != bestHighRateMode.getModeId()) {
                                params.preferredDisplayModeId = bestHighRateMode.getModeId();
                                getWindow().setAttributes(params);
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void configureWebViewForSmoothPlayback() {
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                WebView webView = getBridge().getWebView();
                // Use LAYER_TYPE_NONE on hardware-accelerated Activity so Chromium's native GPU compositor renders directly without extra full-screen FBO copies
                webView.setBackgroundColor(Color.BLACK);
                webView.setLayerType(View.LAYER_TYPE_NONE, null);
                webView.setDrawingCacheEnabled(false);
                webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
                webView.setVerticalScrollBarEnabled(false);
                webView.setHorizontalScrollBarEnabled(false);
                webView.setFocusable(true);
                webView.setFocusableInTouchMode(true);
                webView.requestFocus();
                WebSettings webSettings = webView.getSettings();
                if (webSettings != null) {
                    webSettings.setMediaPlaybackRequiresUserGesture(false);
                    webSettings.setJavaScriptEnabled(true);
                    // Enforce clean standard Android Chrome User-Agent (without "; wv)") so streaming embeds never trigger sandbox blocks
                    String rawUa = webSettings.getUserAgentString();
                    String cleanChromeUa = (rawUa != null && !rawUa.trim().isEmpty())
                            ? rawUa.replace("; wv)", ")").replace("Version/4.0 ", "").trim()
                            : DEFAULT_USER_AGENT;
                    if (!cleanChromeUa.contains("Chrome/")) {
                        cleanChromeUa = DEFAULT_USER_AGENT;
                    }
                    webSettings.setUserAgentString(cleanChromeUa);
                    webViewUserAgent = cleanChromeUa;
                    webSettings.setDomStorageEnabled(true);
                    webSettings.setDatabaseEnabled(true);
                    // Enable HTTP media cache so prewarmed Range headers & opening chunks reuse instantly
                    webSettings.setCacheMode(WebSettings.LOAD_DEFAULT);
                    webSettings.setLoadsImagesAutomatically(true);
                    webSettings.setBlockNetworkLoads(false);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        // Avoid pre-rasterizing massive offscreen GPU tile grids on long feeds (prevents mobile VRAM thrashing & scroll jank)
                        webSettings.setOffscreenPreRaster(false);
                    }
                    webSettings.setAllowFileAccess(true);
                    webSettings.setAllowContentAccess(true);
                    webSettings.setJavaScriptCanOpenWindowsAutomatically(false);
                    webSettings.setSupportMultipleWindows(false);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        webSettings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                        CookieManager.getInstance().setAcceptCookie(true);
                        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
                    }
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    // Keep WebView media decoder & network threads at high priority for fast startup & stall-free playback
                    webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
                }

                final Bridge bridge = getBridge();
                // Harden WebChromeClient: disable multi-window pop-ups and replace Android's giant grey default <video> poster icon with pure #000000
                webView.setWebChromeClient(new BridgeWebChromeClient(bridge) {
                    @Override
                    public Bitmap getDefaultVideoPoster() {
                        Bitmap blackPoster = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
                        blackPoster.eraseColor(Color.BLACK);
                        return blackPoster;
                    }

                    @Override
                    public boolean onCreateWindow(
                            WebView view,
                            boolean isDialog,
                            boolean isUserGesture,
                            Message resultMsg
                    ) {
                        return false;
                    }

                    @Override
                    public void onPermissionRequest(final PermissionRequest request) {
                        if (request == null) return;
                        runOnUiThread(() -> {
                            try {
                                String[] resources = request.getResources();
                                boolean wantsAudio = false;
                                if (resources != null) {
                                    for (String res : resources) {
                                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                                            wantsAudio = true;
                                            break;
                                        }
                                    }
                                }
                                if (!wantsAudio) {
                                    super.onPermissionRequest(request);
                                    return;
                                }
                                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
                                        == PackageManager.PERMISSION_GRANTED) {
                                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                                } else {
                                    if (pendingWebAudioPermissionRequest != null) {
                                        try {
                                            pendingWebAudioPermissionRequest.deny();
                                        } catch (Exception ignored) {
                                        }
                                    }
                                    pendingWebAudioPermissionRequest = request;
                                    awaitingVoicePermissionResult = true;
                                    ActivityCompat.requestPermissions(
                                            MainActivity.this,
                                            new String[]{Manifest.permission.RECORD_AUDIO},
                                            REQ_RECORD_AUDIO
                                    );
                                }
                            } catch (Exception ignored) {
                                try {
                                    request.deny();
                                } catch (Exception ignored2) {
                                }
                            }
                        });
                    }
                });

                // Harden WebViewClient: keep internal app routes, iframe video players, and Firebase/Google OAuth working,
                // while strictly blocking unknown external ad/redirect domains from hijacking or replacing the main WebView UI
                bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        try {
                            if (request != null && request.getUrl() != null) {
                                Uri reqUri = request.getUrl();
                                String reqHost = reqUri.getHost();
                                if (reqHost != null && isBlockedAdOrRedirectHost(reqHost)) {
                                    return new WebResourceResponse(
                                            "text/plain",
                                            "UTF-8",
                                            new ByteArrayInputStream(new byte[0])
                                    );
                                }
                                String reqPath = reqUri.getPath();
                                if (reqPath != null && reqPath.equals("/api/stream/companion-proxy")) {
                                    WebResourceResponse companionResp = interceptCompanionProxyRequest(request);
                                    if (companionResp != null) {
                                        return companionResp;
                                    }
                                }
                            }
                        } catch (Exception ignored) {
                        }
                        return super.shouldInterceptRequest(view, request);
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        if (request == null || request.getUrl() == null) {
                            return true;
                        }
                        Uri targetUri = request.getUrl();
                        String host = targetUri.getHost() != null
                                ? targetUri.getHost().trim().toLowerCase(Locale.US)
                                : "";
                        String scheme = targetUri.getScheme() != null
                                ? targetUri.getScheme().trim().toLowerCase(Locale.US)
                                : "";

                        // A real tap on an in-app ad slot: open that website in the phone browser
                        if (request.isForMainFrame()
                                && ("https".equals(scheme) || "http".equals(scheme))
                                && android.os.SystemClock.elapsedRealtime() < adClickArmedUntil
                                && !isAllowedMainFrameNavigation(targetUri)) {
                            adClickArmedUntil = 0L;
                            try {
                                Intent adIntent = new Intent(Intent.ACTION_VIEW, targetUri);
                                adIntent.addCategory(Intent.CATEGORY_BROWSABLE);
                                adIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                startActivity(adIntent);
                            } catch (Exception ignored) {
                            }
                            return true;
                        }

                        // Always block known ad pop-up & redirect hosts across both main frame and iframes
                        if (isBlockedAdOrRedirectHost(host)) {
                            return true;
                        }

                        // Sub-frame / iframe requests (e.g., video embed players inside the app):
                        // allow standard web schemes inside the iframe while blocking external app/intent schemes
                        if (!request.isForMainFrame()) {
                            if ("https".equals(scheme)
                                    || "http".equals(scheme)
                                    || "blob".equals(scheme)
                                    || "data".equals(scheme)
                                    || "about".equals(scheme)) {
                                return false;
                            }
                            return true;
                        }

                        // Main-frame navigation: ONLY allow internal AniVora routes and Firebase/Google OAuth domains.
                        // Block all unknown external domains so ad redirects never replace the main WebView UI.
                        if (isAllowedMainFrameNavigation(targetUri)) {
                            return false;
                        }
                        return true;
                    }

                    @Override
                    @SuppressWarnings("deprecation")
                    public boolean shouldOverrideUrlLoading(WebView view, String url) {
                        if (url == null || url.trim().isEmpty()) {
                            return true;
                        }
                        try {
                            Uri targetUri = Uri.parse(url.trim());
                            String host = targetUri.getHost() != null
                                    ? targetUri.getHost().trim().toLowerCase(Locale.US)
                                    : "";
                            if (isBlockedAdOrRedirectHost(host)) {
                                return true;
                            }
                            if (isAllowedMainFrameNavigation(targetUri)) {
                                return false;
                            }
                        } catch (Exception ignored) {
                        }
                        return true;
                    }
                });

                webView.addJavascriptInterface(new AniVoraNativeBridge(), "AniVoraNative");
                webView.setDownloadListener(new DownloadListener() {
                    @Override
                    public void onDownloadStart(
                            String url,
                            String userAgent,
                            String contentDisposition,
                            String mimetype,
                            long contentLength
                    ) {
                        if (isSafePublicMediaUrl(url)) {
                            String lowerUrl = url.toLowerCase(Locale.US);
                            String lowerMime = mimetype != null ? mimetype.toLowerCase(Locale.US) : "";
                            if (lowerUrl.contains(".apk") || lowerMime.contains("android.package-archive")) {
                                if (isSafeHttpsUrl(url)) {
                                    executeNativeApkUpdateInstall(url);
                                }
                                return;
                            }
                            requestLegacyStoragePermissionIfNeeded();
                            String guessedName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                            if (guessedName == null || guessedName.trim().isEmpty()) {
                                guessedName = "AniVora_Video.mp4";
                            }
                            String dlId = "wv_" + Math.abs(url.hashCode());
                            String pageUrl = null;
                            try {
                                if (getBridge() != null && getBridge().getWebView() != null) {
                                    pageUrl = getBridge().getWebView().getUrl();
                                }
                            } catch (Exception ignored) {
                            }
                            executeNativeVideoDownload(dlId, url, guessedName, guessedName, userAgent, pageUrl, null);
                        }
                    }
                });
            }
        } catch (Exception ignored) {
        }
    }

    private WebResourceResponse interceptCompanionProxyRequest(WebResourceRequest request) {
        try {
            Uri reqUri = request.getUrl();
            String targetUrl = reqUri.getQueryParameter("url");
            if (targetUrl == null || targetUrl.trim().isEmpty()) return null;
            targetUrl = targetUrl.trim();
            if (!targetUrl.startsWith("https://") && !targetUrl.startsWith("http://")) return null;

            Map<String, String> corsHeaders = new HashMap<>();
            corsHeaders.put("Access-Control-Allow-Origin", "*");
            corsHeaders.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
            corsHeaders.put("Access-Control-Allow-Headers", "Range, Content-Type, Accept, Origin");

            if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
                return new WebResourceResponse(
                        "text/plain",
                        "UTF-8",
                        204,
                        "No Content",
                        corsHeaders,
                        new ByteArrayInputStream(new byte[0])
                );
            }

            URL upstream = new URL(targetUrl);
            HttpURLConnection conn = (HttpURLConnection) upstream.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(20000);
            conn.setRequestMethod("HEAD".equalsIgnoreCase(request.getMethod()) ? "HEAD" : "GET");
            conn.setRequestProperty(
                    "User-Agent",
                    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
            );
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Origin", "https://vidnest.fun");
            conn.setRequestProperty("Referer", "https://vidnest.fun/");

            Map<String, String> reqHeaders = request.getRequestHeaders();
            if (reqHeaders != null && reqHeaders.containsKey("Range")) {
                conn.setRequestProperty("Range", reqHeaders.get("Range"));
            }

            int status = conn.getResponseCode();
            String finalUrl = conn.getURL() != null ? conn.getURL().toString() : targetUrl;
            String ct = conn.getContentType() != null ? conn.getContentType().toLowerCase(Locale.US) : "";
            String lowerTarget = targetUrl.toLowerCase(Locale.US);

            boolean checkM3u8 = lowerTarget.contains(".m3u8")
                    || lowerTarget.contains("/hls/")
                    || lowerTarget.contains("megacloud.animanga.fun/proxy")
                    || ct.contains("mpegurl");

            if (checkM3u8 && status >= 200 && status < 400) {
                InputStream in = new BufferedInputStream(conn.getInputStream());
                java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int r;
                while ((r = in.read(buf)) != -1) {
                    baos.write(buf, 0, r);
                }
                in.close();
                byte[] rawBytes = baos.toByteArray();
                String text = new String(rawBytes, "UTF-8");
                if (text.trim().startsWith("#EXTM3U")) {
                    URL baseFinalUrl = new URL(finalUrl);
                    String[] lines = text.split("\\r?\\n");
                    StringBuilder sb = new StringBuilder();
                    for (String line : lines) {
                        String trimmed = line.trim();
                        if (trimmed.isEmpty()) {
                            sb.append(line).append("\n");
                        } else if (trimmed.startsWith("#")) {
                            sb.append(line).append("\n");
                        } else {
                            try {
                                String abs = new URL(baseFinalUrl, trimmed).toString();
                                String proxied = "/api/stream/companion-proxy?url=" + Uri.encode(abs);
                                sb.append(proxied).append("\n");
                            } catch (Exception e) {
                                sb.append(line).append("\n");
                            }
                        }
                    }
                    byte[] outBytes = sb.toString().getBytes("UTF-8");
                    return new WebResourceResponse(
                            "application/vnd.apple.mpegurl",
                            "UTF-8",
                            200,
                            "OK",
                            corsHeaders,
                            new ByteArrayInputStream(outBytes)
                    );
                } else {
                    String mime = ct.isEmpty() ? "video/mp2t" : ct.split(";")[0].trim();
                    return new WebResourceResponse(
                            mime,
                            null,
                            status == 206 ? 206 : 200,
                            status == 206 ? "Partial Content" : "OK",
                            corsHeaders,
                            new ByteArrayInputStream(rawBytes)
                    );
                }
            }

            InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (stream == null) {
                stream = new ByteArrayInputStream(new byte[0]);
            }
            String mime = ct.isEmpty() ? "video/mp2t" : ct.split(";")[0].trim();
            return new WebResourceResponse(
                    mime,
                    null,
                    status == 206 ? 206 : 200,
                    status == 206 ? "Partial Content" : "OK",
                    corsHeaders,
                    stream
            );
        } catch (Exception e) {
            return null;
        }
    }

    private boolean isAllowedMainFrameNavigation(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() != null ? uri.getScheme().trim().toLowerCase(Locale.US) : "";
        if ("blob".equals(scheme) || "data".equals(scheme) || "about".equals(scheme)) {
            return true;
        }
        if ("file".equals(scheme)) {
            String path = uri.getPath();
            return path != null && path.startsWith("/android_asset/");
        }
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            return false;
        }
        String host = uri.getHost() != null ? uri.getHost().trim().toLowerCase(Locale.US) : "";
        if (host.isEmpty()) return false;

        // 1. Internal Capacitor & AniVora app origins
        if ("localhost".equals(host)
                || "127.0.0.1".equals(host)
                || "anivora.app".equals(host)
                || host.endsWith(".anivora.app")
                || host.endsWith(".run.app")) {
            return true;
        }

        // 2. Allowed Firebase & Google OAuth / Authentication domains
        if ("accounts.google.com".equals(host)
                || host.endsWith(".accounts.google.com")
                || "google.com".equals(host)
                || host.endsWith(".google.com")
                || "firebaseapp.com".equals(host)
                || host.endsWith(".firebaseapp.com")
                || "web.app".equals(host)
                || host.endsWith(".web.app")
                || "googleapis.com".equals(host)
                || host.endsWith(".googleapis.com")
                || "gstatic.com".equals(host)
                || host.endsWith(".gstatic.com")
                || "googleusercontent.com".equals(host)
                || host.endsWith(".googleusercontent.com")) {
            return true;
        }

        return false;
    }

    private boolean isBlockedAdOrRedirectHost(String rawHost) {
        if (rawHost == null || rawHost.trim().isEmpty()) return false;
        String host = rawHost.trim().toLowerCase(Locale.US);
        String[] blockedDomains = new String[]{
                "doubleclick.net",
                "googlesyndication.com",
                "adservice.google.com",
                "popads.net",
                "popcash.net",
                "propellerads.com",
                "adsterra.com",
                "exoclick.com",
                "juicyads.com",
                "trafficjunky.com",
                "clickadu.com",
                "hilltopads.net",
                "acscdn.com",
                "tsyndicate.com",
                "onclickalgo.com",
                "onclkds.com",
                "admaven.com",
                "ero-advertising.com",
                "chiripaethenes.com",
                "hai8g.com",
                "tiny-frog-85f0.money-9.workers.dev"
        };
        for (String domain : blockedDomains) {
            if (host.equals(domain) || host.endsWith("." + domain)) {
                return true;
            }
        }
        return false;
    }

    private void registerHardwareBackHandler() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                try {
                    if (getBridge() == null || getBridge().getWebView() == null) {
                        if (nativeFullscreenActive) {
                            applyNativeFullscreen(false);
                            return;
                        }
                        finish();
                        return;
                    }
                    final WebView webView = getBridge().getWebView();
                    webView.evaluateJavascript(
                            "(function(){try{return typeof window.__anivoraHandleHardwareBack==='function'?window.__anivoraHandleHardwareBack():'unhandled';}catch(e){return 'error';}})();",
                            value -> {
                                String cleaned = value == null ? "" : value.replace("\"", "").trim();
                                if ("handled".equals(cleaned)) {
                                    return;
                                }
                                if ("exit".equals(cleaned)) {
                                    applyNativeFullscreen(false);
                                    if (!isFinishing() && !isDestroyed()) {
                                        finish();
                                    }
                                    return;
                                }
                                // Fallback when page has not registered JS handler yet
                                if (nativeFullscreenActive) {
                                    applyNativeFullscreen(false);
                                    return;
                                }
                                if (webView.canGoBack()) {
                                    webView.goBack();
                                } else if (!isFinishing() && !isDestroyed()) {
                                    finish();
                                }
                            }
                    );
                } catch (Exception ignored) {
                    if (nativeFullscreenActive) {
                        applyNativeFullscreen(false);
                    } else if (!isFinishing() && !isDestroyed()) {
                        finish();
                    }
                }
            }
        });
    }

    private void registerWebViewCrashRecovery() {
        try {
            if (getBridge() != null) {
                getBridge().addWebViewListener(new WebViewListener() {
                    @Override
                    public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                        boolean didCrash = false;
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail != null) {
                            didCrash = detail.didCrash();
                        }
                        Log.w("AniVora", "WebView render process terminated (didCrash=" + didCrash + "); recovering safely.");
                        applyNativeFullscreen(false);
                        // Only recreate if the renderer genuinely crashed; never restart Activity on normal lifecycle/config changes
                        if (didCrash) {
                            runOnUiThread(() -> {
                                try {
                                    if (!isFinishing() && !isDestroyed()) {
                                        recreate();
                                    }
                                } catch (Exception ignored) {
                                }
                            });
                        }
                        return true;
                    }
                });
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // Preserve WebView state cleanly across portrait <-> landscape rotations without reloading or resetting Splash
        try {
            if (nativeFullscreenActive) {
                WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
                WindowInsetsControllerCompat controller =
                        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                if (controller != null) {
                    controller.setSystemBarsBehavior(
                            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    );
                    controller.hide(WindowInsetsCompat.Type.systemBars());
                }
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        if (!awaitingVoiceIntentResult && !awaitingVoicePermissionResult) {
            stopNativeVoiceRecognition(true);
        }
        try {
            if (isFinishing() && nativeFullscreenActive) {
                applyNativeFullscreen(false);
            } else {
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        } catch (Exception ignored) {
        }
        keepWebViewAudioAliveIfMusicPlaying();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepWebViewAudioAliveIfMusicPlaying();
    }

    private void keepWebViewAudioAliveIfMusicPlaying() {
        try {
            if (mediaSessionPlaybackActive && !isFinishing() && !isDestroyed()
                    && getBridge() != null && getBridge().getWebView() != null) {
                WebView wv = getBridge().getWebView();
                wv.onResume();
                wv.resumeTimers();
            }
        } catch (Exception ignored) {
        }
    }

    private void registerNativeMediaActionReceiver() {
        if (mediaReceiverRegistered) return;
        mediaActionReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null) return;
                String action = intent.getStringExtra(AniVoraMediaPlaybackService.EXTRA_CONTROL_ACTION);
                if (action == null || action.trim().isEmpty()) return;
                String cleanAction = action.trim();
                if ("play".equals(cleanAction)) {
                    mediaSessionPlaybackActive = true;
                } else if ("pause".equals(cleanAction) || "stop".equals(cleanAction)) {
                    mediaSessionPlaybackActive = false;
                }
                double seekSec = intent.getDoubleExtra(AniVoraMediaPlaybackService.EXTRA_SEEK_POSITION_SEC, -1.0);
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("action", cleanAction);
                    if (seekSec >= 0.0) {
                        payload.put("positionSec", seekSec);
                    }
                    runOnUiThread(() -> {
                        try {
                            if (getBridge() != null && getBridge().getWebView() != null) {
                                String js = "window.dispatchEvent(new CustomEvent('anivora-native-media-action', { detail: "
                                        + payload.toString()
                                        + " }));";
                                getBridge().getWebView().evaluateJavascript(js, null);
                            }
                        } catch (Exception ignored) {
                        }
                    });
                } catch (Exception ignored) {
                }
            }
        };
        try {
            ContextCompat.registerReceiver(
                    this,
                    mediaActionReceiver,
                    new IntentFilter(AniVoraMediaPlaybackService.BROADCAST_MEDIA_ACTION),
                    ContextCompat.RECEIVER_NOT_EXPORTED
            );
            mediaReceiverRegistered = true;
        } catch (Exception ignored) {
            mediaReceiverRegistered = false;
        }
    }

    private void createPublicLockScreenNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager manager = getSystemService(NotificationManager.class);
                if (manager != null) {
                    Uri defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                    AudioAttributes audioAttributes = new AudioAttributes.Builder()
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                            .build();

                    // 1. Primary high-priority heads-up banner & lock screen channel
                    NotificationChannel headsUpChannel = new NotificationChannel(
                            ANIVORA_HEADSUP_CHANNEL_ID,
                            "AniVora Priority Alerts & Movies",
                            NotificationManager.IMPORTANCE_HIGH
                    );
                    headsUpChannel.setDescription("High-priority heads-up alerts for new movies, episodes, and AniVora broadcasts");
                    headsUpChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    headsUpChannel.enableVibration(true);
                    headsUpChannel.setVibrationPattern(new long[]{0, 250, 150, 250});
                    headsUpChannel.enableLights(true);
                    headsUpChannel.setLightColor(Color.RED);
                    headsUpChannel.setShowBadge(true);
                    headsUpChannel.setSound(defaultSound, audioAttributes);
                    manager.createNotificationChannel(headsUpChannel);

                    // 2. Legacy fallback channel
                    NotificationChannel channel = new NotificationChannel(
                            ANIVORA_CHANNEL_ID,
                            "AniVora Updates & Alerts",
                            NotificationManager.IMPORTANCE_HIGH
                    );
                    channel.setDescription("New movies, episodes, and AniVora alerts visible in notification bar and lock screen");
                    channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    channel.enableVibration(true);
                    channel.setVibrationPattern(new long[]{0, 250, 150, 250});
                    channel.enableLights(true);
                    channel.setShowBadge(true);
                    channel.setSound(defaultSound, audioAttributes);
                    manager.createNotificationChannel(channel);
                }
            } catch (Exception ignored) {
            }
        }
    }

    private void createDownloadNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager manager = getSystemService(NotificationManager.class);
                if (manager != null) {
                    NotificationChannel channel = new NotificationChannel(
                            ANIVORA_DOWNLOAD_CHANNEL_ID,
                            "AniVora Video Downloads",
                            NotificationManager.IMPORTANCE_LOW
                    );
                    channel.setDescription("Shows live download progress and Gallery save notifications");
                    channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    channel.setShowBadge(false);
                    manager.createNotificationChannel(channel);
                }
            } catch (Exception ignored) {
            }
        }
    }

    private void applyNativeWakeLock(final boolean enabled) {
        if (isFinishing() || isDestroyed()) return;
        playbackWakeLockActive = enabled;
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            try {
                if (enabled || nativeFullscreenActive) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void applyNativeFullscreen(final boolean enabled) {
        if (isFinishing() || isDestroyed()) return;
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            try {
                boolean stateChanged = (nativeFullscreenActive != enabled);
                nativeFullscreenActive = enabled;
                if (enabled) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
                    WindowInsetsControllerCompat controller =
                            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                    if (controller != null) {
                        controller.setSystemBarsBehavior(
                                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                        );
                        controller.hide(WindowInsetsCompat.Type.systemBars());
                    } else {
                        getWindow().getDecorView().setSystemUiVisibility(
                                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        );
                    }
                    if (stateChanged) {
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                    }
                } else {
                    if (!playbackWakeLockActive) {
                        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    }
                    WindowCompat.setDecorFitsSystemWindows(getWindow(), true);
                    WindowInsetsControllerCompat controller =
                            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                    if (controller != null) {
                        controller.show(WindowInsetsCompat.Type.systemBars());
                    } else {
                        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                    }
                    if (stateChanged) {
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                    }
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void initHindiTextToSpeech() {
        try {
            hindiTts = new TextToSpeech(this, status -> {
                if (status == TextToSpeech.SUCCESS && hindiTts != null) {
                    Locale hiIn = new Locale("hi", "IN");
                    int res = hindiTts.setLanguage(hiIn);
                    if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                        hindiTts.setLanguage(new Locale("en", "IN"));
                    }
                    hindiTts.setSpeechRate(0.96f);
                    ttsReady = true;
                }
            });
        } catch (Exception ignored) {
            ttsReady = false;
        }
    }

    private void emitDownloadEventToWeb(final JSONObject payload) {
        runOnUiThread(() -> {
            try {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    String js = "window.dispatchEvent(new CustomEvent('anivora-native-download-event', { detail: "
                            + payload.toString()
                            + " }));";
                    getBridge().getWebView().evaluateJavascript(js, null);
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void emitVoiceEventToWeb(final JSONObject payload) {
        runOnUiThread(() -> {
            try {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    String js = "window.dispatchEvent(new CustomEvent('anivora-native-voice-event', { detail: "
                            + payload.toString()
                            + " }));";
                    getBridge().getWebView().evaluateJavascript(js, null);
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void emitVoiceSimpleEvent(String type, long sessionId, String text, String code) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", type);
            obj.put("sessionId", sessionId);
            if (text != null) {
                obj.put("text", text);
            }
            if (code != null) {
                obj.put("code", code);
            }
            emitVoiceEventToWeb(obj);
        } catch (Exception ignored) {
        }
    }

    private void registerVoiceIntentLauncher() {
        voiceIntentLauncher = registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                result -> {
                    final long sessionId = activeVoiceSessionId;
                    awaitingVoiceIntentResult = false;
                    voiceListeningActive = false;
                    try {
                        if (result != null && result.getResultCode() == RESULT_OK && result.getData() != null) {
                            ArrayList<String> matches = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                            if (matches != null && !matches.isEmpty()) {
                                String spoken = matches.get(0);
                                if (spoken != null && !spoken.trim().isEmpty()) {
                                    emitVoiceSimpleEvent("final", sessionId, spoken.trim(), null);
                                    emitVoiceSimpleEvent("end", sessionId, null, null);
                                    return;
                                }
                            }
                            emitVoiceSimpleEvent("error", sessionId, null, "no-speech");
                        } else {
                            emitVoiceSimpleEvent("end", sessionId, null, null);
                        }
                    } catch (Exception ignored) {
                        emitVoiceSimpleEvent("error", sessionId, null, "unknown");
                    }
                }
        );
    }

    private boolean isNativeVoiceRecognitionAvailable() {
        try {
            if (SpeechRecognizer.isRecognitionAvailable(this)) {
                return true;
            }
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            return intent.resolveActivity(getPackageManager()) != null;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void destroyNativeSpeechRecognizerOnly() {
        try {
            if (nativeSpeechRecognizer != null) {
                try {
                    nativeSpeechRecognizer.cancel();
                } catch (Exception ignored) {
                }
                try {
                    nativeSpeechRecognizer.destroy();
                } catch (Exception ignored) {
                }
                nativeSpeechRecognizer = null;
            }
        } catch (Exception ignored) {
            nativeSpeechRecognizer = null;
        }
    }

    private void stopNativeVoiceRecognition(final boolean emitEndEvent) {
        runOnUiThread(() -> {
            final long previousSessionId = activeVoiceSessionId;
            activeVoiceSessionId = previousSessionId + 1;
            final boolean wasActive = voiceListeningActive;
            voiceListeningActive = false;
            pendingVoiceLang = null;
            destroyNativeSpeechRecognizerOnly();
            if (emitEndEvent && wasActive) {
                emitVoiceSimpleEvent("end", previousSessionId, null, null);
            }
        });
    }

    private void startNativeVoiceRecognition(final String rawLangTag) {
        final String safeLang = (rawLangTag != null && !rawLangTag.trim().isEmpty())
                ? rawLangTag.trim()
                : "en-IN";
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED) {
                pendingVoiceLang = safeLang;
                awaitingVoicePermissionResult = true;
                activeVoiceSessionId = activeVoiceSessionId + 1;
                emitVoiceSimpleEvent("permission_request", activeVoiceSessionId, null, null);
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{Manifest.permission.RECORD_AUDIO},
                        REQ_RECORD_AUDIO
                );
                return;
            }
            launchNativeVoiceRecognitionInternal(safeLang);
        });
    }

    private void launchVoiceIntentFallback(final String safeLang, final long sessionId) {
        try {
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, safeLang);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, safeLang);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            if (intent.resolveActivity(getPackageManager()) != null && voiceIntentLauncher != null) {
                awaitingVoiceIntentResult = true;
                voiceListeningActive = true;
                emitVoiceSimpleEvent("start", sessionId, null, null);
                voiceIntentLauncher.launch(intent);
                return;
            }
        } catch (Exception ignored) {
        }
        awaitingVoiceIntentResult = false;
        voiceListeningActive = false;
        emitVoiceSimpleEvent("error", sessionId, null, "unsupported");
        emitVoiceSimpleEvent("end", sessionId, null, null);
    }

    private void launchNativeVoiceRecognitionInternal(final String safeLang) {
        if (isFinishing() || isDestroyed()) return;
        destroyNativeSpeechRecognizerOnly();
        final long sessionId = activeVoiceSessionId + 1;
        activeVoiceSessionId = sessionId;
        awaitingVoiceIntentResult = false;

        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            launchVoiceIntentFallback(safeLang, sessionId);
            return;
        }

        try {
            final SpeechRecognizer recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            nativeSpeechRecognizer = recognizer;
            voiceListeningActive = true;

            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                    if (sessionId != activeVoiceSessionId) return;
                    voiceListeningActive = true;
                    emitVoiceSimpleEvent("start", sessionId, null, null);
                }

                @Override
                public void onBeginningOfSpeech() {
                    if (sessionId != activeVoiceSessionId) return;
                    emitVoiceSimpleEvent("speech_start", sessionId, null, null);
                }

                @Override
                public void onRmsChanged(float rmsdB) {
                    // No-op to avoid spamming JS bridge on every audio frame
                }

                @Override
                public void onBufferReceived(byte[] buffer) {
                }

                @Override
                public void onEndOfSpeech() {
                }

                @Override
                public void onError(int error) {
                    if (sessionId != activeVoiceSessionId) return;
                    voiceListeningActive = false;
                    destroyNativeSpeechRecognizerOnly();
                    if (error == SpeechRecognizer.ERROR_CLIENT) {
                        emitVoiceSimpleEvent("end", sessionId, null, null);
                        return;
                    }
                    String code;
                    switch (error) {
                        case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                        case SpeechRecognizer.ERROR_AUDIO:
                        case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                        case SpeechRecognizer.ERROR_SERVER:
                        case 12: // ERROR_LANGUAGE_NOT_SUPPORTED
                        case 13: // ERROR_LANGUAGE_UNAVAILABLE
                            // Fallback cleanly to system RecognizerIntent so voice input works reliably across all Android OEMs
                            launchVoiceIntentFallback(safeLang, sessionId);
                            return;
                        case SpeechRecognizer.ERROR_NO_MATCH:
                        case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                            code = "no-speech";
                            break;
                        case SpeechRecognizer.ERROR_NETWORK:
                        case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                            code = "network";
                            break;
                        default:
                            code = "unknown";
                            break;
                    }
                    emitVoiceSimpleEvent("error", sessionId, null, code);
                    emitVoiceSimpleEvent("end", sessionId, null, null);
                }

                @Override
                public void onResults(Bundle results) {
                    if (sessionId != activeVoiceSessionId) return;
                    voiceListeningActive = false;
                    destroyNativeSpeechRecognizerOnly();
                    String spoken = "";
                    if (results != null) {
                        ArrayList<String> matches = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                        if (matches != null && !matches.isEmpty() && matches.get(0) != null) {
                            spoken = matches.get(0).trim();
                        }
                    }
                    if (!spoken.isEmpty()) {
                        emitVoiceSimpleEvent("final", sessionId, spoken, null);
                    } else {
                        emitVoiceSimpleEvent("error", sessionId, null, "no-speech");
                    }
                    emitVoiceSimpleEvent("end", sessionId, null, null);
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    if (sessionId != activeVoiceSessionId) return;
                    if (partialResults == null) return;
                    ArrayList<String> matches = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty() && matches.get(0) != null) {
                        String partial = matches.get(0).trim();
                        if (!partial.isEmpty()) {
                            emitVoiceSimpleEvent("partial", sessionId, partial, null);
                        }
                    }
                }

                @Override
                public void onEvent(int eventType, Bundle params) {
                }
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, safeLang);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, safeLang);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L);

            emitVoiceSimpleEvent("start", sessionId, null, null);
            recognizer.startListening(intent);
        } catch (Exception e) {
            destroyNativeSpeechRecognizerOnly();
            launchVoiceIntentFallback(safeLang, sessionId);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_RECORD_AUDIO) {
            awaitingVoicePermissionResult = false;
            boolean granted = grantResults != null
                    && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;

            if (pendingWebAudioPermissionRequest != null) {
                final PermissionRequest req = pendingWebAudioPermissionRequest;
                pendingWebAudioPermissionRequest = null;
                try {
                    if (granted) {
                        req.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        req.deny();
                    }
                } catch (Exception ignored) {
                }
            }

            if (pendingVoiceLang != null) {
                final String lang = pendingVoiceLang;
                pendingVoiceLang = null;
                if (granted) {
                    launchNativeVoiceRecognitionInternal(lang);
                } else {
                    // System RecognizerIntent runs in Google's voice process and can still capture speech cleanly
                    launchVoiceIntentFallback(lang, activeVoiceSessionId);
                }
            }
        }
    }

    private void updateDownloadProgressNotification(int notifId, String title, int progress, boolean done, String statusText) {
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            createDownloadNotificationChannel();
            Intent launchIntent = new Intent(this, MainActivity.class);
            launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent contentIntent = PendingIntent.getActivity(this, notifId, launchIntent, pendingFlags);

            NotificationCompat.Builder builder = new NotificationCompat.Builder(
                    this,
                    done ? ANIVORA_CHANNEL_ID : ANIVORA_DOWNLOAD_CHANNEL_ID
            )
                    .setSmallIcon(R.mipmap.ic_launcher)
                    .setContentTitle(title)
                    .setContentText(statusText)
                    .setContentIntent(contentIntent)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setOnlyAlertOnce(!done)
                    .setOngoing(!done)
                    .setAutoCancel(done);

            if (!done) {
                if (progress >= 0) {
                    builder.setProgress(100, Math.min(100, progress), false);
                } else {
                    builder.setProgress(0, 0, true);
                }
            } else {
                builder.setProgress(0, 0, false);
                builder.setPriority(NotificationCompat.PRIORITY_HIGH);
            }

            NotificationManagerCompat.from(this).notify(notifId, builder.build());
        } catch (Exception ignored) {
        }
    }

    private static final String DEFAULT_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

    // Capacitor page URL (https://localhost/...) useless/harmful as Referer for remote hosts,
    // so only a real http(s) page on another host is used; otherwise the target's own origin.
    private static String normalizeReferer(String referer, URL target) {
        try {
            if (referer != null && !referer.trim().isEmpty()) {
                URL r = new URL(referer.trim());
                String proto = r.getProtocol();
                String host = r.getHost();
                if (("http".equals(proto) || "https".equals(proto))
                        && host != null && !host.isEmpty()
                        && !"localhost".equalsIgnoreCase(host)
                        && !"127.0.0.1".equals(host)) {
                    return referer.trim();
                }
            }
        } catch (Exception ignored) {
        }
        return target.getProtocol() + "://" + target.getAuthority() + "/";
    }

    private static Map<String, String> parseExtraHeaders(String json) {
        if (json == null || json.trim().isEmpty()) return null;
        try {
            JSONObject o = new JSONObject(json);
            Map<String, String> m = new HashMap<>();
            Iterator<String> it = o.keys();
            while (it.hasNext()) {
                String k = it.next();
                String v = o.optString(k, "");
                String lk = k.toLowerCase(Locale.US);
                if (v.isEmpty()
                        || lk.equals("host")
                        || lk.equals("content-length")
                        || lk.equals("transfer-encoding")
                        || lk.equals("connection")
                        || lk.equals("cookie")) {
                    continue;
                }
                m.put(k, v);
            }
            return m.isEmpty() ? null : m;
        } catch (Exception e) {
            return null;
        }
    }

    private HttpURLConnection openConnectionWithRedirects(
            String rawUrl,
            String userAgent,
            String referer,
            Map<String, String> extraHeaders
    ) throws Exception {
        String currentUrl = rawUrl;
        String originHost = new URL(rawUrl).getHost();
        for (int redirectCount = 0; redirectCount < 8; redirectCount++) {
            URL urlObj = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) urlObj.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(25000);
            conn.setReadTimeout(45000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty(
                    "User-Agent",
                    (userAgent != null && !userAgent.trim().isEmpty()) ? userAgent : DEFAULT_USER_AGENT
            );
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Referer", normalizeReferer(referer, urlObj));
            try {
                // WebView session cookies (incl. HttpOnly) for exactly this URL, re-read on every hop
                String cookie = CookieManager.getInstance().getCookie(currentUrl);
                if (cookie != null && !cookie.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookie);
                }
            } catch (Exception ignored) {
            }
            // Auth headers go only to the original host, never to a redirect target on another host
            if (extraHeaders != null && originHost.equalsIgnoreCase(urlObj.getHost())) {
                for (Map.Entry<String, String> h : extraHeaders.entrySet()) {
                    try {
                        conn.setRequestProperty(h.getKey(), h.getValue());
                    } catch (Exception ignored) {
                    }
                }
            }
            try {
                conn.connect();

                int code = conn.getResponseCode();
                if (code == HttpURLConnection.HTTP_MOVED_PERM
                        || code == HttpURLConnection.HTTP_MOVED_TEMP
                        || code == HttpURLConnection.HTTP_SEE_OTHER
                        || code == 307
                        || code == 308) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (location == null || location.trim().isEmpty()) {
                        throw new Exception("Redirect without Location header");
                    }
                    URL nextUrl = new URL(urlObj, location);
                    String nextStr = nextUrl.toString();
                    if (!isSafePublicMediaUrl(nextStr)) {
                        throw new RestrictedStreamException("Blocked unsafe redirect target");
                    }
                    currentUrl = nextStr;
                    continue;
                }
                return conn;
            } catch (Exception e) {
                conn.disconnect();
                throw e;
            }
        }
        throw new Exception("Too many redirects");
    }

    private static final class HlsFallbackException extends Exception {
        HlsFallbackException(String message) {
            super(message);
        }
    }

    private static final class RestrictedStreamException extends Exception {
        RestrictedStreamException(String message) {
            super(message);
        }
    }

    private String resolveFilePathFromMediaUri(Uri uri) {
        if (uri == null) return "";
        Cursor cursor = null;
        try {
            String[] projection = new String[]{MediaStore.MediaColumns.DATA};
            cursor = getContentResolver().query(uri, projection, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int colIdx = cursor.getColumnIndex(MediaStore.MediaColumns.DATA);
                if (colIdx >= 0) {
                    String path = cursor.getString(colIdx);
                    if (path != null) return path;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (Exception ignored) {
                }
            }
        }
        return "";
    }

    private static String sanitizeFileName(String raw) {
        String s = (raw == null ? "" : raw.trim())
                .replaceAll("[^a-zA-Z0-9._-]+", "_")
                .replaceAll("^_+|_+$", "");
        return s.isEmpty() ? "AniVora_Video" : s;
    }

    private static String ensureVideoExtension(String safeFileName, String contentType) {
        String lower = safeFileName.toLowerCase(Locale.US);
        if (lower.endsWith(".mp4") || lower.endsWith(".mkv") || lower.endsWith(".webm") || lower.endsWith(".mov")) {
            return safeFileName;
        }
        String ct = contentType != null ? contentType.toLowerCase(Locale.US) : "";
        if (ct.contains("matroska")) return safeFileName + ".mkv";
        if (ct.contains("webm")) return safeFileName + ".webm";
        if (ct.contains("quicktime")) return safeFileName + ".mov";
        return safeFileName + ".mp4";
    }

    private static String resolveVideoMimeType(String fileName, String contentType) {
        String lower = fileName != null ? fileName.toLowerCase(Locale.US) : "";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (contentType != null) {
            String base = contentType.split(";")[0].trim().toLowerCase(Locale.US);
            if (base.startsWith("video/")) {
                return base;
            }
        }
        return "video/mp4";
    }

    private boolean isAllowedDownloadPath(File f) {
        try {
            String p = f.getCanonicalPath();
            File pubMovies = new File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), "AniVora");
            if (p.startsWith(pubMovies.getCanonicalPath() + File.separator)) return true;

            File pubDownloads = new File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "AniVora");
            if (p.startsWith(pubDownloads.getCanonicalPath() + File.separator)) return true;

            File privMoviesBase = getExternalFilesDir(Environment.DIRECTORY_MOVIES);
            if (privMoviesBase != null) {
                File privMovies = new File(privMoviesBase, "AniVora");
                if (p.startsWith(privMovies.getCanonicalPath() + File.separator)) return true;
            }

            File privDownloadsBase = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (privDownloadsBase != null) {
                File privDownloads = new File(privDownloadsBase, "AniVora");
                if (p.startsWith(privDownloads.getCanonicalPath() + File.separator)) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private boolean isAllowedMediaStoreUri(String rawUri) {
        if (rawUri == null || rawUri.trim().isEmpty()) return false;
        String trimmed = rawUri.trim();
        if (trimmed.startsWith(MediaStore.Video.Media.EXTERNAL_CONTENT_URI.toString())) {
            return true;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return trimmed.startsWith(MediaStore.Downloads.EXTERNAL_CONTENT_URI.toString());
        }
        return false;
    }

    private void executeNativeVideoDownload(
            final String downloadId,
            final String url,
            final String rawFileName,
            final String displayTitle
    ) {
        executeNativeVideoDownload(downloadId, url, rawFileName, displayTitle, null, null, null);
    }

    private void executeNativeVideoDownload(
            final String downloadId,
            final String url,
            final String rawFileName,
            final String displayTitle,
            final String userAgent,
            final String referer,
            final Map<String, String> extraHeaders
    ) {
        final AtomicBoolean cancelFlag = new AtomicBoolean(false);
        activeDownloadCancels.put(downloadId, cancelFlag);
        final int notifId = 40000 + Math.abs(downloadId.hashCode() % 10000);

        final String safeBaseName = sanitizeFileName(rawFileName);
        final String notifTitle = (displayTitle == null || displayTitle.trim().isEmpty())
                ? "AniVora Download"
                : displayTitle.trim();

        downloadExecutor.execute(() -> {
            HttpURLConnection conn = null;
            InputStream input = null;
            OutputStream output = null;
            Uri mediaStoreUri = null;
            File legacyTargetFile = null;
            boolean savedToGallery = false;
            String savedFilePath = "";
            String storageFolder = "Movies/AniVora";
            String finalFileName = ensureVideoExtension(safeBaseName, null);
            String resolvedMime = "video/mp4";

            try {
                JSONObject startEv = new JSONObject();
                startEv.put("downloadId", downloadId);
                startEv.put("status", "downloading");
                startEv.put("progress", 0);
                startEv.put("downloadedBytes", 0);
                startEv.put("totalBytes", 0);
                emitDownloadEventToWeb(startEv);

                int maxAttempts = url.toLowerCase(Locale.US).contains("onrender.com") ? 3 : 2;
                int responseCode = 0;
                for (int attempt = 1; attempt <= maxAttempts; attempt++) {
                    if (cancelFlag.get()) {
                        throw new Exception("CANCELLED");
                    }
                    try {
                        conn = openConnectionWithRedirects(url, userAgent, referer, extraHeaders);
                        responseCode = conn.getResponseCode();
                    } catch (RestrictedStreamException restrictedErr) {
                        throw restrictedErr;
                    } catch (IOException netErr) {
                        if (conn != null) {
                            conn.disconnect();
                            conn = null;
                        }
                        if (attempt < maxAttempts) {
                            Thread.sleep(1400L * attempt);
                            continue;
                        }
                        throw netErr;
                    }
                    if (responseCode >= 200 && responseCode < 300) {
                        break;
                    }
                    conn.disconnect();
                    conn = null;
                    boolean retryable = responseCode == 502 || responseCode == 503 || responseCode == 504;
                    if (attempt < maxAttempts && retryable) {
                        Thread.sleep(1600L * attempt);
                        continue;
                    }
                    if (responseCode == 401 || responseCode == 403 || responseCode == 404 || responseCode == 410 || responseCode == 422 || responseCode == 451) {
                        throw new RestrictedStreamException("Stream host restricted direct file download (HTTP " + responseCode + ")");
                    }
                    throw new Exception("Server responded with HTTP " + responseCode);
                }

                if (conn == null) {
                    throw new Exception("Could not connect to download stream");
                }

                String contentType = conn.getContentType();
                String lowerCt = contentType != null ? contentType.toLowerCase(Locale.US) : "";
                if (lowerCt.contains("mpegurl") || lowerCt.contains("vnd.apple.mpegurl")) {
                    throw new HlsFallbackException("HLS playlist detected via Content-Type");
                }
                if ((lowerCt.contains("text/html") || lowerCt.contains("application/json") || lowerCt.contains("application/xml") || lowerCt.contains("text/plain"))
                        && !lowerCt.contains("video/") && !lowerCt.contains("octet-stream")) {
                    throw new RestrictedStreamException("Stream host returned a webpage instead of a direct video file");
                }

                finalFileName = ensureVideoExtension(safeBaseName, contentType);
                resolvedMime = resolveVideoMimeType(finalFileName, contentType);

                long totalBytes = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                        ? conn.getContentLengthLong()
                        : conn.getContentLength();

                // Read and validate the very first chunk BEFORE creating any Gallery/Downloads entry
                input = new BufferedInputStream(conn.getInputStream(), 65536);
                byte[] buffer = new byte[65536];
                int firstRead = input.read(buffer);
                if (cancelFlag.get()) {
                    throw new Exception("CANCELLED");
                }
                if (firstRead <= 0) {
                    throw new RestrictedStreamException("Stream server returned empty response");
                }

                int sampleLen = Math.min(firstRead, 256);
                String headSnippet = new String(buffer, 0, sampleLen, "UTF-8").trim();
                String headLower = headSnippet.toLowerCase(Locale.US);
                if (headSnippet.startsWith("#EXTM3U")) {
                    throw new HlsFallbackException("HLS playlist detected in response payload");
                }
                if (headLower.startsWith("<!doctype html")
                        || headLower.startsWith("<html")
                        || headLower.startsWith("<?xml")
                        || headLower.startsWith("{\"error\"")) {
                    throw new RestrictedStreamException("Protected stream returned a webpage instead of a video file");
                }

                // Verified direct video stream! Now open Gallery / Device Downloads output stream with 3-tier fallback.
                ContentResolver resolver = getContentResolver();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    // Tier 1: Movies/AniVora in MediaStore.Video (shows immediately in Phone Gallery & Files)
                    try {
                        ContentValues videoValues = new ContentValues();
                        videoValues.put(MediaStore.Video.Media.DISPLAY_NAME, finalFileName);
                        videoValues.put(MediaStore.Video.Media.MIME_TYPE, resolvedMime);
                        videoValues.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/AniVora");
                        videoValues.put(MediaStore.Video.Media.IS_PENDING, 1);

                        Uri vUri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, videoValues);
                        if (vUri != null) {
                            OutputStream vOut = resolver.openOutputStream(vUri);
                            if (vOut != null) {
                                mediaStoreUri = vUri;
                                output = vOut;
                                savedToGallery = true;
                                storageFolder = "Movies/AniVora";
                            } else {
                                try {
                                    resolver.delete(vUri, null, null);
                                } catch (Exception ignored) {
                                }
                            }
                        }
                    } catch (Exception ignored) {
                    }

                    // Tier 2: Download/AniVora in MediaStore.Downloads (visible in Android Downloads & Files)
                    if (output == null) {
                        try {
                            ContentValues dlValues = new ContentValues();
                            dlValues.put(MediaStore.Downloads.DISPLAY_NAME, finalFileName);
                            dlValues.put(MediaStore.Downloads.MIME_TYPE, resolvedMime);
                            dlValues.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/AniVora");
                            dlValues.put(MediaStore.Downloads.IS_PENDING, 1);

                            Uri dUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, dlValues);
                            if (dUri != null) {
                                OutputStream dOut = resolver.openOutputStream(dUri);
                                if (dOut != null) {
                                    mediaStoreUri = dUri;
                                    output = dOut;
                                    savedToGallery = true;
                                    storageFolder = "Download/AniVora";
                                } else {
                                    try {
                                        resolver.delete(dUri, null, null);
                                    } catch (Exception ignored) {
                                    }
                                }
                            }
                        } catch (Exception ignored) {
                        }
                    }

                    // Tier 3: App-owned external Downloads/AniVora folder (always writable, zero permission prompts)
                    if (output == null) {
                        File appDir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "AniVora");
                        if (!appDir.exists()) {
                            appDir.mkdirs();
                        }
                        legacyTargetFile = new File(appDir, finalFileName);
                        savedFilePath = legacyTargetFile.getAbsolutePath();
                        output = new FileOutputStream(legacyTargetFile);
                        savedToGallery = false;
                        storageFolder = "App Downloads";
                    }
                } else {
                    boolean canWritePublic = ContextCompat.checkSelfPermission(
                            this,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE
                    ) == PackageManager.PERMISSION_GRANTED;

                    File dir = null;
                    if (canWritePublic) {
                        File moviesDir = new File(
                                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
                                "AniVora"
                        );
                        if (moviesDir.exists() || moviesDir.mkdirs()) {
                            dir = moviesDir;
                            savedToGallery = true;
                            storageFolder = "Movies/AniVora";
                        } else {
                            File downloadsDir = new File(
                                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                                    "AniVora"
                            );
                            if (downloadsDir.exists() || downloadsDir.mkdirs()) {
                                dir = downloadsDir;
                                savedToGallery = true;
                                storageFolder = "Download/AniVora";
                            }
                        }
                    }
                    if (dir == null) {
                        dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "AniVora");
                        if (!dir.exists()) {
                            dir.mkdirs();
                        }
                        savedToGallery = false;
                        storageFolder = "App Downloads";
                    }
                    legacyTargetFile = new File(dir, finalFileName);
                    savedFilePath = legacyTargetFile.getAbsolutePath();
                    output = new FileOutputStream(legacyTargetFile);
                }

                // Now show ongoing progress notification because real video bytes are flowing!
                updateDownloadProgressNotification(notifId, notifTitle, 1, false, "Saving to " + storageFolder + "...");

                output.write(buffer, 0, firstRead);
                long downloadedBytes = firstRead;
                int lastReportedPct = 0;
                long lastEmitAt = 0L;

                int bytesRead;
                while (true) {
                    if (cancelFlag.get()) {
                        throw new Exception("CANCELLED");
                    }

                    long now = System.currentTimeMillis();
                    int pct = totalBytes > 0
                            ? (int) Math.min(99, Math.max(1, (downloadedBytes * 100L) / totalBytes))
                            : Math.min(95, Math.max(1, (int) Math.round(Math.log10(1.0 + (downloadedBytes / 262144.0)) * 35.0)));

                    if (pct != lastReportedPct && (now - lastEmitAt >= 240 || pct - lastReportedPct >= 2)) {
                        lastReportedPct = pct;
                        lastEmitAt = now;

                        JSONObject progEv = new JSONObject();
                        progEv.put("downloadId", downloadId);
                        progEv.put("status", "downloading");
                        progEv.put("progress", pct);
                        progEv.put("downloadedBytes", downloadedBytes);
                        progEv.put("totalBytes", Math.max(0, totalBytes));
                        emitDownloadEventToWeb(progEv);

                        String mbText = String.format(Locale.US, "%.1f MB", downloadedBytes / (1024.0 * 1024.0));
                        String notifSub = totalBytes > 0
                                ? pct + "% • " + mbText
                                : "Downloading • " + mbText;
                        updateDownloadProgressNotification(notifId, notifTitle, pct, false, notifSub);
                    }

                    bytesRead = input.read(buffer);
                    if (bytesRead == -1) break;
                    if (bytesRead > 0) {
                        output.write(buffer, 0, bytesRead);
                        downloadedBytes += bytesRead;
                    }
                }

                output.flush();
                output.close();
                output = null;

                // Strictly reject empty, truncated, or tiny non-video responses
                if (downloadedBytes < 16384L) {
                    throw new RestrictedStreamException("Downloaded file is too small or empty (" + downloadedBytes + " bytes)");
                }
                if (totalBytes > 0 && downloadedBytes < (long) (totalBytes * 0.98)) {
                    throw new Exception("Download interrupted before completion");
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && mediaStoreUri != null) {
                    ContentValues completeValues = new ContentValues();
                    completeValues.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(mediaStoreUri, completeValues, null, null);
                    savedFilePath = resolveFilePathFromMediaUri(mediaStoreUri);
                } else if (legacyTargetFile != null && savedToGallery) {
                    MediaScannerConnection.scanFile(
                            this,
                            new String[]{legacyTargetFile.getAbsolutePath()},
                            new String[]{resolvedMime},
                            null
                    );
                }

                JSONObject doneEv = new JSONObject();
                doneEv.put("downloadId", downloadId);
                doneEv.put("status", "completed");
                doneEv.put("progress", 100);
                doneEv.put("downloadedBytes", downloadedBytes);
                doneEv.put("totalBytes", totalBytes > 0 ? totalBytes : downloadedBytes);
                doneEv.put("savedToGallery", savedToGallery);
                doneEv.put("storageFolder", storageFolder);
                doneEv.put("nativeUri", mediaStoreUri != null ? mediaStoreUri.toString() : "");
                doneEv.put("nativeFilePath", savedFilePath != null ? savedFilePath : "");
                doneEv.put("fileName", finalFileName);
                emitDownloadEventToWeb(doneEv);

                String completedMsg = "Movies/AniVora".equals(storageFolder)
                        ? "Saved to Phone Gallery (Movies/AniVora)"
                        : "Download/AniVora".equals(storageFolder)
                                ? "Saved to Device Downloads (Download/AniVora)"
                                : "Saved to AniVora Downloads";
                updateDownloadProgressNotification(notifId, notifTitle, 100, true, completedMsg);
            } catch (HlsFallbackException hlsErr) {
                try {
                    if (output != null) output.close();
                } catch (Exception ignored) {
                }
                try {
                    NotificationManagerCompat.from(this).cancel(notifId);
                } catch (Exception ignored) {
                }
                try {
                    JSONObject hlsEv = new JSONObject();
                    hlsEv.put("downloadId", downloadId);
                    hlsEv.put("status", "hls_fallback");
                    hlsEv.put("error", hlsErr.getMessage());
                    emitDownloadEventToWeb(hlsEv);
                } catch (Exception ignored) {
                }
            } catch (RestrictedStreamException restrictedErr) {
                try {
                    if (output != null) output.close();
                } catch (Exception ignored) {
                }
                if (mediaStoreUri != null) {
                    try {
                        getContentResolver().delete(mediaStoreUri, null, null);
                    } catch (Exception ignored) {
                    }
                }
                if (legacyTargetFile != null && legacyTargetFile.exists()) {
                    try {
                        legacyTargetFile.delete();
                    } catch (Exception ignored) {
                    }
                }
                try {
                    NotificationManagerCompat.from(this).cancel(notifId);
                } catch (Exception ignored) {
                }
                try {
                    JSONObject resEv = new JSONObject();
                    resEv.put("downloadId", downloadId);
                    resEv.put("status", "restricted");
                    resEv.put("error", restrictedErr.getMessage());
                    emitDownloadEventToWeb(resEv);
                } catch (Exception ignored) {
                }
            } catch (Exception err) {
                boolean wasCancelled = "CANCELLED".equals(err.getMessage()) || cancelFlag.get();
                try {
                    if (output != null) output.close();
                } catch (Exception ignored) {
                }
                if (mediaStoreUri != null) {
                    try {
                        getContentResolver().delete(mediaStoreUri, null, null);
                    } catch (Exception ignored) {
                    }
                }
                if (legacyTargetFile != null && legacyTargetFile.exists()) {
                    try {
                        legacyTargetFile.delete();
                    } catch (Exception ignored) {
                    }
                }
                // Cancel ongoing notification silently so JS fallback / in-app My Downloads never collides with an error notification
                try {
                    NotificationManagerCompat.from(this).cancel(notifId);
                } catch (Exception ignored) {
                }
                try {
                    JSONObject failEv = new JSONObject();
                    failEv.put("downloadId", downloadId);
                    failEv.put("status", wasCancelled ? "cancelled" : "failed");
                    failEv.put("error", wasCancelled ? "Download cancelled" : (err.getMessage() != null ? err.getMessage() : "Download unavailable"));
                    emitDownloadEventToWeb(failEv);
                } catch (Exception ignored) {
                }
            } finally {
                activeDownloadCancels.remove(downloadId);
                try {
                    if (input != null) input.close();
                } catch (Exception ignored) {
                }
                try {
                    if (output != null) output.close();
                } catch (Exception ignored) {
                }
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    @Override
    public void onDestroy() {
        try {
            if (mediaReceiverRegistered && mediaActionReceiver != null) {
                unregisterReceiver(mediaActionReceiver);
                mediaReceiverRegistered = false;
            }
        } catch (Exception ignored) {
        }
        try {
            mediaSessionPlaybackActive = false;
            if (isFinishing()) {
                stopService(new Intent(this, AniVoraMediaPlaybackService.class));
            }
        } catch (Exception ignored) {
        }
        try {
            if (nativeFullscreenActive) {
                nativeFullscreenActive = false;
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            }
        } catch (Exception ignored) {
        }
        try {
            for (AtomicBoolean flag : activeDownloadCancels.values()) {
                flag.set(true);
            }
            activeDownloadCancels.clear();
            downloadExecutor.shutdownNow();
            imageExecutor.shutdownNow();
        } catch (Exception ignored) {
        }
        try {
            awaitingVoiceIntentResult = false;
            voiceListeningActive = false;
            pendingVoiceLang = null;
            destroyNativeSpeechRecognizerOnly();
            if (pendingWebAudioPermissionRequest != null) {
                try {
                    pendingWebAudioPermissionRequest.deny();
                } catch (Exception ignored) {
                }
                pendingWebAudioPermissionRequest = null;
            }
        } catch (Exception ignored) {
        }
        try {
            if (hindiTts != null) {
                hindiTts.stop();
                hindiTts.shutdown();
                hindiTts = null;
            }
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    private void requestAndroidNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        REQ_POST_NOTIFICATIONS
                );
            }
        }
    }

    private void requestLegacyStoragePermissionIfNeeded() {
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{
                                Manifest.permission.WRITE_EXTERNAL_STORAGE,
                                Manifest.permission.READ_EXTERNAL_STORAGE
                        },
                        REQ_STORAGE_PERMISSION
                );
            }
        }
    }

    private boolean isSafeHttpsUrl(String rawUrl) {
        return isSafePublicUrlWithScheme(rawUrl, false);
    }

    private boolean isSafePublicMediaUrl(String rawUrl) {
        return isSafePublicUrlWithScheme(rawUrl, true);
    }

    private boolean isSafePublicUrlWithScheme(String rawUrl, boolean allowHttp) {
        if (rawUrl == null) return false;
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty() || trimmed.length() > 4096) return false;
        try {
            Uri parsed = Uri.parse(trimmed);
            String scheme = parsed.getScheme();
            boolean validScheme = "https".equalsIgnoreCase(scheme)
                    || (allowHttp && "http".equalsIgnoreCase(scheme));
            if (!validScheme) {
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

    private void emitApkUpdateEventToWeb(String status, int progress, String message) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("status", status != null ? status : "idle");
            payload.put("progress", Math.max(0, Math.min(100, progress)));
            if (message != null && !message.trim().isEmpty()) {
                payload.put("message", message.trim());
            }
            runOnUiThread(() -> {
                try {
                    if (getBridge() != null && getBridge().getWebView() != null) {
                        String js = "window.dispatchEvent(new CustomEvent('anivora-apk-update-progress', { detail: "
                                + payload.toString()
                                + " }));";
                        getBridge().getWebView().evaluateJavascript(js, null);
                    }
                } catch (Exception ignored) {
                }
            });
        } catch (Exception ignored) {
        }
    }

    private void launchApkPackageInstaller(final File apkFile) {
        runOnUiThread(() -> {
            try {
                if (apkFile == null || !apkFile.exists()) {
                    emitApkUpdateEventToWeb("error", 0, "Update package missing. Tap Update Now to retry.");
                    return;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                        && !getPackageManager().canRequestPackageInstalls()) {
                    pendingUpdateApkFile = apkFile;
                    emitApkUpdateEventToWeb(
                            "permission_required",
                            100,
                            "Allow 'Install unknown apps' for AniVora to apply the update directly."
                    );
                    Intent permIntent = new Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + getPackageName())
                    );
                    permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(permIntent);
                    return;
                }
                Uri apkUri = FileProvider.getUriForFile(
                        MainActivity.this,
                        getPackageName() + ".fileprovider",
                        apkFile
                );
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                emitApkUpdateEventToWeb("installing", 100, "Opening Android installer...");
                startActivity(installIntent);
            } catch (Exception err) {
                emitApkUpdateEventToWeb("error", 0, "Could not launch installer automatically.");
            }
        });
    }

    private void executeNativeApkUpdateInstall(final String apkUrl) {
        if (!isSafeHttpsUrl(apkUrl)) {
            emitApkUpdateEventToWeb("error", 0, "Invalid HTTPS update link.");
            return;
        }
        if (!apkUpdateInFlight.compareAndSet(false, true)) {
            return;
        }
        emitApkUpdateEventToWeb("downloading", 2, "Connecting to update server...");
        downloadExecutor.execute(() -> {
            HttpURLConnection conn = null;
            InputStream input = null;
            OutputStream output = null;
            File tempFile = null;
            try {
                conn = openConnectionWithRedirects(apkUrl.trim(), webViewUserAgent, null, null);
                int statusCode = conn.getResponseCode();
                if (statusCode < 200 || statusCode >= 300) {
                    throw new IOException("Update server returned HTTP " + statusCode);
                }
                long totalBytes = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                        ? conn.getContentLengthLong()
                        : conn.getContentLength();

                File updatesDir = new File(getCacheDir(), "updates");
                if (!updatesDir.exists()) {
                    updatesDir.mkdirs();
                }
                File targetFile = new File(updatesDir, "AniVora-update.apk");
                tempFile = new File(updatesDir, "AniVora-update.apk.part");
                if (tempFile.exists()) {
                    tempFile.delete();
                }

                input = new BufferedInputStream(conn.getInputStream(), 65536);
                output = new FileOutputStream(tempFile);

                byte[] buffer = new byte[65536];
                long downloaded = 0L;
                int lastPct = 2;
                long lastEmitAt = System.currentTimeMillis();
                boolean checkedMagic = false;
                int read;

                while ((read = input.read(buffer)) != -1) {
                    if (!checkedMagic && read >= 2) {
                        checkedMagic = true;
                        if (buffer[0] != 'P' || buffer[1] != 'K') {
                            throw new IOException("Update link did not return a direct APK package.");
                        }
                    }
                    output.write(buffer, 0, read);
                    downloaded += read;

                    long now = System.currentTimeMillis();
                    int pct = totalBytes > 0
                            ? (int) Math.min(99, Math.max(2, (downloaded * 100L) / totalBytes))
                            : Math.min(95, (int) (5 + (downloaded / (512L * 1024L)) * 3));
                    if (pct != lastPct && (now - lastEmitAt >= 200 || pct - lastPct >= 3)) {
                        lastPct = pct;
                        lastEmitAt = now;
                        emitApkUpdateEventToWeb("downloading", pct, "Downloading update " + pct + "%...");
                    }
                }

                output.flush();
                output.close();
                output = null;

                if (downloaded < 1048576L) {
                    throw new IOException("Downloaded APK is incomplete.");
                }
                if (targetFile.exists()) {
                    targetFile.delete();
                }
                if (!tempFile.renameTo(targetFile)) {
                    throw new IOException("Could not finalize update package.");
                }
                tempFile = null;
                launchApkPackageInstaller(targetFile);
            } catch (Exception err) {
                if (tempFile != null && tempFile.exists()) {
                    try {
                        tempFile.delete();
                    } catch (Exception ignored) {
                    }
                }
                emitApkUpdateEventToWeb(
                        "error",
                        0,
                        err.getMessage() != null ? err.getMessage() : "Direct update download failed."
                );
            } finally {
                apkUpdateInFlight.set(false);
                try {
                    if (input != null) input.close();
                } catch (Exception ignored) {
                }
                try {
                    if (output != null) output.close();
                } catch (Exception ignored) {
                }
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    public class AniVoraNativeBridge {
        @JavascriptInterface
        public boolean saveTextFile(String fileName, String content) {
            try {
                String safeName = fileName.replaceAll("[^A-Za-z0-9._-]", "_");
                byte[] bytes = content.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                if (android.os.Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentValues values = new android.content.ContentValues();
                    values.put("_display_name", safeName);
                    values.put("mime_type", "application/json");
                    values.put("relative_path", "Download");
                    Uri uri = getContentResolver().insert(
                            android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (java.io.OutputStream out = getContentResolver().openOutputStream(uri)) {
                        out.write(bytes);
                    }
                    return true;
                }
                java.io.File file = new java.io.File(
                        getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS), safeName);
                try (java.io.OutputStream out = new java.io.FileOutputStream(file)) {
                    out.write(bytes);
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean requestNotificationPermission() {
            if (Build.VERSION.SDK_INT >= 33) {
                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.POST_NOTIFICATIONS)
                        == PackageManager.PERMISSION_GRANTED) {
                    return true;
                }
                // FIX: @JavascriptInterface methods background thread par chalte hain;
                // requestPermissions UI thread par hi call karna chahiye.
                runOnUiThread(() -> ActivityCompat.requestPermissions(
                        MainActivity.this,
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        REQ_POST_NOTIFICATIONS
                ));
                // FIX: abhi permission mili nahi, isliye false (pehle galat se true return hota tha)
                return false;
            }
            return true;
        }

        @JavascriptInterface
        public boolean showLocalNotification(String title, String body) {
            return showLocalNotification(title, body, null, null, null, null);
        }

        @JavascriptInterface
        public boolean showLocalNotification(String title, String body, String imageUrl) {
            return showLocalNotification(title, body, imageUrl, null, null, null);
        }

        @JavascriptInterface
        public boolean showLocalNotification(String title, String body, String imageUrl, String actionUrl) {
            return showLocalNotification(title, body, imageUrl, actionUrl, null, null);
        }

        @JavascriptInterface
        public boolean showLocalNotification(String title, String body, String imageUrl, String actionUrl, String mediaId) {
            return showLocalNotification(title, body, imageUrl, actionUrl, mediaId, null);
        }

        @JavascriptInterface
        public boolean showLocalNotification(String title, String body, String imageUrl, String actionUrl, String mediaId, String mediaTitle) {
            try {
                if (Build.VERSION.SDK_INT >= 33
                        && ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    return false;
                }
                createPublicLockScreenNotificationChannel();

                final String safeTitle = (title == null || title.trim().isEmpty()) ? "AniVora" : title.trim();
                final String safeBody = (body == null || body.trim().isEmpty()) ? "New update available on AniVora!" : body.trim();
                final String safeImageUrl = (imageUrl == null) ? "" : imageUrl.trim();
                final String safeActionUrl = (actionUrl == null) ? "" : actionUrl.trim();
                final String safeMediaId = (mediaId == null) ? "" : mediaId.trim();
                final String safeMediaTitle = (mediaTitle == null) ? "" : mediaTitle.trim();

                if (isSafeHttpsUrl(safeImageUrl)) {
                    imageExecutor.execute(() -> postNativeNotification(
                            safeTitle, safeBody, fetchNotificationBitmap(safeImageUrl), safeActionUrl, safeMediaId, safeMediaTitle
                    ));
                    return true;
                }

                postNativeNotification(safeTitle, safeBody, null, safeActionUrl, safeMediaId, safeMediaTitle);
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public String getPendingNotificationPayload() {
            if ((pendingNotificationMediaId != null && !pendingNotificationMediaId.isEmpty())
                    || (pendingNotificationActionUrl != null && !pendingNotificationActionUrl.isEmpty())) {
                JSONObject obj = new JSONObject();
                try {
                    obj.put("mediaId", pendingNotificationMediaId != null ? pendingNotificationMediaId : "");
                    obj.put("animeId", pendingNotificationMediaId != null ? pendingNotificationMediaId : "");
                    obj.put("actionUrl", pendingNotificationActionUrl != null ? pendingNotificationActionUrl : "");
                    obj.put("url", pendingNotificationActionUrl != null ? pendingNotificationActionUrl : "");
                    obj.put("mediaTitle", pendingNotificationMediaTitle != null ? pendingNotificationMediaTitle : "");
                    obj.put("autoPlay", true);
                } catch (Exception ignored) {}
                pendingNotificationMediaId = null;
                pendingNotificationActionUrl = null;
                pendingNotificationMediaTitle = null;
                return obj.toString();
            }
            return "";
        }

        private Bitmap fetchNotificationBitmap(String imageUrl) {
            if (!isSafeHttpsUrl(imageUrl)) {
                return null;
            }
            HttpURLConnection conn = null;
            InputStream stream = null;
            try {
                URL url = new URL(imageUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(6000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 AniVora/1.0");
                int code = conn.getResponseCode();
                if (code >= 200 && code < 300) {
                    stream = new BufferedInputStream(conn.getInputStream());
                    Bitmap decoded = BitmapFactory.decodeStream(stream);
                    if (decoded != null && (decoded.getWidth() > 1024 || decoded.getHeight() > 1024)) {
                        float scale = Math.min(1024f / decoded.getWidth(), 1024f / decoded.getHeight());
                        Bitmap scaled = Bitmap.createScaledBitmap(
                                decoded,
                                Math.max(1, Math.round(decoded.getWidth() * scale)),
                                Math.max(1, Math.round(decoded.getHeight() * scale)),
                                true
                        );
                        if (scaled != decoded) {
                            decoded.recycle();
                        }
                        return scaled;
                    }
                    return decoded;
                }
            } catch (Exception ignored) {
            } finally {
                try {
                    if (stream != null) stream.close();
                } catch (Exception ignored) {
                }
                if (conn != null) conn.disconnect();
            }
            return null;
        }

        private void postNativeNotification(String safeTitle, String safeBody, Bitmap pictureBitmap,
                                           String safeActionUrl, String safeMediaId, String safeMediaTitle) {
            try {
                Intent launchIntent;
                boolean isExternalTelegram = safeActionUrl != null && !safeActionUrl.isEmpty()
                        && (safeActionUrl.startsWith("tg://")
                        || safeActionUrl.startsWith("https://t.me/")
                        || safeActionUrl.startsWith("http://t.me/"));

                if (isExternalTelegram) {
                    launchIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(safeActionUrl));
                    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                } else {
                    launchIntent = new Intent(MainActivity.this, MainActivity.class);
                    launchIntent.setAction(Intent.ACTION_VIEW);
                    launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                    launchIntent.putExtra("notification_action_url", safeActionUrl);
                    launchIntent.putExtra("notification_media_id", safeMediaId);
                    launchIntent.putExtra("notification_media_title", safeMediaTitle);
                    launchIntent.putExtra("notification_autoplay", true);
                    if (safeActionUrl != null && !safeActionUrl.isEmpty()) {
                        launchIntent.setData(Uri.parse(safeActionUrl));
                    }
                }
                int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
                }
                int requestCode = (int) (System.currentTimeMillis() & 0x7FFFFFFF);
                PendingIntent contentIntent = PendingIntent.getActivity(
                        MainActivity.this,
                        requestCode,
                        launchIntent,
                        pendingFlags
                );

                Uri defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);

                NotificationCompat.Builder builder = new NotificationCompat.Builder(MainActivity.this, ANIVORA_HEADSUP_CHANNEL_ID)
                        .setSmallIcon(R.mipmap.ic_launcher)
                        .setContentTitle(safeTitle)
                        .setContentText(safeBody)
                        .setPriority(NotificationCompat.PRIORITY_MAX)
                        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                        .setDefaults(NotificationCompat.DEFAULT_ALL)
                        .setVibrate(new long[]{0, 250, 150, 250})
                        .setSound(defaultSound)
                        .setAutoCancel(true)
                        .setContentIntent(contentIntent);

                if (pictureBitmap != null) {
                    builder.setLargeIcon(pictureBitmap)
                           .setStyle(new NotificationCompat.BigPictureStyle()
                                   .bigPicture(pictureBitmap)
                                   .bigLargeIcon((Bitmap) null)
                                   .setBigContentTitle(safeTitle)
                                   .setSummaryText(safeBody));
                } else {
                    builder.setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody).setSummaryText("AniVora Alert"));
                }

                int notifId = (int) (System.currentTimeMillis() & 0x7FFFFFFF);
                NotificationManagerCompat.from(MainActivity.this).notify(notifId, builder.build());
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public boolean startNativeVideoDownload(String downloadId, String url, String fileName, String title) {
            return startNativeVideoDownload(downloadId, url, fileName, title, null, null);
        }

        /**
         * referer: real page/embed URL (optional). headersJson: e.g. {"Authorization":"Bearer ..."} (optional).
         * WebView cookies are attached automatically.
         */
        @JavascriptInterface
        public boolean startNativeVideoDownload(String downloadId, String url, String fileName, String title,
                                                String referer, String headersJson) {
            try {
                if (downloadId == null || downloadId.trim().isEmpty() || url == null || url.trim().isEmpty()) {
                    return false;
                }
                // Enforce public HTTP/HTTPS media URLs only (strictly block file://, content://, localhost & private networks)
                if (!isSafePublicMediaUrl(url)) {
                    return false;
                }
                String safeReferer = isSafePublicMediaUrl(referer) ? referer.trim() : null;
                runOnUiThread(MainActivity.this::requestLegacyStoragePermissionIfNeeded);
                executeNativeVideoDownload(downloadId.trim(), url.trim(), fileName, title,
                        webViewUserAgent, safeReferer, parseExtraHeaders(headersJson));
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean cancelNativeVideoDownload(String downloadId) {
            if (downloadId == null) return false;
            AtomicBoolean flag = activeDownloadCancels.get(downloadId);
            if (flag != null) {
                flag.set(true);
                return true;
            }
            return false;
        }

        @JavascriptInterface
        public boolean deleteNativeVideoDownload(String contentUri, String filePath) {
            boolean removed = false;
            try {
                if (contentUri != null && !contentUri.trim().isEmpty() && isAllowedMediaStoreUri(contentUri)) {
                    Uri delUri = Uri.parse(contentUri.trim());
                    int rows = getContentResolver().delete(delUri, null, null);
                    if (rows > 0) removed = true;
                }
            } catch (Exception ignored) {
            }
            try {
                if (filePath != null && !filePath.trim().isEmpty()) {
                    File f = new File(filePath.trim());
                    if (isAllowedDownloadPath(f) && f.exists() && f.delete()) {
                        removed = true;
                    }
                }
            } catch (Exception ignored) {
            }
            return removed;
        }

        @JavascriptInterface
        public boolean openNativeVideo(String contentUri, String filePath) {
            try {
                Uri targetUri = null;
                String rawUri = (contentUri != null) ? contentUri.trim() : "";
                if (!rawUri.isEmpty() && isAllowedMediaStoreUri(rawUri)) {
                    targetUri = Uri.parse(rawUri);
                } else if (filePath != null && !filePath.trim().isEmpty()) {
                    File f = new File(filePath.trim());
                    if (isAllowedDownloadPath(f) && f.exists()) {
                        targetUri = FileProvider.getUriForFile(
                                MainActivity.this,
                                getPackageName() + ".fileprovider",
                                f
                        );
                    }
                }
                if (targetUri == null) return false;
                String lowerSource = (!rawUri.isEmpty() ? rawUri : (filePath != null ? filePath : "")).toLowerCase(Locale.US);
                String mimeType = lowerSource.contains(".mkv") ? "video/x-matroska" : "video/*";
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(targetUri, mimeType);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if ("content".equalsIgnoreCase(targetUri.getScheme())) {
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                }
                try {
                    startActivity(intent);
                } catch (Exception firstErr) {
                    try {
                        Intent fallbackIntent = new Intent(Intent.ACTION_VIEW);
                        fallbackIntent.setDataAndType(targetUri, "video/*");
                        fallbackIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        if ("content".equalsIgnoreCase(targetUri.getScheme())) {
                            fallbackIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        }
                        startActivity(fallbackIntent);
                    } catch (Exception secondErr) {
                        Intent viewIntent = new Intent(Intent.ACTION_VIEW, targetUri);
                        viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        if ("content".equalsIgnoreCase(targetUri.getScheme())) {
                            viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        }
                        startActivity(viewIntent);
                    }
                }
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void setFullscreen(boolean enabled) {
            applyNativeFullscreen(enabled);
        }

        @JavascriptInterface
        public void setKeepScreenOn(boolean enabled) {
            applyNativeWakeLock(enabled);
        }

        @JavascriptInterface
        public boolean isNativeFullscreen() {
            return nativeFullscreenActive;
        }

        @JavascriptInterface
        public boolean speakHindi(String text) {
            if (text == null || text.trim().isEmpty()) {
                return false;
            }
            try {
                if (hindiTts != null && ttsReady) {
                    hindiTts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "anivora_early_back_tts");
                    return true;
                }
            } catch (Exception ignored) {
            }
            return false;
        }

        @JavascriptInterface
        public void stopHindiSpeech() {
            try {
                if (hindiTts != null) {
                    hindiTts.stop();
                }
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(() -> {
                try {
                    applyNativeFullscreen(false);
                    if (!isFinishing() && !isDestroyed()) {
                        finish();
                    }
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public boolean isAndroidTv() {
            return isAndroidTvDevice();
        }

        @JavascriptInterface
        public boolean isNativeVoiceSupported() {
            return isNativeVoiceRecognitionAvailable();
        }

        @JavascriptInterface
        public boolean startVoiceRecognition(String langTag) {
            startNativeVoiceRecognition(langTag);
            return true;
        }

        @JavascriptInterface
        public void stopVoiceRecognition() {
            stopNativeVoiceRecognition(true);
        }

        @JavascriptInterface
        public boolean openCastSettings() {
            final String[] actions = new String[] {
                "android.settings.CAST_SETTINGS",
                "android.settings.WIFI_DISPLAY_SETTINGS",
                "com.samsung.wfd.LAUNCH_WFD_PICKER_DLG",
                "android.settings.WIRELESS_SETTINGS",
                "android.settings.SETTINGS"
            };
            for (String action : actions) {
                try {
                    Intent intent = new Intent(action);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    // No resolveActivity() pre-check: Android 11+ package visibility can
                    // hide the Cast screen. A missing screen throws and we try the next one.
                    startActivity(intent);
                    return true;
                } catch (Exception ignored) {
                }
            }
            return false;
        }

        @JavascriptInterface
        public boolean openExternalVideoCast(String streamUrl, String title) {
            try {
                if (!isSafeHttpsUrl(streamUrl)) {
                    return false;
                }
                final String safeUrl = streamUrl.trim();
                final String safeTitle = (title == null || title.trim().isEmpty())
                        ? "Cast to TV - AniVora"
                        : title.trim();
                String lower = safeUrl.toLowerCase(Locale.US);
                String mimeType = lower.contains(".m3u8")
                        ? "application/x-mpegURL"
                        : (lower.contains(".webm") ? "video/webm" : "video/mp4");

                Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                viewIntent.setDataAndType(Uri.parse(safeUrl), mimeType);
                viewIntent.putExtra("title", safeTitle);
                viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

                Intent chooser = Intent.createChooser(viewIntent, safeTitle);
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(chooser);
                return true;
            } catch (Exception firstErr) {
                try {
                    if (!isSafeHttpsUrl(streamUrl)) {
                        return false;
                    }
                    Intent fallback = new Intent(Intent.ACTION_VIEW, Uri.parse(streamUrl.trim()));
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(fallback);
                    return true;
                } catch (Exception ignored) {
                    return false;
                }
            }
        }

        @JavascriptInterface
        public boolean shareStreamLink(String shareUrl, String title) {
            try {
                if (!isSafeHttpsUrl(shareUrl)) {
                    return false;
                }
                final String safeUrl = shareUrl.trim();
                final String safeTitle = (title == null || title.trim().isEmpty())
                        ? "Watch on AniVora"
                        : title.trim();

                Intent sendIntent = new Intent(Intent.ACTION_SEND);
                sendIntent.setType("text/plain");
                sendIntent.putExtra(Intent.EXTRA_SUBJECT, safeTitle);
                sendIntent.putExtra(Intent.EXTRA_TEXT, safeTitle + "\n" + safeUrl);

                Intent chooser = Intent.createChooser(sendIntent, "Send to TV / Share");
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(chooser);
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void updateMediaPlaybackState(
                String title,
                String artist,
                String album,
                String artworkUrl,
                boolean isPlaying,
                long positionMs,
                long durationMs
        ) {
            try {
                mediaSessionPlaybackActive = isPlaying;
                Intent intent = new Intent(MainActivity.this, AniVoraMediaPlaybackService.class);
                intent.setAction(AniVoraMediaPlaybackService.ACTION_UPDATE_MEDIA);
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_TITLE, title != null ? title : "AniVora Music");
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_ARTIST, artist != null ? artist : "AniVora");
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_ALBUM, album != null ? album : "AniVora Music");
                intent.putExtra(
                        AniVoraMediaPlaybackService.EXTRA_ARTWORK_URL,
                        isSafeHttpsUrl(artworkUrl) ? artworkUrl.trim() : ""
                );
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_IS_PLAYING, isPlaying);
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_POSITION_MS, Math.max(0L, positionMs));
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_DURATION_MS, Math.max(0L, durationMs));
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(intent);
                } else {
                    startService(intent);
                }
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void updateMediaPlaybackPosition(boolean isPlaying, long positionMs, long durationMs) {
            try {
                mediaSessionPlaybackActive = isPlaying;
                Intent intent = new Intent(MainActivity.this, AniVoraMediaPlaybackService.class);
                intent.setAction(AniVoraMediaPlaybackService.ACTION_UPDATE_POSITION);
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_IS_PLAYING, isPlaying);
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_POSITION_MS, Math.max(0L, positionMs));
                intent.putExtra(AniVoraMediaPlaybackService.EXTRA_DURATION_MS, Math.max(0L, durationMs));
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(intent);
                } else {
                    startService(intent);
                }
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void clearMediaPlaybackState() {
            try {
                mediaSessionPlaybackActive = false;
                stopService(new Intent(MainActivity.this, AniVoraMediaPlaybackService.class));
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public boolean installApkUpdate(String apkUrl) {
            if (!isSafeHttpsUrl(apkUrl)) {
                return false;
            }
            executeNativeApkUpdateInstall(apkUrl.trim());
            return true;
        }

        @JavascriptInterface
        public void armAdClick() {
            adClickArmedUntil = android.os.SystemClock.elapsedRealtime() + 4000L;
        }

        @JavascriptInterface
        public boolean openExternalUrl(String rawUrl) {
            if (rawUrl == null) {
                return false;
            }
            String trimmed = rawUrl.trim();
            if (trimmed.isEmpty() || trimmed.length() > 4096) {
                return false;
            }
            boolean isTelegramDeepLink = trimmed.toLowerCase(Locale.US).startsWith("tg://");
            if (!isTelegramDeepLink && !isSafeHttpsUrl(trimmed)) {
                return false;
            }
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed));
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                startActivity(intent);
                return true;
            } catch (Exception ignored) {
                // Fallback from tg:// to https://t.me/... if Telegram app is not installed
                if (isTelegramDeepLink) {
                    try {
                        Uri tgUri = Uri.parse(trimmed);
                        String domain = tgUri.getQueryParameter("domain");
                        if (domain != null && !domain.trim().isEmpty()) {
                            String webFallback = "https://t.me/" + Uri.encode(domain.trim());
                            Intent webIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(webFallback));
                            webIntent.addCategory(Intent.CATEGORY_BROWSABLE);
                            webIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(webIntent);
                            return true;
                        }
                    } catch (Exception ignoredFallback) {
                    }
                }
                return false;
            }
        }
    }
}
