"""Static privacy-manifest contract for the Partner iOS app.

Parses the real `PrivacyInfo.xcprivacy` with the standard-library `plistlib`, so
this runs on any machine with Python and needs no macOS, Xcode, signing or
native command.

Scope, deliberately narrow: this pins what the *app bundle* declares. It is not
an aggregated built-framework privacy report, not proof that every SDK's own
manifest is compliant, and not App Store acceptance. Those need a resolved
Xcode archive.

Ownership evidence used to justify the assertions (bounded source scans, not
binary proof):

- `parent-partner-ios-api-inventory-r1.json` in the phase39 evidence folder:
  146 native source files across `ios/App/App`, `@capacitor`, `@capacitor-firebase`
  and `@aparajita`; exactly 6 matches, all `UserDefaults`; zero
  `FileTimestamp`, `DiskSpace` or `SystemBootTime` matches.
- Those 6 are `@capacitor/preferences` `Preferences.swift:18-19`
  (`UserDefaults.standard`) and its migration path
  `PreferencesPlugin.swift:89-114` — the app-only defaults store.
- The installed Capacitor 8.6.0 bundled `PrivacyInfo.xcprivacy` files declare
  empty accessed-API arrays.
- `App.entitlements` declares no App Group.
"""

import hashlib
import json
import plistlib
import unittest
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent.parent
MANIFEST = APP_ROOT / "ios" / "App" / "App" / "PrivacyInfo.xcprivacy"
INFO_PLIST = APP_ROOT / "ios" / "App" / "App" / "Info.plist"
ENTITLEMENTS = APP_ROOT / "ios" / "App" / "App" / "App.entitlements"

# Categories whose app-level declarations had no supporting call site.
UNSUPPORTED_CATEGORIES = {
    "NSPrivacyAccessedAPICategoryFileTimestamp": "C617.1",
    "NSPrivacyAccessedAPICategoryDiskSpace": "85F4.1",
    "NSPrivacyAccessedAPICategorySystemBootTime": "35F9.1",
}

USER_DEFAULTS_CATEGORY = "NSPrivacyAccessedAPICategoryUserDefaults"


def load_manifest():
    with MANIFEST.open("rb") as handle:
        return plistlib.load(handle)


def accessed_api_map(manifest):
    """Category -> sorted reasons, as declared in the app manifest."""
    return {
        entry["NSPrivacyAccessedAPIType"]: sorted(entry.get("NSPrivacyAccessedAPITypeReasons", []))
        for entry in manifest.get("NSPrivacyAccessedAPITypes", [])
    }


def collected_data_digest(manifest):
    """Hash of the collected-data block, so it can be proven unchanged."""
    block = manifest.get("NSPrivacyCollectedDataTypes", [])
    return hashlib.sha256(json.dumps(block, sort_keys=True).encode("utf-8")).hexdigest()


class AccessedAPIDeclarations(unittest.TestCase):
    def setUp(self):
        self.manifest = load_manifest()
        self.declared = accessed_api_map(self.manifest)

    def test_user_defaults_is_declared_with_ca92_1(self):
        # CA92.1 is the app-only defaults reason. It is the one category with a
        # traced call site (@capacitor/preferences).
        self.assertIn(USER_DEFAULTS_CATEGORY, self.declared)
        self.assertEqual(self.declared[USER_DEFAULTS_CATEGORY], ["CA92.1"])

    def test_user_defaults_does_not_claim_app_group_access(self):
        # 1C8F.1 means defaults shared between App Group members. The app has no
        # App Group entitlement and the plugin uses UserDefaults.standard, so
        # claiming it would be a false declaration.
        self.assertNotIn(
            "1C8F.1",
            self.declared.get(USER_DEFAULTS_CATEGORY, []),
            "App Group defaults reason is not supported by app entitlements or plugin code",
        )

    def test_unsupported_categories_are_absent(self):
        for category, code in UNSUPPORTED_CATEGORIES.items():
            with self.subTest(category=category):
                self.assertNotIn(
                    category,
                    self.declared,
                    f"{category} has no app/plugin call site; {code} must not be declared",
                )

    def test_no_category_carries_an_invented_reason(self):
        # E174.1 is the low-space *check* reason. Neither it nor a disk-space
        # display feature exists, so it must never appear as a substitute.
        all_reasons = {code for codes in self.declared.values() for code in codes}
        self.assertNotIn("E174.1", all_reasons)
        self.assertEqual(all_reasons, {"CA92.1"})

    def test_every_declared_entry_has_a_known_shape(self):
        for entry in self.manifest.get("NSPrivacyAccessedAPITypes", []):
            self.assertIsInstance(entry["NSPrivacyAccessedAPIType"], str)
            self.assertTrue(entry["NSPrivacyAccessedAPITypeReasons"])

