# Add project specific ProGuard rules here.
# This file is NOT wired into app/build.gradle yet: the release build keeps
# minifyEnabled false and shrinkResources false across every lane until a
# physical-device-verified release smoke test exists, because R8 can strip
# classes the Capacitor bridge resolves reflectively. These keeps are the
# starting set for when R8 is enabled -- re-add the proguardFiles line (using
# proguard-android-optimize.txt, not deprecated proguard-android.txt) at the
# same time.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# ── Capacitor / WebView keep rules ──────────────────────────────────────
-keep class com.getcapacitor.** { *; }
-keep class com.burgonomics.partner.** { *; }

# Keep JavaScript interface methods for WebView bridge.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Cordova plugin classes (used by capacitor-cordova-android-plugins).
-keep class org.apache.cordova.** { *; }

# ── AndroidX / Support ──────────────────────────────────────────────────
-keep class androidx.core.app.CoreComponentFactory { *; }

# ── Preserve line number information for debugging stack traces ─────────
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# ── Suppress common R8 warnings for libraries ──────────────────────────
-dontwarn org.apache.cordova.**
-dontwarn com.getcapacitor.**
