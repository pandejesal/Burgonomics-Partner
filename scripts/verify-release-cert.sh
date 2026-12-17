#!/bin/bash
# Verify a signed release artifact carries the pinned upload-certificate
# SHA-256 (RELEASE_CERT_SHA256). Fail closed: a missing/malformed pin, an
# unreadable artifact, or a digest mismatch all exit 1 BEFORE upload.
# APKs go through apksigner (verify + print-certs); AABs (APK Signature
# Scheme bundles signed as JARs) fall back to keytool -printcert -jarfile.
# The expected value is only ever compared, never printed.
set -euo pipefail

artifact="${1:-}"
if [ -z "$artifact" ] || [ ! -s "$artifact" ]; then
  echo "::error::release artifact missing or empty: ${artifact:-<none given>}"
  exit 1
fi

normalize() {
  printf '%s' "$1" | tr -cd '0-9a-fA-F' | tr 'A-Z' 'a-z'
}

expected="$(normalize "${RELEASE_CERT_SHA256:-}")"
if [ "${#expected}" -ne 64 ]; then
  echo "::error::RELEASE_CERT_SHA256 must be set to the 64-hex SHA-256 of the upload certificate -- refusing to upload an unverified artifact"
  exit 1
fi

actual=""
case "$artifact" in
  *.apk)
    apksigner_bin=""
    for candidate in "${ANDROID_SDK_ROOT:-}"/build-tools/*/apksigner "${ANDROID_HOME:-}"/build-tools/*/apksigner; do
      [ -x "$candidate" ] && apksigner_bin="$candidate"
    done
    if [ -n "$apksigner_bin" ]; then
      # `verify --print-certs` both validates the signature and prints the
      # signer digest ("Signer #1 certificate SHA-256 digest: aa:bb:...").
      certs="$("$apksigner_bin" verify --print-certs "$artifact")"
      actual="$(printf '%s\n' "$certs" | awk '/SHA-256 digest/{print $NF; exit}')"
    fi
    ;;
esac

if [ -z "$actual" ] || [ "${#actual}" -lt 32 ]; then
  actual="$(keytool -printcert -jarfile "$artifact" 2>/dev/null | awk '/SHA256:/{print $2; exit}')"
fi

actual="$(normalize "$actual")"
if [ -z "$actual" ] || [ "$actual" != "$expected" ]; then
  echo "::error::release certificate SHA-256 does not match RELEASE_CERT_SHA256 -- refusing to upload"
  exit 1
fi

echo "release certificate SHA-256 verified for ${artifact}"