class TrackingAndCollectedData(unittest.TestCase):
    def setUp(self):
        self.manifest = load_manifest()

    def test_tracking_stays_off_and_has_no_domains(self):
        self.assertIs(self.manifest["NSPrivacyTracking"], False)
        self.assertEqual(self.manifest["NSPrivacyTrackingDomains"], [])

    def test_collected_data_block_is_byte_stable(self):
        # Pinned so a later edit to the accessed-API section cannot quietly
        # change Nutrition Label claims. The expected digest is recorded from
        # the pre-change manifest.
        #
        # Re-reviewed 2026-11-29 (D14): PhysicalAddress and PurchaseHistory were
        # added after the round-2 verifier showed the app renders them.
        # Re-reviewed 2026-12-17 (R4-F17): PreciseLocation was REMOVED. The app
        # has no location API (see test_precise_location_is_not_claimed), so the
        # declaration claimed data the bundle cannot collect. Digest updated with
        # that intentional change.
        self.assertEqual(
            collected_data_digest(self.manifest),
            "ff9bfbd540197cf84a9ea5119c98db0580495edf0e5b02a0e2db7a5f2450f87b",
            "collected-data declarations changed; re-review them explicitly",
        )

    def test_customer_order_data_types_are_declared(self):
        # D14 (session 20261129): the partner app renders the customer's delivery
        # address and the order history with its payment references
        # (OrderDetailPage). Apple's labels and this manifest are what the store
        # and the operator see, so those categories must be declared,
        # app-functionality, linked, and not used for tracking.
        declared = {
            entry["NSPrivacyCollectedDataType"]: entry
            for entry in self.manifest.get("NSPrivacyCollectedDataTypes", [])
        }
        for data_type in (
            "NSPrivacyCollectedDataTypePhysicalAddress",
            "NSPrivacyCollectedDataTypePurchaseHistory",
        ):
            with self.subTest(data_type=data_type):
                self.assertIn(data_type, declared, f"{data_type} is processed but not declared")
                entry = declared[data_type]
                self.assertIs(entry["NSPrivacyCollectedDataTypeLinked"], True)
                self.assertIs(entry["NSPrivacyCollectedDataTypeTracking"], False)
                self.assertIn(
                    "NSPrivacyCollectedDataTypePurposeAppFunctionality",
                    entry["NSPrivacyCollectedDataTypePurposes"],
                )

    def test_precise_location_is_not_claimed(self):
        # R4-F17: "collected" means transmitted off the device. The partner app
        # renders a coordinate pair that arrives in order data; it never reads
        # one. Declaring PreciseLocation overstates the processing, and an
        # unsupported collected-data claim is its own App Review finding.
        declared = {
            entry["NSPrivacyCollectedDataType"]
            for entry in self.manifest.get("NSPrivacyCollectedDataTypes", [])
        }
        self.assertNotIn("NSPrivacyCollectedDataTypePreciseLocation", declared)

        # Static evidence for the claim above, bounded to what proves absence:
        # no iOS usage-description key, no geolocation plugin in the SPM graph,
        # and no geolocation dependency in package.json.
        with INFO_PLIST.open("rb") as handle:
            info = plistlib.load(handle)
        for key in (
            "NSLocationWhenInUseUsageDescription",
            "NSLocationAlwaysAndWhenInUseUsageDescription",
            "NSLocationAlwaysUsageDescription",
            "NSLocationTemporaryUsageDescriptionDictionary",
        ):
            self.assertNotIn(key, info, f"{key} would imply a location feature")

        package_json = json.loads((APP_ROOT / "package.json").read_text(encoding="utf-8"))
        dependencies = {
            **package_json.get("dependencies", {}),
            **package_json.get("devDependencies", {}),
        }
        self.assertNotIn("@capacitor/geolocation", dependencies)

        spm = (APP_ROOT / "ios" / "App" / "CapApp-SPM" / "Package.swift").read_text(
            encoding="utf-8"
        )
        self.assertNotIn("geolocation", spm.lower())


class AppBundleConfiguration(unittest.TestCase):
    def test_info_plist_has_no_arbitrary_load_ats_exception(self):
        with INFO_PLIST.open("rb") as handle:
            info = plistlib.load(handle)
        ats = info.get("NSAppTransportSecurity", {})
        self.assertNotIn(
            "NSAllowsArbitraryLoads",
            ats,
            "default ATS must apply; no arbitrary-load exception is approved",
        )

    def test_no_unused_fetch_background_mode(self):
        with INFO_PLIST.open("rb") as handle:
            info = plistlib.load(handle)
        self.assertEqual(
            info.get("UIBackgroundModes"),
            ["remote-notification"],
            "fetch must not be declared without background-fetch code; FCM uses remote-notification",
        )

    def test_wkapp_bound_domains_align_with_partner_hosts(self):
        with INFO_PLIST.open("rb") as handle:
            info = plistlib.load(handle)
        domains = info.get("WKAppBoundDomains", [])
        for host in ("burgonomics.com", "partner.burgonomics.com", "burgonomics.netlify.app"):
            self.assertIn(host, domains)
        self.assertIn("burgonomics-prod.firebaseapp.com", domains)
        # The shell's OWN origin must be app-bound: capacitor.config.ts sets
        # limitsNavigationsToAppBoundDomains: true and the WebView is served
        # from capacitor://localhost, and @capacitor/cli documents that
        # "localhost (or server.hostname) also needs to be added to the
        # WKAppBoundDomains list". Its absence silently breaks bridge injection.
        self.assertIn("localhost", domains)
        # R4-F7: the RELEASE plist carried the STAGING auth host, spending one of
        # Apple's ten app-bound slots on a project the store build never talks to
        # (and contradicting MAC_INSTRUCTIONS' "9 entries"). Staging hosts belong
        # to a staging build, not to the App Store bundle.
        self.assertNotIn("burgonomics-7faa8.firebaseapp.com", domains)
        self.assertLessEqual(
            len(domains),
            10,
            "WKAppBoundDomains is capped at 10 domains; localhost (mandatory) uses the last slot",
        )

    def test_entitlements_declare_no_app_group(self):
        with ENTITLEMENTS.open("rb") as handle:
            entitlements = plistlib.load(handle)
        self.assertNotIn("com.apple.security.application-groups", entitlements)
        # Sanity: the file parsed as a real entitlements dict.
        self.assertIn("aps-environment", entitlements)


if __name__ == "__main__":
    unittest.main()
