import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import capacitorConfig from '../capacitor.config';

/**
 * Partner native-config pins (native hardening, 2026-12-03).
 *
 * A10 (Medium): file_paths.xml granted the WHOLE external-storage root through
 * the FileProvider (`<external-path path=".">`), so any URI the app handed out
 * could resolve to all of external storage. No shipped code takes a FileProvider
 * URI, so the entry is gone; only the app cache stays shared.
 *
 * App Links (High): iOS App.entitlements claimed three `applinks:` hosts while
 * AndroidManifest.xml had only MAIN/LAUNCHER, so Android claimed nothing. Both
 * association documents were already published for this bundle
 * (public/.well-known/assetlinks.json, scripts/generate-aasa.mjs wired into
 * prebuild), which makes Android the stale side. The manifest now claims exactly
 * the iOS host set, and this file keeps the three sources from drifting.
 *
 * Lives in the plain node test project on purpose: it reads the filesystem,
 * which the app's browser tsconfig does not cover.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath: string): string => readFileSync(path.join(ROOT, relativePath), 'utf8');

const FILE_PATHS = 'android/app/src/main/res/xml/file_paths.xml';
const MANIFEST = 'android/app/src/main/AndroidManifest.xml';
const ENTITLEMENTS = 'ios/App/App/App.entitlements';
const ASSETLINKS = 'public/.well-known/assetlinks.json';
const AASA_GENERATOR = 'scripts/generate-aasa.mjs';

/**
 * The release contract: every host the partner app opens itself for, on both
 * platforms. Exactly the iOS entitlement set; add a host to all three sources
 * (and publish an association document for it) or none.
 */
const EXPECTED_APP_LINK_HOSTS = [
  'burgonomics.com',
  'partner.burgonomics.com',
  'burgonomics.netlify.app',
];

const attribute = (tag: string, name: string): string | null => {
  const match = new RegExp(`${name.replace(/\./g, '\\.')}="([^"]*)"`).exec(tag);
  return match ? match[1] : null;
};

const intentFilters = (manifest: string): string[] =>
  manifest.match(/<intent-filter\b[\s\S]*?<\/intent-filter>/g) ?? [];

/** Hosts declared by the `applinks:` entries of the iOS associated-domains array. */
const iosAppLinkHosts = (): string[] => [
  ...read(ENTITLEMENTS).matchAll(/<string>applinks:([^<]+)<\/string>/g),
].map((match) => match[1]);

/** Hosts declared by `android:autoVerify="true"` intent filters with an https scheme. */
const androidAppLinkHosts = (): string[] => {
  const autoVerified = intentFilters(read(MANIFEST)).filter(
    (filter) => attribute(filter, 'android:autoVerify') === 'true',
  );
  return autoVerified.flatMap((filter) =>
    [...filter.matchAll(/<data\b[^>]*>/g)]
      .map((match) => match[0])
      .filter((tag) => attribute(tag, 'android:scheme') === 'https')
      .map((tag) => attribute(tag, 'android:host'))
      .filter((host): host is string => host !== null),
  );
};

