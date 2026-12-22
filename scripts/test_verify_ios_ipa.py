"""Hermetic tests for scripts/verify_ios_ipa.py.

No macOS tooling, no Xcode, no signing material: a synthetic IPA zip is built
in a temporary directory and codesign/security are replaced by an injectable
runner. Run with ``python3 -m unittest discover -s scripts -p "test_*.py"``.
"""
import contextlib
import datetime
import io
import os
import pathlib
import plistlib
import subprocess
import tempfile
import unittest
import zipfile
from unittest import mock

import verify_ios_ipa

TEAM_ID = "ABCDE12345"
BUNDLE_ID = "com.burgonomics.partner"
NOW = datetime.datetime(2026, 12, 22, 12, 0, 0, tzinfo=datetime.timezone.utc)
FUTURE = datetime.datetime(2027, 6, 1, 0, 0, 0)
PAST = datetime.datetime(2026, 1, 1, 0, 0, 0)


def valid_entitlements():
    return {
        "application-identifier": TEAM_ID + "." + BUNDLE_ID,
        "aps-environment": "production",
        "com.apple.developer.team-identifier": TEAM_ID,
        "keychain-access-groups": [TEAM_ID + ".*"],
    }


def valid_profile(expiration=FUTURE):
    profile = {
        "UUID": "11111111-2222-3333-4444-555555555555",
        "TeamIdentifier": [TEAM_ID],
        "Entitlements": {
            "application-identifier": TEAM_ID + "." + BUNDLE_ID,
            "aps-environment": "production",
            "com.apple.developer.team-identifier": TEAM_ID,
        },
    }
    if expiration is not None:
        profile["ExpirationDate"] = expiration
    return profile


class FakeRunner:
    """Deterministic stand-in for codesign/security with recorded argv."""

    def __init__(
        self,
        *,
        verify_rc=0,
        entitlements_rc=0,
        profile_rc=0,
        entitlements=None,
        profile=None,
        entitlements_output=None,
        profile_output=None,
    ):
        self.calls = []
        self.verify_rc = verify_rc
        self.entitlements_rc = entitlements_rc
        self.profile_rc = profile_rc
        self.entitlements = valid_entitlements() if entitlements is None else entitlements
        self.profile = valid_profile() if profile is None else profile
        self.entitlements_output = entitlements_output
        self.profile_output = profile_output
        self.verify_target_was_directory = None

    def __call__(self, argv):
        argv = list(argv)
        self.calls.append(argv)
        if argv[:1] == ["codesign"] and "--verify" in argv:
            self.verify_target_was_directory = pathlib.Path(argv[-1]).is_dir()
            return subprocess.CompletedProcess(argv, self.verify_rc, "", "verify failed")
        if argv[:1] == ["codesign"] and "-d" in argv:
            output = self.entitlements_output
            if output is None:
                output = plistlib.dumps(self.entitlements).decode("utf-8")
            return subprocess.CompletedProcess(argv, self.entitlements_rc, output, "")
        if argv[:1] == ["security"] and argv[1:2] == ["cms"]:
            output = self.profile_output
            if output is None:
                output = plistlib.dumps(self.profile).decode("utf-8")
            return subprocess.CompletedProcess(argv, self.profile_rc, output, "")
        return subprocess.CompletedProcess(argv, 127, "", "unexpected command")


def write_ipa(directory, name="App.ipa", *, include_app=True, entries=None, extra_members=None):
    path = pathlib.Path(directory) / name
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        if include_app:
            archive.writestr(
                "Payload/App.app/Info.plist",
                plistlib.dumps({"CFBundleIdentifier": BUNDLE_ID}),
            )
            archive.writestr("Payload/App.app/App", b"#!/bin/sh\n")
            archive.writestr("Payload/App.app/embedded.mobileprovision", b"synthetic-profile")
        for member_name, content in (entries or {}).items():
            archive.writestr(member_name, content)
        for member_name, content in (extra_members or {}).items():
            archive.writestr(member_name, content)
    return path


