"""Fail-closed verification of an exported signed iOS IPA before upload.

Runs on the macOS release runner after ``scripts/archive_ios.py`` exports the
IPA and before the IPA is uploaded as an artifact or sent to App Store Connect
(TestFlight). The checks are deliberately fail-closed:

- the export directory must contain exactly one IPA, and it must be the
  expected file (``build/ipa/App.ipa``);
- the IPA must contain exactly one ``Payload/*.app`` bundle;
- ``codesign --verify --deep --strict`` must succeed on the extracted bundle;
- the signed entitlements must carry
  ``application-identifier == <APPLE_TEAM_ID>.<bundle id>`` and
  ``aps-environment == production``;
- the embedded provisioning profile (decoded with ``security cms -D -i``) must
  match the same team, bundle id, production push environment, and its
  ``ExpirationDate`` must not be in the past when present.

The script uses only the Python standard library. Native commands run through
an injectable runner so the contract can be tested hermetically on any host.
"""
from __future__ import annotations

import argparse
import datetime
import os
import pathlib
import plistlib
import stat
import subprocess
import sys
import tempfile
import zipfile

DEFAULT_BUNDLE_ID = "com.burgonomics.partner"


class VerificationError(ValueError):
    """The exported IPA failed a fail-closed verification check."""


def default_runner(argv):
    """Run one native command without raising on non-zero exit."""
    return subprocess.run(
        list(argv),
        check=False,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def _as_text(value):
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return str(value)


def _run_native(argv, runner):
    try:
        result = (runner or default_runner)(list(argv))
    except OSError as error:
        raise VerificationError("could not execute " + argv[0] + ": " + type(error).__name__) from None
    return int(result.returncode), _as_text(result.stdout), _as_text(result.stderr)


def _plist_from_output(output, label):
    """Parse the XML plist emitted by codesign/security, tolerate diagnostics."""
    text = _as_text(output)
    start = text.find("<?xml")
    if start == -1:
        start = text.find("<plist")
    if start == -1:
        raise VerificationError(label + " did not emit an XML plist")
    end = text.find("</plist>", start)
    xml_text = text[start : end + len("</plist>")] if end != -1 else text[start:]
    try:
        data = plistlib.loads(xml_text.encode("utf-8"))
    except Exception as error:  # plistlib raises several parse exception types
        raise VerificationError(label + " returned an unparseable plist (" + type(error).__name__ + ")") from None
    if not isinstance(data, dict):
        raise VerificationError(label + " plist root is not a dictionary")
    return data


def select_ipa(ipa_path):
    """Require exactly one IPA in the export directory, at the expected path."""
    expected = pathlib.Path(ipa_path)
    directory = expected.parent
    if not directory.is_dir():
        raise VerificationError("IPA export directory does not exist: " + str(directory))
    candidates = sorted(
        child
        for child in directory.iterdir()
        if child.is_file() and child.suffix.lower() == ".ipa"
    )
    if len(candidates) != 1:
        raise VerificationError(
            "expected exactly one exported IPA in %s, found %d" % (directory, len(candidates))
        )
    found = candidates[0]
    if found.name != expected.name:
        raise VerificationError(
            "expected the exported IPA to be %s, found %s" % (expected.name, found.name)
        )
    if found.stat().st_size <= 0:
        raise VerificationError("expected IPA is empty: " + str(expected))
    return found


def _safe_member_parts(name):
    normalized = str(name).replace("\\", "/")
    if normalized.startswith("/") or (len(normalized) >= 2 and normalized[1] == ":"):
        raise VerificationError("IPA contains an absolute member path: " + str(name))
    parts = [part for part in normalized.split("/") if part not in ("", ".")]
    if not parts or any(part == ".." for part in parts):
        raise VerificationError("IPA contains an unsafe member path: " + str(name))
    return parts


def extract_app(ipa_path, destination):
    """Extract the IPA safely and return the single extracted Payload/*.app path."""
    dest = pathlib.Path(destination)
    dest.mkdir(parents=True, exist_ok=True)
    try:
        with zipfile.ZipFile(ipa_path) as archive:
            infos = archive.infolist()
            app_names = set()
            for info in infos:
                parts = _safe_member_parts(info.filename)
                if len(parts) >= 2 and parts[0] == "Payload" and parts[1].endswith(".app"):
                    app_names.add(parts[1])
            if not app_names:
                raise VerificationError("IPA does not contain a Payload/*.app bundle")
            if len(app_names) != 1:
                raise VerificationError("IPA contains multiple Payload/*.app bundles")
            app_name = next(iter(app_names))
            app_path = dest / "Payload" / app_name

            for info in infos:
                parts = _safe_member_parts(info.filename)
                target = dest.joinpath(*parts)
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                mode = (info.external_attr >> 16) & 0xFFFF
                if stat.S_ISLNK(mode):
                    link = archive.read(info).decode("utf-8")
                    resolved_target = (target.parent / link).resolve()
                    try:
                        resolved_target.relative_to(dest.resolve())
                    except ValueError:
                        raise VerificationError(
                            "IPA symlink escapes the extraction root: " + info.filename
                        ) from None
                    if target.exists() or target.is_symlink():
                        target.unlink()
                    os.symlink(link, target)
                else:
                    data = archive.read(info)
                    if target.exists() and target.is_dir():
                        raise VerificationError(
                            "IPA file conflicts with a directory: " + info.filename
                        )
                    target.write_bytes(data)
                    permissions = mode & 0o777
                    if permissions:
                        os.chmod(target, permissions)
    except zipfile.BadZipFile:
        raise VerificationError("IPA is not a valid zip archive") from None
    if not app_path.is_dir():
        raise VerificationError("IPA Payload/*.app bundle is not a directory")
    return app_path


def require_entitlements(entitlements, team_id, bundle_id):
    """Check the signed app entitlements match team + bundle + production push."""
    expected_app_id = team_id + "." + bundle_id
    if entitlements.get("application-identifier") != expected_app_id:
        raise VerificationError(
            "signed entitlements application-identifier does not equal APPLE_TEAM_ID." + bundle_id
        )
    if entitlements.get("aps-environment") != "production":
        raise VerificationError("signed entitlements aps-environment is not production")
    team = entitlements.get("com.apple.developer.team-identifier")
    if team is not None and team != team_id:
        raise VerificationError("signed entitlements team identifier does not equal APPLE_TEAM_ID")


def _parse_expiration(value):
    if isinstance(value, datetime.datetime):
        expiration = value
    elif isinstance(value, str):
        try:
            expiration = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            raise VerificationError("embedded provisioning profile ExpirationDate is malformed") from None
    else:
        raise VerificationError("embedded provisioning profile ExpirationDate is malformed")
    if expiration.tzinfo is None:
        expiration = expiration.replace(tzinfo=datetime.timezone.utc)
    return expiration


def require_profile(profile, team_id, bundle_id, now=None):
    """Check embedded profile team/bundle/push entitlements and expiry."""
    teams = profile.get("TeamIdentifier")
    if isinstance(teams, str):
        team_ok = teams == team_id
    elif isinstance(teams, list):
        team_ok = team_id in teams
    else:
        team_ok = False
    if not team_ok:
        raise VerificationError("embedded provisioning profile TeamIdentifier does not match APPLE_TEAM_ID")

    entitlements = profile.get("Entitlements")
    if not isinstance(entitlements, dict):
        raise VerificationError("embedded provisioning profile has no Entitlements dictionary")
    expected_app_id = team_id + "." + bundle_id
    if entitlements.get("application-identifier") != expected_app_id:
        raise VerificationError(
            "embedded provisioning profile application-identifier does not match APPLE_TEAM_ID."
            + bundle_id
        )
    if entitlements.get("aps-environment") != "production":
        raise VerificationError("embedded provisioning profile aps-environment is not production")
    profile_team = entitlements.get("com.apple.developer.team-identifier")
    if profile_team is not None and profile_team != team_id:
        raise VerificationError("embedded provisioning profile team identifier does not match APPLE_TEAM_ID")

    expiration_value = profile.get("ExpirationDate")
    if expiration_value is not None:
        expiration = _parse_expiration(expiration_value)
        current = now if now is not None else datetime.datetime.now(datetime.timezone.utc)
        if current.tzinfo is None:
            current = current.replace(tzinfo=datetime.timezone.utc)
        if expiration <= current:
            raise VerificationError("embedded provisioning profile is expired")


def verify_app(app_path, team_id, bundle_id, runner=None, now=None):
    """Verify one extracted app bundle's signature, entitlements and profile."""
    app = pathlib.Path(app_path)
    if not app.is_dir():
        raise VerificationError("extracted app bundle missing: " + str(app))
    if not team_id or not bundle_id:
        raise VerificationError("team id and bundle id are required to verify the IPA")

    code, _out, _err = _run_native(
        ["codesign", "--verify", "--deep", "--strict", "--verbose=2", str(app)], runner
    )
    if code != 0:
        raise VerificationError("codesign --verify --deep --strict failed for the exported IPA")

    code, out, err = _run_native(
        ["codesign", "-d", "--entitlements", ":-", "--xml", str(app)], runner
    )
    if code != 0:
        raise VerificationError("codesign could not read the signed entitlements")
    entitlement_output = out if ("<?xml" in out or "<plist" in out) else err
    entitlements = _plist_from_output(entitlement_output, "codesign entitlements")
    require_entitlements(entitlements, team_id, bundle_id)

    profile_path = app / "embedded.mobileprovision"
    if not profile_path.is_file():
        raise VerificationError("embedded.mobileprovision missing from the signed app bundle")
    code, out, err = _run_native(["security", "cms", "-D", "-i", str(profile_path)], runner)
    if code != 0:
        raise VerificationError("security cms could not decode embedded.mobileprovision")
    profile_output = out if ("<?xml" in out or "<plist" in out) else err
    profile = _plist_from_output(profile_output, "embedded.mobileprovision")
    require_profile(profile, team_id, bundle_id, now=now)


def verify_ipa(ipa_path, team_id, bundle_id, runner=None, now=None):
    """Run every fail-closed check against the exported IPA; returns its path."""
    expected = select_ipa(ipa_path)
    with tempfile.TemporaryDirectory(prefix="verify-ios-ipa-") as temp:
        app = extract_app(expected, temp)
        verify_app(app, team_id, bundle_id, runner=runner, now=now)
    return expected


def main(argv=None, runner=None, now=None):
    parser = argparse.ArgumentParser(description="Verify an exported signed iOS IPA before upload")
    parser.add_argument("--ipa", default="build/ipa/App.ipa", help="expected exported IPA path")
    parser.add_argument(
        "--bundle-id",
        default=DEFAULT_BUNDLE_ID,
        help="expected app bundle identifier",
    )
    parser.add_argument(
        "--team-id",
        default=None,
        help="Apple team id (defaults to APPLE_TEAM_ID from the environment)",
    )
    args = parser.parse_args(argv)
    team_id = args.team_id if args.team_id is not None else os.environ.get("APPLE_TEAM_ID", "")
    try:
        if not team_id:
            raise VerificationError("APPLE_TEAM_ID is required to verify the exported IPA")
        expected = verify_ipa(
            args.ipa,
            team_id,
            args.bundle_id,
            runner=runner,
            now=now,
        )
    except Exception as error:  # fail closed with a sanitized message
        message = str(error) or type(error).__name__
        print("::error::iOS IPA verification failed: " + message, file=sys.stderr, flush=True)
        return 1
    print("Verified signed iOS IPA: " + str(expected), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
