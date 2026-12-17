package com.burgonomics.partner;

import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.util.Log;
import com.getcapacitor.BridgeActivity;
import com.google.firebase.FirebaseApp;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "MainActivity";

    // Fixed text: it must describe the condition without naming any config value.
    private static final String FIREBASE_INIT_FAILED =
            "Firebase did not initialize: no default FirebaseApp. "
                    + "android/app/google-services.json is missing or does not register "
                    + "com.burgonomics.partner.";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Initialize Firebase BEFORE Capacitor loads plugins, so messaging is
        // ready when the push plugin registers.
        FirebaseApp app = FirebaseApp.initializeApp(this);
        if (app == null) {
            // The previous code discarded this return value. FirebaseApp
            // .initializeApp returns null when no default app can be created
            // (missing/unregistered google-services.json), and every later FCM
            // call then throws into a caught log line: a shell that silently
            // never receives a kitchen push, with nothing at launch explaining
            // why. Surface it: loud in debug, fatal in a release build.
            if (isDebuggable()) {
                Log.e(TAG, FIREBASE_INIT_FAILED);
            } else {
                throw new IllegalStateException(FIREBASE_INIT_FAILED);
            }
        }
        super.onCreate(savedInstanceState);
    }

    /**
     * Pure predicate behind {@link #isDebuggable()}. Extracted so a real JVM
     * unit test (android/app/src/test) can exercise the actual debug detection
     * without an Activity or Robolectric; a regression in the mask fails
     * `./gradlew testDebugUnitTest` instead of shipping silently.
     */
    static boolean isDebuggableFromFlags(int applicationFlags) {
        return (applicationFlags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    /**
     * Debug build detection without BuildConfig: AGP 8 does not generate
     * BuildConfig unless buildFeatures.buildConfig is enabled, so reading the
     * application's own debuggable flag cannot break the compile.
     */
    private boolean isDebuggable() {
        return isDebuggableFromFlags(getApplicationInfo().flags);
    }
}