class VerifyIpaTest(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self.addCleanup(self._temp.cleanup)
        self.dir = pathlib.Path(self._temp.name)

    def test_valid_ipa_passes_and_invokes_expected_native_checks(self):
        ipa = write_ipa(self.dir)
        runner = FakeRunner()
        result = verify_ios_ipa.verify_ipa(
            ipa, TEAM_ID, BUNDLE_ID, runner=runner, now=NOW
        )
        self.assertEqual(result, ipa)
        self.assertTrue(
            runner.verify_target_was_directory,
            "codesign verification must receive the extracted Payload/*.app directory",
        )
        verify_call = next(call for call in runner.calls if call[:2] == ["codesign", "--verify"])
        self.assertIn("--deep", verify_call)
        self.assertIn("--strict", verify_call)
        self.assertIn("App.app", verify_call[-1])
        ent_call = next(call for call in runner.calls if call[:1] == ["codesign"] and "-d" in call)
        self.assertIn("--entitlements", ent_call)
        profile_call = next(call for call in runner.calls if call[:3] == ["security", "cms", "-D"])
        self.assertIn("-i", profile_call)
        self.assertTrue(profile_call[-1].endswith("embedded.mobileprovision"))

    def test_rejects_zero_or_multiple_ipas(self):
        expected = self.dir / "App.ipa"
        with self.assertRaisesRegex(
            verify_ios_ipa.VerificationError, "exactly one exported IPA.*found 0"
        ):
            verify_ios_ipa.verify_ipa(expected, TEAM_ID, BUNDLE_ID, runner=FakeRunner(), now=NOW)
        write_ipa(self.dir)
        write_ipa(self.dir, "Second.ipa")
        with self.assertRaisesRegex(
            verify_ios_ipa.VerificationError, "exactly one exported IPA.*found 2"
        ):
            verify_ios_ipa.verify_ipa(expected, TEAM_ID, BUNDLE_ID, runner=FakeRunner(), now=NOW)

    def test_rejects_unexpected_ipa_filename(self):
        write_ipa(self.dir, "Other.ipa")
        with self.assertRaisesRegex(
            verify_ios_ipa.VerificationError, "expected the exported IPA to be App.ipa, found Other.ipa"
        ):
            verify_ios_ipa.verify_ipa(
                self.dir / "App.ipa", TEAM_ID, BUNDLE_ID, runner=FakeRunner(), now=NOW
            )

    def test_rejects_missing_or_multiple_payload_app_bundles(self):
        write_ipa(self.dir, include_app=False, entries={"README.txt": "no app"})
        with self.assertRaisesRegex(verify_ios_ipa.VerificationError, r"Payload/\*\.app"):
            verify_ios_ipa.verify_ipa(
                self.dir / "App.ipa", TEAM_ID, BUNDLE_ID, runner=FakeRunner(), now=NOW
            )
        for child in self.dir.iterdir():
            child.unlink()
        write_ipa(self.dir, entries={"Payload/Other.app/Info.plist": b"x"})
        with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "multiple Payload"):
            verify_ios_ipa.verify_ipa(
                self.dir / "App.ipa", TEAM_ID, BUNDLE_ID, runner=FakeRunner(), now=NOW
            )

    def test_rejects_invalid_zip_and_unsafe_member_paths(self):
        (self.dir / "App.ipa").write_bytes(b"not a zip")
        with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "not a valid zip"):
            verify_ios_ipa.verify_ipa(
                self.dir / "App.ipa", TEAM_ID, BUNDLE_ID, runner=FakeRunner(), now=NOW
            )
        for index, name in enumerate(("../escape.txt", "/absolute.txt")):
            child_dir = self.dir / ("unsafe-" + str(index))
            child_dir.mkdir()
            write_ipa(child_dir, entries={name: "x"})
            with self.subTest(member=name):
                with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "member path"):
                    verify_ios_ipa.verify_ipa(
                        child_dir / "App.ipa", TEAM_ID, BUNDLE_ID, runner=FakeRunner(), now=NOW
                    )

    def test_rejects_failed_codesign_verification(self):
        write_ipa(self.dir)
        runner = FakeRunner(verify_rc=1)
        with self.assertRaisesRegex(
            verify_ios_ipa.VerificationError, "codesign --verify --deep --strict failed"
        ):
            verify_ios_ipa.verify_ipa(
                self.dir / "App.ipa", TEAM_ID, BUNDLE_ID, runner=runner, now=NOW
            )
        self.assertEqual(len(runner.calls), 1, "a failed codesign verify must stop the checks")

    def test_rejects_bad_signed_entitlements(self):
        write_ipa(self.dir)
        variants = {}
        missing = valid_entitlements()
        missing.pop("application-identifier")
        variants["missing application-identifier"] = {"entitlements": missing}
        wrong_team = valid_entitlements()
        wrong_team["application-identifier"] = "OTHER12345." + BUNDLE_ID
        variants["wrong team"] = {"entitlements": wrong_team}
        wrong_bundle = valid_entitlements()
        wrong_bundle["application-identifier"] = TEAM_ID + ".com.other"
        variants["wrong bundle"] = {"entitlements": wrong_bundle}
        development = valid_entitlements()
        development["aps-environment"] = "development"
        variants["non-production push"] = {"entitlements": development}
        no_push = valid_entitlements()
        no_push.pop("aps-environment")
        variants["missing push"] = {"entitlements": no_push}
        wrong_team_claim = valid_entitlements()
        wrong_team_claim["com.apple.developer.team-identifier"] = "OTHER12345"
        variants["wrong team identifier claim"] = {"entitlements": wrong_team_claim}
        for label, overrides in variants.items():
            with self.subTest(case=label):
                runner = FakeRunner(**overrides)
                with self.assertRaises(verify_ios_ipa.VerificationError) as caught:
                    verify_ios_ipa.verify_ipa(
                        self.dir / "App.ipa", TEAM_ID, BUNDLE_ID, runner=runner, now=NOW
                    )
                self.assertNotIn(TEAM_ID, str(caught.exception), "must not echo APPLE_TEAM_ID")

        with self.subTest(case="codesign entitlement read fails"):
            with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "could not read"):
                verify_ios_ipa.verify_ipa(
                    self.dir / "App.ipa",
                    TEAM_ID,
                    BUNDLE_ID,
                    runner=FakeRunner(entitlements_rc=1),
                    now=NOW,
                )
        with self.subTest(case="malformed entitlement output"):
            with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "XML plist"):
                verify_ios_ipa.verify_ipa(
                    self.dir / "App.ipa",
                    TEAM_ID,
                    BUNDLE_ID,
                    runner=FakeRunner(entitlements_output="not an xml plist"),
                    now=NOW,
                )

    def test_rejects_missing_or_invalid_embedded_profile(self):
        no_profile_dir = self.dir / "no-profile"
        no_profile_dir.mkdir()
        ipa = no_profile_dir / "App.ipa"
        with zipfile.ZipFile(ipa, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("Payload/App.app/Info.plist", b"x")
        with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "embedded.mobileprovision missing"):
            verify_ios_ipa.verify_ipa(
                ipa, TEAM_ID, BUNDLE_ID, runner=FakeRunner(), now=NOW
            )

        bad_ip_dir = self.dir / "bad-profile"
        bad_ip_dir.mkdir()
        write_ipa(bad_ip_dir)
        ipa = bad_ip_dir / "App.ipa"
        variants = {}
        wrong_team = valid_profile()
        wrong_team["TeamIdentifier"] = ["OTHER12345"]
        variants["wrong team"] = {"profile": wrong_team}
        missing_team = valid_profile()
        missing_team.pop("TeamIdentifier")
        variants["missing team"] = {"profile": missing_team}
        wrong_bundle = valid_profile()
        wrong_bundle["Entitlements"]["application-identifier"] = TEAM_ID + ".com.other"
        variants["wrong bundle"] = {"profile": wrong_bundle}
        wrong_push = valid_profile()
        wrong_push["Entitlements"]["aps-environment"] = "development"
        variants["non-production push"] = {"profile": wrong_push}
        no_entitlements = valid_profile()
        no_entitlements.pop("Entitlements")
        variants["missing entitlements"] = {"profile": no_entitlements}
        wrong_ent_team = valid_profile()
        wrong_ent_team["Entitlements"]["com.apple.developer.team-identifier"] = "OTHER12345"
        variants["wrong ent team"] = {"profile": wrong_ent_team}
        for label, overrides in variants.items():
            with self.subTest(case=label):
                with self.assertRaises(verify_ios_ipa.VerificationError):
                    verify_ios_ipa.verify_ipa(
                        ipa, TEAM_ID, BUNDLE_ID, runner=FakeRunner(**overrides), now=NOW
                    )
        with self.subTest(case="profile decode fails"):
            with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "could not decode"):
                verify_ios_ipa.verify_ipa(
                    ipa, TEAM_ID, BUNDLE_ID, runner=FakeRunner(profile_rc=1), now=NOW
                )
        with self.subTest(case="malformed profile output"):
            with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "XML plist"):
                verify_ios_ipa.verify_ipa(
                    ipa,
                    TEAM_ID,
                    BUNDLE_ID,
                    runner=FakeRunner(profile_output="not xml"),
                    now=NOW,
                )

    def test_profile_expiration_is_enforced_when_present(self):
        write_ipa(self.dir)
        ipa = self.dir / "App.ipa"
        with self.subTest(case="expired"):
            with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "expired"):
                verify_ios_ipa.verify_ipa(
                    ipa,
                    TEAM_ID,
                    BUNDLE_ID,
                    runner=FakeRunner(profile=valid_profile(expiration=PAST)),
                    now=NOW,
                )
        with self.subTest(case="future passes"):
            verify_ios_ipa.verify_ipa(
                ipa,
                TEAM_ID,
                BUNDLE_ID,
                runner=FakeRunner(profile=valid_profile(expiration=FUTURE)),
                now=NOW,
            )
        with self.subTest(case="absent expiration is not checkable"):
            verify_ios_ipa.verify_ipa(
                ipa,
                TEAM_ID,
                BUNDLE_ID,
                runner=FakeRunner(profile=valid_profile(expiration=None)),
                now=NOW,
            )
        with self.subTest(case="malformed expiration fails closed"):
            with self.assertRaisesRegex(verify_ios_ipa.VerificationError, "ExpirationDate is malformed"):
                verify_ios_ipa.verify_ipa(
                    ipa,
                    TEAM_ID,
                    BUNDLE_ID,
                    runner=FakeRunner(profile=valid_profile(expiration="not-a-date")),
                    now=NOW,
                )

    def test_main_reads_team_id_from_env_and_fails_closed_without_it(self):
        self.assertEqual(verify_ios_ipa.DEFAULT_BUNDLE_ID, BUNDLE_ID)
        ipa = write_ipa(self.dir)
        with mock.patch.dict(os.environ, {}, clear=True):
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(io.StringIO()):
                code = verify_ios_ipa.main(["--ipa", str(ipa)], runner=FakeRunner(), now=NOW)
            self.assertEqual(code, 1)
            self.assertIn("APPLE_TEAM_ID is required", stderr.getvalue())

        with mock.patch.dict(os.environ, {"APPLE_TEAM_ID": TEAM_ID}, clear=True):
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
                code = verify_ios_ipa.main(["--ipa", str(ipa)], runner=FakeRunner(), now=NOW)
            self.assertEqual(code, 0)
            self.assertIn("Verified signed iOS IPA", stdout.getvalue())

        with mock.patch.dict(os.environ, {"APPLE_TEAM_ID": TEAM_ID}, clear=True):
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = verify_ios_ipa.main(
                    ["--ipa", str(ipa), "--bundle-id", "com.wrong"],
                    runner=FakeRunner(),
                    now=NOW,
                )
            self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
