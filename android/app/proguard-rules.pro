# AniVora Production R8 / ProGuard Configuration
# Full code obfuscation & resource shrinking with crash-safe Capacitor, Firebase & WebView keep rules

# Obfuscate source file names while preserving runtime annotations and generics
-renamesourcefileattribute SourceFile
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions

# Keep AniVora MainActivity, MediaPlaybackService & WebView JavascriptInterface bridge methods
-keep class com.anivora.app.MainActivity { *; }
-keep class com.anivora.app.AniVoraMediaPlaybackService { *; }
-keep class com.anivora.app.MainActivity$AniVoraNativeBridge { *; }
-keepclassmembers class com.anivora.app.MainActivity$AniVoraNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Capacitor Core, Bridge & Plugin annotations
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}

# Keep Capacitor GoogleAuth plugin classes
-keep class com.codetrixstudio.capacitor.GoogleAuth.** { *; }

# Keep Google Play Services & Firebase SDK reflection targets
-keep class com.google.android.gms.** { *; }
-keep class com.google.firebase.** { *; }
-dontwarn com.google.android.gms.**
-dontwarn com.google.firebase.**
-dontwarn org.apache.cordova.**

# Keep AndroidX WebKit / Lifecycle / Core classes used by Capacitor WebView
-keep class androidx.webkit.** { *; }
-dontwarn androidx.webkit.**

# Strip verbose debug logs in release builds
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
    public static int i(...);
}