describe('partner FileProvider scope', () => {
  it('does not expose the external-storage root', () => {
    const xml = read(FILE_PATHS);
    expect(xml).not.toMatch(/<external-path\b/);
    expect(xml).not.toMatch(/<external-files-path\b/);
    expect(xml).not.toMatch(/<root-path\b/);
  });

  it('keeps exactly one shareable root: the app cache', () => {
    const xml = read(FILE_PATHS);
    const declaredRoots = xml.match(/<[a-z-]+-path\b/g) ?? [];
    expect(declaredRoots).toEqual(['<cache-path']);
    expect(xml).toContain('<cache-path name="my_cache_images" path="." />');
  });

  it('grants a FileProvider URI to nothing in app or native code', () => {
    // If a feature ever shares a file it will appear here first, which is the
    // moment to re-check the scope above rather than widen it silently.
    const roots = ['src', 'android/app/src/main/java'];
    const sources = roots.flatMap((root) =>
      readdirSync(path.join(ROOT, root), { recursive: true })
        .map((entry) => path.join(ROOT, root, String(entry)))
        .filter((file) => /\.(ts|tsx|java|kt)$/.test(file)),
    );
    expect(sources.length).toBeGreaterThan(0);

    const sharing = /getExternalFilesDir|FileProvider\.getUriForFile|Directory\.External/;
    const offenders = sources.filter((file) => sharing.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('partner App Links claim the same hosts on both platforms', () => {
  it('pins the release host set to the three Burgonomics domains', () => {
    expect(EXPECTED_APP_LINK_HOSTS).toHaveLength(3);
    expect(new Set(EXPECTED_APP_LINK_HOSTS).size).toBe(EXPECTED_APP_LINK_HOSTS.length);
  });

  it('matches the iOS associated-domains entitlement exactly', () => {
    expect(iosAppLinkHosts().sort()).toEqual([...EXPECTED_APP_LINK_HOSTS].sort());
  });

  it('matches the Android autoVerify intent filter exactly', () => {
    // Path-segmented: each host appears once per AASA path (/orders/, /tickets/).
    expect([...new Set(androidAppLinkHosts())].sort()).toEqual([...EXPECTED_APP_LINK_HOSTS].sort());
  });

  it('segments Android App Links by the partner AASA paths only', () => {
    const manifest = read(MANIFEST);
    const prefixes = [...manifest.matchAll(/android:pathPrefix="([^"]+)"/g)].map((m) => m[1]);
    expect([...new Set(prefixes)].sort()).toEqual(['/orders/', '/tickets/']);
    expect(manifest).not.toContain('android:pathPrefix="/menu/"');
    expect(manifest).not.toContain('android:pathPrefix="/profile/"');
  });

  it('excludes all data from cloud backup and device transfer', () => {
    expect(read(MANIFEST)).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    const rules = read('android/app/src/main/res/xml/data_extraction_rules.xml');
    expect(rules).toContain('<cloud-backup>');
    expect(rules).toContain('<device-transfer>');
  });

  it('declares one browsable VIEW filter, autoVerified, https only', () => {
    const autoVerified = intentFilters(read(MANIFEST)).filter(
      (filter) => attribute(filter, 'android:autoVerify') === 'true',
    );
    expect(autoVerified).toHaveLength(1);

    const [filter] = autoVerified;
    expect(filter).toContain('android.intent.action.VIEW');
    expect(filter).toContain('android.intent.category.BROWSABLE');
    expect(filter).toContain('android.intent.category.DEFAULT');
    // No http scheme and no wildcard host: a link claim beyond https on these
    // domains would let a plaintext page open the console.
    expect(filter).not.toContain('android:scheme="http"');
    expect(filter).not.toContain('android:host="*"');
    // One <data> per host per AASA path prefix (3 hosts x 2 paths).
    expect(filter.match(/android:scheme="https"/g) ?? []).toHaveLength(
      EXPECTED_APP_LINK_HOSTS.length * 2,
    );
  });
});

describe('partner association documents agree with the claim', () => {
  it('publishes assetlinks for the shipped Android package', () => {
    const statements = JSON.parse(read(ASSETLINKS)) as Array<{
      relation: string[];
      target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
    }>;
    // Shared hosts need BOTH app entries, so the partner statement is one of
    // two; find it by package id rather than assuming position.
    const statement = statements.find(
      (entry) => entry.target.package_name === capacitorConfig.appId,
    );
    expect(statement).toBeTruthy();

    expect(statement!.relation).toEqual(['delegate_permission/common.handle_all_urls']);
    expect(statement!.target.namespace).toBe('android_app');
    // A fingerprint is either a real SHA-256 (32 hex pairs) or nothing at all:
    // a placeholder grants verification to no build.
    expect(statement!.target.sha256_cert_fingerprints).toHaveLength(1);
    expect(statement!.target.sha256_cert_fingerprints[0]).toMatch(
      /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/,
    );
  });

  it('keys the Apple association to the same bundle and paths', () => {
    const generator = read(AASA_GENERATOR);
    // Both app ids are emitted (shared hosts); the partner one must be present
    // with its own paths.
    expect(generator).toContain('${teamId}.' + capacitorConfig.appId);
    expect(generator).toContain('["/orders/*", "/tickets/*"]');
  });

  it('records the publish gate where a release engineer will look', () => {
    const notes = read('NATIVE-RELEASE.md');
    expect(notes).toContain('.well-known/assetlinks.json');
    expect(notes).toMatch(/merge both app entries when sharing a host/i);
  });
});

/**
 * R4-F5: the published certificate fingerprint had no guard at all.
 *
 * `public/.well-known/assetlinks.json` is what Android verifies App Links
 * against, and `RELEASE_CERT_SHA256` (scripts/verify-release-cert.sh plus
 * android/app/build.gradle:95-171) is what the signed lane checks the keystore
 * against. Nothing tied the two together, so a re-key could update one and not
 * the other; the only symptom is a verified link that silently opens the
 * browser. A test cannot read the secret, so the COMMITTED value is pinned here
 * and the release contract is: assetlinks must describe the certificate that
 * actually ships (the Play app-signing certificate when Play re-signs the AAB;
 * otherwise the upload certificate, which is what RELEASE_CERT_SHA256 holds).
 * Rotate them together.
 */
const EXPECTED_PARTNER_SHIPPING_CERT_SHA256 =
  '25:C9:63:BC:E4:6F:15:A4:0B:2D:D6:34:88:6F:83:25:BA:D4:34:32:8F:8C:CC:A7:83:68:73:62:8E:C3:CF:D7';

describe('partner certificate pin does not drift', () => {
  it('publishes exactly the pinned shipping certificate fingerprint', () => {
    const statements = JSON.parse(read(ASSETLINKS)) as Array<{
      target: { package_name: string; sha256_cert_fingerprints: string[] };
    }>;
    const statement = statements.find(
      (entry) => entry.target.package_name === capacitorConfig.appId,
    );
    expect(statement).toBeTruthy();
    expect(statement!.target.sha256_cert_fingerprints).toEqual([
      EXPECTED_PARTNER_SHIPPING_CERT_SHA256,
    ]);
  });

  it('keeps the documented release-pin contract next to the fingerprint', () => {
    // The docs must say which secret has to agree with this value; otherwise the
    // pin above is just a copied string.
    const notes = read('NATIVE-RELEASE.md');
    expect(notes).toContain('RELEASE_CERT_SHA256');
    expect(notes).toContain('partner-native-config.pins.test.ts');
  });
});

/**
 * W15-R4-04: the AndroidManifest comment claimed the default notification
 * channel was pinned by this file, but nothing referenced it. FCM payloads that
 * carry no channelId land on the manifest default; if that names a channel the
 * app never creates, Android 8+ shows them at importance NONE (silent tray
 * entry). Pin the meta-data value to a channel `attachListeners` creates, and
 * the comment's importance claims to the createChannel calls.
 */
const PUSH_NOTIFICATIONS = 'src/shared/platform/pushNotifications.ts';

/** Channels created by pushNotifications.ts: createChannel({ id, ..., importance }). */
const androidChannels = (source: string): Array<{ id: string; importance: number }> =>
  [...source.matchAll(/createChannel\(\{([\s\S]*?)\}\);/g)].map((match) => ({
    id: /id:\s*'([^']+)'/.exec(match[1])?.[1] ?? '',
    importance: Number(/importance:\s*(\d+)/.exec(match[1])?.[1]),
  }));

describe('partner Android notification channels', () => {
  it('pins the manifest default channel to a channel the app creates', () => {
    const manifest = read(MANIFEST);
    const meta =
      /<meta-data[^>]*android:name="com\.google\.firebase\.messaging\.default_notification_channel_id"[^>]*android:value="([^"]+)"[^>]*\/>/.exec(
        manifest,
      );
    expect(meta, 'default_notification_channel_id meta-data missing').toBeTruthy();
    const channelIds = androidChannels(read(PUSH_NOTIFICATIONS)).map((channel) => channel.id);
    expect(channelIds).toContain(meta![1]);
    expect(meta![1]).toBe('burgonomics_updates_channel');
  });

  it('keeps the two documented channels and their importance levels', () => {
    const channels = androidChannels(read(PUSH_NOTIFICATIONS));
    expect(Object.fromEntries(channels.map((channel) => [channel.id, channel.importance]))).toEqual({
      burgonomics_orders_channel: 5,
      burgonomics_updates_channel: 4,
    });
  });
});
