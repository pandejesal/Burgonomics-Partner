package com.burgonomics.partner;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.pm.ApplicationInfo;
import org.junit.Test;

/**
 * Real JVM unit test for the partner app's debug-build detection.
 *
 * <p>This is the helper MainActivity uses to decide whether a failed Firebase
 * initialisation is fatal (release) or only logged (debug). It used to be an
 * inline bit test with no coverage, and the only test under src/test was the
 * Capacitor template's `assertEquals(4, 2 + 2)`. If the flag mask regresses,
 * a release build would silently continue with no push; this test fails first.
 */
public class MainActivityDebugDetectionTest {

    @Test
    public void debugFlagIsDetected() {
        assertTrue(MainActivity.isDebuggableFromFlags(ApplicationInfo.FLAG_DEBUGGABLE));
    }

    @Test
    public void zeroFlagsAreNotDebuggable() {
        assertFalse(MainActivity.isDebuggableFromFlags(0));
    }

    @Test
    public void unrelatedFlagsAreIgnoredAndTheDebugBitIsMasked() {
        int unrelated = ApplicationInfo.FLAG_ALLOW_BACKUP | ApplicationInfo.FLAG_HAS_CODE;
        assertFalse(MainActivity.isDebuggableFromFlags(unrelated));
        assertTrue(
                "debug must be detected as a masked bit, not by equality with the whole flags value",
                MainActivity.isDebuggableFromFlags(unrelated | ApplicationInfo.FLAG_DEBUGGABLE));
    }
}
