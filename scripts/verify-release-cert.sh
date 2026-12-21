#!/bin/bash
# Verify a signed release artifact carries the pinned upload-certificate
# SHA-256 (RELEASE_CERT_SHA256). Fail closed: a missing/malformed pin, an
# unreadable artifact, an unverifiable signature or a digest mismatch all exit 1
# BEFORE upload.
#
# APKs are verified with apksigner only. apksigner validates the APK signature
# scheme itself; `keytool -printcert -jarfile` does not, so it is NOT an APK
# fallback. The AAB is a JAR-signed bundle and is verified with keytool.
# The expected value is only ever compared, never printed.
set -euo pipefail

artifact="${1:-}"
case "$artifact" in
  -*) echo "::error::release artifact path must not start with '-' -- refusing to pass an option-style path to the verifier"; exit 1 ;;
esac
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

# Android SDK build-tools layout: build-tools/<version>/apksigner. Pick the
# NEWEST installed version: plain glob order is lexicographic, so "9.0.0" sorts
# after "35.0.0" and an old verifier could be chosen. `sort -V` orders by
# version, and the last line is the newest.
find_apksigner() {
  local roots=()
  local directory
  if [ -n "${ANDROID_SDK_ROOT:-}" ]; then roots+=("${ANDROID_SDK_ROOT}/build-tools"); fi
  if [ -n "${ANDROID_HOME:-}" ]; then roots+=("${ANDROID_HOME}/build-tools"); fi
  for directory in "${roots[@]}"; do
    [ -d "$directory" ] || continue
    find "$directory" -mindepth 2 -maxdepth 2 -name apksigner 2>/dev/null || true
  done | sort -V | tail -n 1
}

actual=""
case "$artifact" in
  *.apk)
    apksigner_bin="$(find_apksigner)"
    if [ -z "$apksigner_bin" ] || [ ! -x "$apksigner_bin" ]; then
      echo "::error::apksigner not found under ANDROID_SDK_ROOT/ANDROID_HOME build-tools -- refusing to upload an APK whose signature was not verified (keytool does not verify APK signature schemes)"
      exit 1
    fi
    # `verify --print-certs` both validates the signature and prints the signer
    # digest ("Signer #1 certificate SHA-256 digest: aa:bb:...").
    certs="$("$apksigner_bin" verify --print-certs "$artifact")" || {
      echo "::error::apksigner could not verify the APK signature -- refusing to upload"
      exit 1
    }
    actual="$(printf '%s\n' "$certs" | awk '/SHA-256 digest/{print $NF; exit}')"
    ;;
  *.aab)
    actual="$(keytool -printcert -jarfile "$artifact" 2>/dev/null | awk '/SHA256:/{print $2; exit}')" || true
    ;;
  *)
    echo "::error::unsupported release artifact type: ${artifact} -- refusing to verify an artifact this script does not understand"
    exit 1
    ;;
esac

actual="$(normalize "$actual")"
if [ -z "$actual" ] || [ "$actual" != "$expected" ]; then
  echo "::error::release certificate SHA-256 does not match RELEASE_CERT_SHA256 -- refusing to upload"
  exit 1
fi

echo "release certificate SHA-256 verified for ${artifact}"
