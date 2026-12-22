import { db } from "@/core/config/firebase";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  setDoc,
  writeBatch,
  query,
  type DocumentReference,
} from "firebase/firestore";
import type { RichStore } from "../pages/storesData";
import { fail, ok, type ApiResult } from "@/core/network/http";
import { logger } from "@/core/logging/logger";
import { resolveStoreBranchId } from "@/utils/branchScope";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";

const STORES_COLLECTION = "admin_stores";
// F17: the brand-only half of a store record. `admin_stores` is served
// anonymously (`read: true`) so it may carry discovery fields only; everything
// that identifies or describes real people (roster, compliance documents,
// manager contacts, Petpooja webhook/queue metadata, financials, settings)
// lives here, where the rules grant brand roles alone.
const PRIVATE_STORES_COLLECTION = "admin_stores_private";

// Firestore caps one WriteBatch at 500 writes. A store is two writes (public +
// private), so 250 is the highest store count a single batch can carry. The
// preflight runs BEFORE the batch object exists: an oversize directory must
// fail with zero backend effects rather than half-commit. A directory larger
// than 250 stores needs an explicit pagination/chunking design (partial
// outcomes reported honestly), never a silent truncation.
const WRITES_PER_STORE = 2;
const MAX_BATCH_WRITES = 500;

/**
 * Which half of the directory a console session may read.
 *
 * The `admin_stores_private` rules grant brand roles (`brand_owner`/`developer`,
 * exactly what `isBrandOwner()` resolves to) and nothing else, so the mode is
 * derived from the SAME role names — never from a client hint, and never from
 * the broader `isDeveloper` presentation flag. A non-brand console user
 * (`regional_manager` holds `admin.stores.view`) reads the public projection
 * only: no private query is attempted, so no denial can blank their directory.
 */
export type StoreDirectoryReadMode = "brand" | "public-only";

export function storeDirectoryReadMode(
  roleName: string,
): StoreDirectoryReadMode {
  if (typeof roleName !== "string") return "public-only";
  const role = roleName.trim();
  if (role === "brand_owner" || role === "developer") return "brand";
  return "public-only";
}

/**
 * EXACT anonymous-read whitelist for `admin_stores`.
 *
 * Derived from the two real guest readers, not from the RichStore type:
 *  - customer/src/features/stores/services/storesService.ts `mapStoreDoc`:
 *    name, address, city, area, lat/lng (or latitude/longitude), phone,
 *    imageUrl, hours{open,close}, isOpen, status, isBusy, isRecentlyOpened,
 *    supports{delivery,takeaway,dineIn}, etaMinutes/minPrepMinutes,
 *    pickupEtaMinutes, pricing{deliveryFeeFlat}, deliveryFee, petpoojaRestId,
 *    partnerBranchId, deliveryRadiusKm.
 *  - partner/src/admin/dashboard/services/dashboardService.ts `getStores`:
 *    name, address, city, state, pincode, country, phone, latitude, longitude,
 *    status, turnOnAt, minPrepMinutes, distanceKm.
 *
 * `title`/`branchId`/`isActive`/`createdAt`/`updatedAt` are the legacy metadata
 * keys the rules already accepted and that seeded directories carry; they hold
 * no personal data. Everything else — the kitchen roster, compliance documents,
 * manager email/name/phone, webhook URL and sync state, queue counters,
 * financial analytics, store settings, media, richHours — is private.
 */
export const PUBLIC_STORE_KEYS = [
  "title",
  "branchId",
  "name",
  "address",
  "city",
  "area",
  "state",
  "pincode",
  "country",
  "lat",
  "lng",
  "latitude",
  "longitude",
  "phone",
  "imageUrl",
  "hours",
  "isOpen",
  "isBusy",
  "isRecentlyOpened",
  "isActive",
  // Server-owned staff-close marker/source: echoed unchanged on a full
  // replacement so rules can prove the save did not drop a staff close.
  "storeStatusOverride",
  "storeStatusSource",
  "status",
  "supports",
  "etaMinutes",
  "pickupEtaMinutes",
  "minPrepMinutes",
  "deliveryFee",
  "pricing",
  "deliveryRadiusKm",
  "turnOnAt",
  "distanceKm",
  "createdAt",
  "updatedAt",
] as const;

export const PRIVATE_STORE_KEYS = [
  "email",
  "managerName",
  "managerPhone",
  "webhookUrl",
  "webhookStatus",
  "circuitBreaker",
  "lastSyncTime",
  "menuVersion",
  "webhookFailures",
  "retryCount",
  "queueOrdersWaiting",
  "queueOrdersActive",
  "queueFailedJobs",
  "queueDeadLetters",
  "queueWorkerStatus",
  "todayRevenue",
  "todayOrders",
  "avgOrderValue",
  "popularItem",
  "peakHour",
  "customerCount",
  "repeatCustomerPercentage",
  "weeklyRevenueTrend",
  "monthlyRevenueTrend",
  "autoAcceptOrders",
  "kitchenDisplayEnabled",
  "onlinePaymentEnabled",
  "cashOnDeliveryEnabled",
  "staff",
  "documents",
  "deliveryMinOrder",
  "deliveryMaxDistance",
  "deliveryPolygonCoords",
  "media",
  "richHours",
  // Unconsumed legacy public metadata (e.g. `features`, `location`) moved out
  // of the anonymous document without being republished there.
  "legacyMetadata",
] as const;

const PUBLIC_KEY_SET: ReadonlySet<string> = new Set(PUBLIC_STORE_KEYS);
const PRIVATE_KEY_SET: ReadonlySet<string> = new Set(PRIVATE_STORE_KEYS);

/**
 * Private keys a page-load snapshot must never overwrite: live queue counters,
 * revenue/analytics tallies and webhook runtime state are written by the
 * server/workers after the page loaded, so a directory save that carried the
 * snapshot's values would silently roll them back. Bulk private writes are
 * patch-only for these keys (omitted entirely; the `{ merge: true }` companion
 * write and the single atomic batch commit leave the live values untouched),
 * and the transactional single-store merge likewise keeps the freshly read
 * values no matter what the caller's patch contains. Every other private key
 * (roster, manager contacts, documents, settings, delivery, media, hours) is
 * operator-owned and may be patched by a directory save.
 */
export const SERVER_OWNED_PRIVATE_KEYS = [
  "webhookUrl",
  "webhookStatus",
  "circuitBreaker",
  "lastSyncTime",
  "menuVersion",
  "webhookFailures",
  "retryCount",
  "queueOrdersWaiting",
  "queueOrdersActive",
  "queueFailedJobs",
  "queueDeadLetters",
  "queueWorkerStatus",
  "todayRevenue",
  "todayOrders",
  "avgOrderValue",
  "popularItem",
  "peakHour",
  "customerCount",
  "repeatCustomerPercentage",
  "weeklyRevenueTrend",
  "monthlyRevenueTrend",
] as const;

const SERVER_OWNED_PRIVATE_KEY_SET: ReadonlySet<string> = new Set(
  SERVER_OWNED_PRIVATE_KEYS,
);

/** A default week so a store without `richHours` still renders seven rows. */
function defaultWeek(): RichStore["richHours"] {
  const hours = { open: "10:00", close: "23:00" };
  return {
    monday: { ...hours },
    tuesday: { ...hours },
    wednesday: { ...hours },
    thursday: { ...hours },
    friday: { ...hours },
    saturday: { ...hours },
    sunday: { ...hours },
  };
}

function finiteCoord(...candidates: unknown[]): number | null {
  for (const candidate of candidates) {
    // Only a real number or a non-blank numeric string is a pin. null/absent
    // (an unpinned outlet), blank strings and NaN must stay null: collapsing
    // them to 0 (Number(null) / Number("") are both 0) would publish a fake
    // (0, 0) pin in the anonymous doc on the next save.
    const numeric =
      typeof candidate === "number"
        ? candidate
        : typeof candidate === "string" && candidate.trim() !== ""
          ? Number(candidate)
          : Number.NaN;
    if (Number.isFinite(numeric)) return numeric;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Projection primitives. Every projection REBUILDS its object from validated
// scalars: no nested spread of arbitrary input, no `undefined` value, and no
// key the rules whitelist does not name.
// ---------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A string that may be stored as-is; anything else is rejected. */
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** A finite number, or `null` when the source had none. */
const numOrNull = (
  value: unknown,
  fallback: number | null = null,
): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** A finite number, omitted when the source had none. */
const numOrAbsent = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const bool = (value: unknown, fallback = false): boolean =>
  typeof value === "boolean" ? value : fallback;

const numericArray = (value: unknown): number[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  return value.filter(
    (entry): entry is number =>
      typeof entry === "number" && Number.isFinite(entry),
  );
};

/**
 * A coordinate is either a finite number or an explicit null ("not pinned yet");
 * anything else (string, NaN, map) is rejected so it never reaches Firestore.
 * Two spellings are accepted so a legacy `latitude`-only document still maps.
 */
const coordValue = (
  primary: unknown,
  alias: unknown,
): number | null | undefined => {
  for (const candidate of [primary, alias]) {
    if (typeof candidate === "number" && Number.isFinite(candidate))
      return candidate;
    if (candidate === null) return null;
  }
  return undefined;
};

function rebuildHours(
  value: unknown,
): { open: string; close: string } | undefined {
  if (!isObject(value)) return undefined;
  const open = text(value.open);
  const close = text(value.close);
  if (open === undefined || close === undefined) return undefined;
  return { open, close };
}

function rebuildSupports(
  value: unknown,
): { delivery: boolean; takeaway: boolean; dineIn: boolean } | undefined {
  if (!isObject(value)) return undefined;
  return {
    delivery: bool(value.delivery),
    takeaway: bool(value.takeaway),
    dineIn: bool(value.dineIn),
  };
}

/** Only the pricing keys the customer `Store` model declares, all numeric. */
function rebuildPricing(value: unknown): Record<string, number> | undefined {
  if (!isObject(value)) return undefined;
  const out: Record<string, number> = {};
  for (const key of [
    "gstRate",
    "packingChargePerItem",
    "deliveryFeeFlat",
    "freeDeliveryThreshold",
    "minOrderAmount",
  ]) {
    const entry = numOrAbsent(value[key]);
    if (entry !== undefined) out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function rebuildWeek(value: unknown): RichStore["richHours"] {
  const week = defaultWeek();
  if (!isObject(value)) return week;
  for (const day of Object.keys(week) as Array<keyof RichStore["richHours"]>) {
    const entry = rebuildHours(value[day]);
    if (!entry) continue;
    const source = value[day] as Record<string, any>;
    week[day] = {
      ...entry,
      ...(text(source.secondShiftOpen) !== undefined
        ? { secondShiftOpen: text(source.secondShiftOpen) as string }
        : {}),
      ...(text(source.secondShiftClose) !== undefined
        ? { secondShiftClose: text(source.secondShiftClose) as string }
        : {}),
      ...(typeof source.closed === "boolean" ? { closed: source.closed } : {}),
    };
  }
  return week;
}

function rebuildMedia(value: unknown): RichStore["media"] | undefined {
  if (!isObject(value)) return undefined;
  const gallery = Array.isArray(value.gallery)
    ? value.gallery.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  return {
    heroBanner: text(value.heroBanner) ?? null,
    logo: text(value.logo) ?? null,
    gallery,
  };
}

function rebuildStaff(value: unknown): RichStore["staff"] {
  if (!Array.isArray(value)) return [];
  const out: RichStore["staff"] = [];
  for (const entry of value) {
    if (!isObject(entry)) continue;
    const id = text(entry.id);
    const name = text(entry.name);
    const role = text(entry.role);
    if (id === undefined || name === undefined || role === undefined) continue;
    out.push({
      id,
      name,
      role: role as RichStore["staff"][number]["role"],
      phone: text(entry.phone) ?? "",
      email: text(entry.email) ?? "",
      isOnline: bool(entry.isOnline),
    });
  }
  return out;
}

function rebuildDocuments(value: unknown): RichStore["documents"] {
  if (!Array.isArray(value)) return [];
  const out: RichStore["documents"] = [];
  for (const entry of value) {
    if (!isObject(entry)) continue;
    const id = text(entry.id);
    const name = text(entry.name);
    const type = text(entry.type);
    if (id === undefined || name === undefined || type === undefined) continue;
    out.push({
      id,
      name,
      type: type as RichStore["documents"][number]["type"],
      expiryDate: text(entry.expiryDate) ?? "",
      status: (text(entry.status) ??
        "active") as RichStore["documents"][number]["status"],
    });
  }
  return out;
}

function rebuildPolygon(
  value: unknown,
): { lat: number; lng: number }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: { lat: number; lng: number }[] = [];
  for (const entry of value) {
    if (!isObject(entry)) continue;
    const lat = numOrAbsent(entry.lat);
    const lng = numOrAbsent(entry.lng);
    if (lat === undefined || lng === undefined) continue;
    out.push({ lat, lng });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Unconsumed public metadata that the split must not silently destroy.
 *
 * `features` (e.g. `porterEnabled`) and `location` are written into legacy
 * `admin_stores` documents by older importers but read by nothing in either
 * app. They are moved into the brand-only document verbatim-nested but
 * REBUILT here from known keys/scalars — never an arbitrary object spread, so
 * this cannot become a generic escape hatch for unknown private payloads.
 */
function rebuildLegacyMetadata(
  source: Record<string, any>,
): Record<string, any> | undefined {
  const out: Record<string, any> = {};

  if (isObject(source.features)) {
    const features: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(source.features)) {
      if (typeof value === "boolean") features[key] = value;
    }
    if (Object.keys(features).length > 0) out.features = features;
  }

  if (isObject(source.location)) {
    const latitude = numOrAbsent(source.location.latitude);
    const longitude = numOrAbsent(source.location.longitude);
    if (latitude !== undefined && longitude !== undefined) {
      out.location = { latitude, longitude };
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Rebuilds the ANONYMOUSLY READABLE half of a store record.
 *
 * Callers may pass a RichStore, a legacy document, or a merge of both; the
 * projection never trusts the shape. Unknown keys are dropped, nested maps are
 * rebuilt from validated scalars (so `name: { staff: [...] }` cannot smuggle
 * PII through a discovery key), and `undefined` never reaches Firestore.
 */
export function toPublicStoreDoc(
  input: RichStore | Record<string, any>,
): Record<string, any> {
  const source = (isObject(input) ? input : {}) as Record<string, any>;
  const out: Record<string, any> = {};

  for (const key of [
    "title",
    "branchId",
    "name",
    "address",
    "city",
    "area",
    "state",
    "pincode",
    "country",
    "phone",
    "status",
    "imageUrl",
    "turnOnAt",
    "createdAt",
    "updatedAt",
  ] as const) {
    const value = text(source[key]);
    if (value !== undefined) out[key] = value;
  }

  // Coordinates: latitude/longitude are the partner dashboard's spelling of
  // lat/lng. Both spellings are mirrored from ONE validated number, and an
  // explicit null ("not pinned yet") stays an explicit null - the guest reader
  // treats it as unknown and the rules allow a null pin.
  const lat = coordValue(source.lat, source.latitude);
  if (lat !== undefined) {
    out.lat = lat;
    out.latitude = lat;
  }
  const lng = coordValue(source.lng, source.longitude);
  if (lng !== undefined) {
    out.lng = lng;
    out.longitude = lng;
  }

  const hours = rebuildHours(source.hours);
  if (hours) out.hours = hours;
  const supports = rebuildSupports(source.supports);
  if (supports) out.supports = supports;
  const pricing = rebuildPricing(source.pricing);
  if (pricing) out.pricing = pricing;

  for (const key of [
    "isOpen",
    "isBusy",
    "isRecentlyOpened",
    "isActive",
  ] as const) {
    if (typeof source[key] === "boolean") out[key] = source[key];
  }
  // Server-owned close marker: echo it unchanged so Firestore rules can pin
  // it across a directory save. The server resolver strips any client-supplied
  // storeStatus* key and re-stamps closure on the closed-outlet path.
  if (typeof source.storeStatusOverride === "boolean") {
    out.storeStatusOverride = source.storeStatusOverride;
  }
  if (typeof source.storeStatusSource === "string") {
    out.storeStatusSource = source.storeStatusSource;
  }
  for (const key of [
    "etaMinutes",
    "pickupEtaMinutes",
    "minPrepMinutes",
    "deliveryFee",
    "deliveryRadiusKm",
    "distanceKm",
  ] as const) {
    const value = numOrNull(source[key]);
    if (value !== null) out[key] = value;
  }

  return out;
}

/**
 * Rebuilds the BRAND-ONLY half of a store record (roster, compliance documents,
 * manager contacts, webhook/queue metadata, financials, settings, media, hours).
 * Public identity/discovery keys are deliberately NOT included, so a private
 * read can never override what the directory advertises.
 */
export function toPrivateStoreDoc(
  input: RichStore | Record<string, any>,
): Record<string, any> {
  const source = (isObject(input) ? input : {}) as Record<string, any>;
  const out: Record<string, any> = {};

  for (const key of [
    "email",
    "managerName",
    "managerPhone",
    "webhookUrl",
    "lastSyncTime",
    "menuVersion",
  ] as const) {
    if (key in source) {
      const value = text(source[key]);
      // null is meaningful here ("no contact email on file" / "not connected").
      if (value !== undefined) out[key] = value;
      else if (source[key] === null) out[key] = null;
    }
  }
  for (const key of [
    "webhookStatus",
    "circuitBreaker",
    "queueWorkerStatus",
    "popularItem",
    "peakHour",
  ] as const) {
    const value = text(source[key]);
    if (value !== undefined) out[key] = value;
  }
  for (const key of [
    "webhookFailures",
    "retryCount",
    "queueOrdersWaiting",
    "queueOrdersActive",
    "queueFailedJobs",
    "queueDeadLetters",
    "todayRevenue",
    "todayOrders",
    "avgOrderValue",
    "customerCount",
    "repeatCustomerPercentage",
    "deliveryMinOrder",
    "deliveryMaxDistance",
  ] as const) {
    const value = numOrAbsent(source[key]);
    if (value !== undefined) out[key] = value;
  }
  for (const key of [
    "autoAcceptOrders",
    "kitchenDisplayEnabled",
    "onlinePaymentEnabled",
    "cashOnDeliveryEnabled",
  ] as const) {
    if (typeof source[key] === "boolean") out[key] = source[key];
  }
  for (const key of ["weeklyRevenueTrend", "monthlyRevenueTrend"] as const) {
    const value = numericArray(source[key]);
    if (value !== undefined) out[key] = value;
  }

  if (Array.isArray(source.staff)) out.staff = rebuildStaff(source.staff);
  if (Array.isArray(source.documents))
    out.documents = rebuildDocuments(source.documents);
  if (source.richHours !== undefined)
    out.richHours = rebuildWeek(source.richHours);
  const media = rebuildMedia(source.media);
  if (media) out.media = media;
  const legacyMetadata = rebuildLegacyMetadata(source);
  if (legacyMetadata) out.legacyMetadata = legacyMetadata;
  const polygon = rebuildPolygon(source.deliveryPolygonCoords);
  if (polygon) out.deliveryPolygonCoords = polygon;

  return out;
}

/**
 * Legacy private fields still living ONLY in the public document, projected
 * through `toPrivateStoreDoc` and filtered to keys the private document does
 * NOT already carry. A present-but-empty private value (e.g. `staff: []`)
 * wins and is never resurrected from legacy data — the `in` check, not
 * truthiness, decides. Used by every write path that replaces the public
 * document (which would otherwise destroy these fields): the closed-outlet
 * resolver carry, the open transaction, and bulk open staging.
 */
function missingLegacyPrivateDoc(
  publicRaw: Record<string, any>,
  privateRaw: Record<string, any> | null,
): Record<string, any> {
  const legacySource: Record<string, any> = {};
  for (const key of PRIVATE_STORE_KEYS) {
    if (key in publicRaw) legacySource[key] = publicRaw[key];
  }
  // `features`/`location` project to `legacyMetadata` in the private half.
  if ("features" in publicRaw) legacySource.features = publicRaw.features;
  if ("location" in publicRaw) legacySource.location = publicRaw.location;
  const legacyPrivateDoc = toPrivateStoreDoc(legacySource);
  const missing: Record<string, any> = {};
  for (const [key, value] of Object.entries(legacyPrivateDoc)) {
    if (!privateRaw || !(key in privateRaw)) missing[key] = value;
  }
  return missing;
}

/**
 * Normalizes ONE raw `admin_stores` document into a render-safe RichStore.
 *
 * `listStores` used to cast `doc.data() as RichStore` straight through, so a
 * document that was NOT produced by buildNewStore - the seeded directory shape
 * (no richHours/staff/documents/trends) or any console/import edit - reached
 * `Object.entries(activeStore.richHours)` and `activeStore.staff.length` during
 * render and white-screened the whole Admin -> Stores route.
 *
 * Follows the same boundary discipline as the order and ticket contracts:
 * collections become arrays, richHours becomes a full week, coordinates become
 * finite numbers or null ("not pinned yet"), and identity fields keep
 * whatever the writer stored.
 */
export function normalizeAdminStoreDoc(
  id: string,
  raw: Record<string, any> | undefined,
): RichStore {
  const data = (raw ?? {}) as Record<string, any>;
  const week =
    data.richHours && typeof data.richHours === "object"
      ? data.richHours
      : null;
  const richHours = defaultWeek();
  if (week) {
    for (const day of Object.keys(richHours) as Array<
      keyof RichStore["richHours"]
    >) {
      const entry = (week as Record<string, any>)[day];
      if (entry && typeof entry === "object") {
        richHours[day] = { ...richHours[day], ...entry };
      }
    }
  }

  return {
    ...(data as RichStore),
    id: typeof data.id === "string" && data.id ? data.id : id,
    name: typeof data.name === "string" ? data.name : "",
    address: typeof data.address === "string" ? data.address : "",
    city: typeof data.city === "string" ? data.city : "",
    lat: finiteCoord(data.lat, data.latitude, data.location?.latitude),
    lng: finiteCoord(data.lng, data.longitude, data.location?.longitude),
    richHours,
    staff: Array.isArray(data.staff) ? data.staff : [],
    documents: Array.isArray(data.documents) ? data.documents : [],
    weeklyRevenueTrend: Array.isArray(data.weeklyRevenueTrend)
      ? data.weeklyRevenueTrend
      : [],
    monthlyRevenueTrend: Array.isArray(data.monthlyRevenueTrend)
      ? data.monthlyRevenueTrend
      : [],
  };
}

/**
 * Joins one public discovery document with its brand-only companion.
 *
 * The private document is authoritative for the private keys it CARRIES —
 * including an EMPTY roster, which must not be resurrected from a legacy
 * public document. Keys it does not carry fall back per-key to legacy fields
 * in the public document: a partial private document (e.g. an ids-only shell)
 * must not shadow the legacy roster, and authorized admins keep seeing it
 * until the next save moves it into the private document.
 */
export function joinAdminStoreDocs(
  id: string,
  publicRaw: Record<string, any> | undefined,
  privateRaw: Record<string, any> | null | undefined,
): RichStore {
  const publicData = isObject(publicRaw) ? publicRaw : {};
  const merged: Record<string, any> = {};
  for (const key of Object.keys(publicData)) {
    if (PUBLIC_KEY_SET.has(key)) merged[key] = publicData[key];
  }
  // Server-projected link fields from GET /admin/stores (owned by the server;
  // never written back to admin_stores by toPublicStoreDoc).
  if (
    typeof publicData.petpoojaRestId === "string" ||
    publicData.petpoojaRestId === null
  ) {
    merged.petpoojaRestId = publicData.petpoojaRestId;
  }
  if (
    typeof publicData.partnerBranchId === "string" ||
    publicData.partnerBranchId === null
  ) {
    merged.partnerBranchId = publicData.partnerBranchId;
  }
  for (const key of PRIVATE_KEY_SET) {
    if (isObject(privateRaw) && key in privateRaw) {
      merged[key] = privateRaw[key];
    } else if (key in publicData) {
      // The private document does not carry this key (or does not exist
      // yet): legacy public fields are the only source for it. A key the
      // private document carries — even as an empty roster — never falls
      // through to this branch.
      merged[key] = publicData[key];
    }
  }
  return normalizeAdminStoreDoc(id, merged);
}

const STORE_NOT_FOUND = () =>
  fail("STORE_NOT_FOUND", "That store is no longer in the directory.", false);

const PRIVATE_JOIN_FAILED = () =>
  fail(
    "PRIVATE_JOIN_FAILED",
    "Store privacy data could not be loaded, so nothing was changed.",
    true,
  );

/**
 * The PUBLIC-ONLY view of one directory document, for console roles the rules
 * do not grant the private collection (e.g. `regional_manager`).
 *
 * Built from `toPublicStoreDoc` first, so legacy private fields that still sit
 * in a pre-split cloud document (staff, documents, manager contacts, webhook,
 * queue, financials) are dropped rather than rendered. Private surfaces are
 * explicitly marked unavailable instead of carrying a fabricated zero.
 */
export function publicOnlyStoreView(
  id: string,
  publicRaw: Record<string, any> | undefined,
): RichStore {
  const publicData = isObject(publicRaw) ? publicRaw : {};
  const sanitized = toPublicStoreDoc(publicData);
  if (
    typeof publicData.petpoojaRestId === "string" ||
    publicData.petpoojaRestId === null
  ) {
    sanitized.petpoojaRestId = publicData.petpoojaRestId;
  }
  if (
    typeof publicData.partnerBranchId === "string" ||
    publicData.partnerBranchId === null
  ) {
    sanitized.partnerBranchId = publicData.partnerBranchId;
  }
  const store = normalizeAdminStoreDoc(id, sanitized);
  return {
    ...store,
    email: null,
    managerName: null,
    managerPhone: null,
    webhookUrl: null,
    webhookStatus: "unknown",
    circuitBreaker: null,
    lastSyncTime: null,
    menuVersion: null,
    staff: [],
    documents: [],
    privateDataUnavailable: true,
  };
}

/**
 * ONE atomic write for a full store record: the public discovery document (full
 * replacement, never a merge — a merge would leave legacy PII inside the
 * anonymously readable document) plus its brand-only companion (merged, so
 * unknown server-owned private fields survive).
 */
function stageStoreWrite(
  target: {
    set: (
      ref: DocumentReference,
      data: Record<string, any>,
      options?: { merge?: boolean },
    ) => void;
  },
  store: RichStore | Record<string, any>,
  id: string,
  options?: {
    omitServerOwnedPrivate?: boolean;
    // Server-owned keys whose value came from a FRESH legacy read (not the
    // page-load snapshot) and must survive the bulk omission below.
    preserveServerOwnedPrivateKeys?: readonly string[];
  },
): void {
  target.set(
    doc(db, STORES_COLLECTION, id) as DocumentReference,
    toPublicStoreDoc(store),
  );
  const privateDoc = toPrivateStoreDoc(store);
  if (options?.omitServerOwnedPrivate) {
    // Patch-only private write for the bulk directory save: the snapshot's
    // queue/revenue/webhook values are dropped, so the merged companion write
    // cannot overwrite live server-owned fields that changed since page load.
    const preserved = new Set(options.preserveServerOwnedPrivateKeys ?? []);
    for (const key of SERVER_OWNED_PRIVATE_KEYS) {
      if (!preserved.has(key)) delete privateDoc[key];
    }
  }
  target.set(
    doc(db, PRIVATE_STORES_COLLECTION, id) as DocumentReference,
    privateDoc,
    { merge: true },
  );
}

export interface ListStoresOptions {
  /**
   * Which half of the directory to read. Derived by the caller from the
   * session role via `storeDirectoryReadMode` — a client hint here is NOT
   * authorization; the rules remain the authority on the private collection.
   */
  mode?: StoreDirectoryReadMode;
}

/**
 * Canonical branch resolution via the server link endpoint (`GET /stores/:storeId/link`,
 * cached) with fallback to legacy `branchId` while it exists. Both sides must pick
 * the SAME branch or the client preflight and the server gate can disagree about closure.
 */
async function canonicalBranchId(
  storeId: string,
  existing: Record<string, any>,
): Promise<string | null> {
  return await resolveStoreBranchId(storeId, existing);
}

/**
 * Canonical closure-in-force predicate, mirrored from the server resolver
 * (`resolveStoreWrite`: existingMarker || branchMarker || plainBranchClose).
 *
 * Every closure routes through POST /admin/stores/resolveWrite so the server
 * can clamp `isOpen:false` without promoting a POS/inactive close to a staff
 * override. A `petpooja`-sourced marker is still a closure in force; it just is
 * not staff-owned. Legacy mirrors on the existing admin_stores doc are NOT
 * closure evidence on the server - only `storeStatusOverride` there, plus any
 * marker/legacy close on the linked branch.
 */
export function isClosureInForceCanonical(
  existing: Record<string, any> | null | undefined,
  branch: Record<string, any> | null | undefined,
): boolean {
  if (existing?.storeStatusOverride === true) return true;
  if (!branch || typeof branch !== "object") return false;
  return (
    branch.storeStatusOverride === true ||
    branch.acceptingOrdersStatus === "closed" ||
    branch.active === false
  );
}

/**
 * Values `normalizeAdminStoreDoc` synthesizes when the raw document lacked the
 * key (`staff`/`documents`/trends become `[]`, `richHours` becomes the default
 * week). A snapshot carrying one of these cannot distinguish "operator cleared
 * it" from "never loaded", so the legacy value must carry instead of letting
 * the synthesized default silently overwrite it on the next save.
 */
function isSynthesizedPrivateDefault(
  key: string,
  value: unknown,
): boolean {
  if (
    (key === "staff" ||
      key === "documents" ||
      key === "weeklyRevenueTrend" ||
      key === "monthlyRevenueTrend") &&
    Array.isArray(value) &&
    value.length === 0
  ) {
    return true;
  }
  if (key === "richHours") {
    return JSON.stringify(value) === JSON.stringify(defaultWeek());
  }
  return false;
}

/** Two branch links agree when both are absent/empty or exactly equal. */
function sameBranchLink(before: unknown, after: unknown): boolean {
  const normalized = (value: unknown): string =>
    typeof value === "string" && value.length > 0 ? value : "";
  return normalized(before) === normalized(after);
}

export const adminStoresService = {
  /**
   * Fetch all rich stores from Firestore.
   *
   * F17: the directory is two collections joined by the ACTUAL Firestore
   * document id (`data().id` is not authoritative).
   *
   * - brand mode (default): both collections are read; a denied/failed private
   *   read FAILS THE WHOLE LIST (`PRIVATE_JOIN_FAILED`), because serving a
   *   public-only row would show an empty roster the next save would persist.
   * - public-only mode: ONLY the public collection is queried, so a non-brand
   *   console role (which the rules deny the private collection) keeps its
   *   discovery directory and never sees private values or legacy PII.
   */
  async listStores(
    options: ListStoresOptions = {},
  ): Promise<ApiResult<RichStore[]>> {
    const mode = options.mode === "public-only" ? "public-only" : "brand";

    const serverStores: Array<Record<string, any> & { id: string }> = [];
    try {
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      do {
        const page = await partnerFunctionsApi.listAdminStores(
          cursor ? { cursor } : undefined,
        );
        const items = Array.isArray(page?.stores) ? page.stores : [];
        for (const entry of items) {
          if (entry && typeof entry.id === "string" && entry.id) {
            serverStores.push(entry);
          }
        }
        const next =
          typeof page?.nextCursor === "string" && page.nextCursor.trim()
            ? page.nextCursor.trim()
            : undefined;
        if (!next || seenCursors.has(next)) break;
        seenCursors.add(next);
        cursor = next;
      } while (cursor);
    } catch (err: any) {
      logger.error("adminStoresService.listStores_failed", err);
      return fail("FETCH_FAILED", "Failed to load stores");
    }

    if (mode === "public-only") {
      return ok(
        serverStores.map((entry) => publicOnlyStoreView(entry.id, entry)),
      );
    }

    let privateSnap: Awaited<ReturnType<typeof getDocs>>;
    try {
      privateSnap = await getDocs(
        query(collection(db, PRIVATE_STORES_COLLECTION)),
      );
    } catch (err: any) {
      logger.error("adminStoresService.listStores_failed", err);
      return PRIVATE_JOIN_FAILED();
    }

    const privateById = new Map<string, Record<string, any>>();
    privateSnap.forEach((entry) => {
      privateById.set(entry.id, entry.data() as Record<string, any>);
    });

    const stores = serverStores.map((entry) =>
      joinAdminStoreDocs(entry.id, entry, privateById.get(entry.id)),
    );
    return ok(stores);
  },

  /**
   * Bulk insert/update stores (used by the directory's whole-array save).
   *
   * A staff-closed outlet is SERVER state (rule C). The directory's full-
   * replacement batch would delete the closure keys the rules protect, so the
   * array is partitioned against the cached authority: closed stores take the
   * single-store server route, open stores keep ONE paired writeBatch (two
   * documents each: sanitized public projection + merged private companion).
   */
  async bulkUpsert(stores: RichStore[]): Promise<ApiResult<void>> {
    // Validate the ARGUMENT before reading `.length` from it: a non-array is a
    // caller error and must fail honestly, with zero backend effect.
    if (!Array.isArray(stores)) {
      logger.error("adminStoresService.bulkUpsert_failed", {
        code: "invalid-argument",
        retryable: false,
      });
      return fail(
        "INVALID_INPUT",
        "Stores must be provided as an array.",
        false,
      );
    }

    // Preflight the outlet ids BEFORE any read or write: an entry with no
    // usable document id (blank, non-string, or containing a path separator)
    // could otherwise be classified "open" and only fail when the batch is
    // staged — after any closed outlets in the same call were already written
    // through the resolver. A duplicated id is likewise rejected up front:
    // staging the same pair twice would silently let the later entry
    // overwrite the earlier one inside the batch commit, and it would
    // double-count against the 500-write ceiling below.
    const seenStoreIds = new Set<string>();
    for (const store of stores) {
      const id = (store as RichStore | null)?.id;
      if (
        typeof id !== "string" ||
        !id.trim() ||
        id.includes("/") ||
        id === "." ||
        id === ".." ||
        seenStoreIds.has(id)
      ) {
        logger.error("adminStoresService.bulkUpsert_failed", {
          code: "invalid-argument",
          retryable: false,
        });
        return fail(
          "INVALID_INPUT",
          "Every store needs a unique, valid outlet id; nothing was saved.",
          false,
        );
      }
      seenStoreIds.add(id);
    }

    // Classify BEFORE any write. The predicate is the same canonical one the
    // single-store route uses (an explicit cached storeStatusOverride is part
    // of it). A failed authority read must never read as "open": fail closed
    // with zero backend effects.
    const closedStores: RichStore[] = [];
    const openStores: RichStore[] = [];
    // Legacy private keys that exist only in the public doc and are missing
    // from the private doc, per open store. The batch replaces the public
    // doc, so without this carry a partial private doc would silently
    // destroy them. `missingLegacyPrivateDoc` only returns keys the private
    // raw doc lacks; of those, a snapshot value wins UNLESS it is absent or a
    // normalization-synthesized default (`staff: []`, default `richHours`),
    // which means the list snapshot never actually carried the legacy value.
    const openLegacyCarryById = new Map<string, Record<string, any>>();
    // Fresh public reads per open store: staging merges them under the
    // caller's snapshot (below), so public keys the list snapshot omits
    // (phone, branch links, storeStatus*) survive the full replacement
    // instead of being deleted by it.
    const openExistingById = new Map<string, Record<string, any>>();
    // Existing open documents only: a new outlet keeps the form's birth
    // gate; an existing outlet's live `isOpen` is server-owned (see below).
    const openExistingIds = new Set<string>();
    try {
      for (const store of stores) {
        let closed = false;
        if (store && typeof store.id === "string" && store.id) {
          const cachedSnap = await getDoc(doc(db, STORES_COLLECTION, store.id));
          const existed = cachedSnap.exists();
          const existing = existed
            ? ((cachedSnap.data() ?? {}) as Record<string, any>)
            : {};
          const branchId = await canonicalBranchId(store.id, existing);
          let branch: Record<string, any> | null = null;
          if (branchId) {
            const branchSnap = await getDoc(doc(db, "branches", branchId));
            if (branchSnap.exists()) {
              branch = (branchSnap.data() ?? {}) as Record<string, any>;
            }
          }
          closed = isClosureInForceCanonical(existing, branch);
          if (!closed) {
            const privateSnap = await getDoc(
              doc(db, PRIVATE_STORES_COLLECTION, store.id),
            );
            const privateRaw = privateSnap.exists()
              ? ((privateSnap.data() ?? {}) as Record<string, any>)
              : null;
            openExistingById.set(store.id, existing);
            if (existed) openExistingIds.add(store.id);
            const carry: Record<string, any> = {};
            for (const [key, value] of Object.entries(
              missingLegacyPrivateDoc(existing, privateRaw),
            )) {
              const snapshotValue = (store as Record<string, any>)[key];
              if (
                !(key in store) ||
                snapshotValue === undefined ||
                isSynthesizedPrivateDefault(key, snapshotValue)
              ) {
                carry[key] = value;
              }
            }
            if (Object.keys(carry).length > 0) {
              openLegacyCarryById.set(store.id, carry);
            }
          }
        }
        (closed ? closedStores : openStores).push(store);
      }
    } catch (err) {
      logger.error("adminStoresService.bulkUpsert_failed", err);
      return fail(
        "UPSERT_FAILED",
        "Failed to check store closure state; nothing was saved.",
      );
    }

    // The 500-write cap applies to the OPEN subset only: a closed outlet takes
    // one server call and stages no client batch writes.
    const writeCount = openStores.length * WRITES_PER_STORE;
    if (writeCount > MAX_BATCH_WRITES) {
      // Preflight BEFORE a batch object exists: zero writes, zero commits.
      logger.error("adminStoresService.bulkUpsert_failed", {
        code: "invalid-argument",
        retryable: false,
      });
      return fail(
        "BATCH_TOO_LARGE",
        `Saving ${openStores.length} open stores needs ${writeCount} writes; a single commit allows ${MAX_BATCH_WRITES}.`,
        false,
      );
    }

    let succeeded = 0;
    // Closed stores FIRST, deliberately: a resolver refusal or failure leaves
    // the untouched open subset unbatched, so updateStore's "nothing was saved"
    // relink refusal stays truthful. This bulk operation is NOT atomic; every
    // write that did succeed is counted and never rolled back.
    for (const store of closedStores) {
      let result: ApiResult<void>;
      try {
        // Reuses updateStore exactly: it re-reads the authority, pins both
        // branch links, strips storeStatus*/private keys with toPublicStoreDoc
        // and calls resolveAdminStoreWrite - one store per server call.
        result = await adminStoresService.updateStore(store.id, store);
      } catch (err) {
        logger.error("adminStoresService.bulkUpsert_failed", err);
        return fail(
          "UPSERT_FAILED",
          `${succeeded} of ${stores.length} store writes succeeded before a closed-outlet write threw. Successful writes were not rolled back.`,
        );
      }
      if (!result.success) {
        logger.error("adminStoresService.bulkUpsert_failed", {
          code: result.error.code,
          storeId: store.id,
        });
        return fail(
          "UPSERT_FAILED",
          `${succeeded} of ${stores.length} store writes succeeded before a closed-outlet server write failed (${result.error.message}). Successful writes were not rolled back.`,
        );
      }
      succeeded += 1;
    }

    if (openStores.length > 0) {
      try {
        const batch = writeBatch(db);
        for (const store of openStores) {
          // One atomic batch commit, but patch-only for server-owned private
          // keys: live queue/revenue/webhook values survive even though the
          // caller's array is a page-load snapshot. Legacy private keys the
          // private doc does not carry yet are staged from the fresh public
          // read above (server-owned ones preserved explicitly), so the
          // public replacement cannot destroy them.
          const carry = openLegacyCarryById.get(store.id) ?? {};
          const existingPublic = openExistingById.get(store.id) ?? {};
          // Snapshot wins where it carries a value; keys it omits (phone, branch
          // links, storeStatusOverride) keep the fresh public value, and the
          // legacy private carry (applied last) beats synthesized
          // staff/documents/richHours defaults. Projections in
          // stageStoreWrite still strip private/server link keys from the
          // anonymous public document. The closure marker/source always echo
          // the fresh public read (never a stale snapshot), because rules pin
          // them across the replacement.
          const stagedStore: Record<string, any> = { ...existingPublic, ...store, ...carry };
          if (typeof existingPublic.storeStatusOverride === "boolean") {
            stagedStore.storeStatusOverride = existingPublic.storeStatusOverride;
          } else {
            delete stagedStore.storeStatusOverride;
          }
          if (typeof existingPublic.storeStatusSource === "string") {
            stagedStore.storeStatusSource = existingPublic.storeStatusSource;
          } else {
            delete stagedStore.storeStatusSource;
          }
          // The customer ordering gate `isOpen` is server-owned (the open/close
          // controls POST /stores/setOperatingStatus). A stale page-load
          // snapshot must never flip the fresh gate back on an existing outlet
          // during an unrelated save (e.g. busy toggle or staff edit): pin it
          // to the fresh read, like the close marker above. New outlets keep
          // the form's birth value because they have no fresh gate yet.
          if (openExistingIds.has(store.id)) {
            if (typeof existingPublic.isOpen === "boolean") {
              stagedStore.isOpen = existingPublic.isOpen;
            } else {
              delete stagedStore.isOpen;
            }
          }
          stageStoreWrite(batch, stagedStore, store.id, {
            omitServerOwnedPrivate: true,
            preserveServerOwnedPrivateKeys: Object.keys(carry).filter((key) =>
              SERVER_OWNED_PRIVATE_KEY_SET.has(key),
            ),
          });
        }
        await batch.commit();
        succeeded += openStores.length;
      } catch (err: any) {
        logger.error("adminStoresService.bulkUpsert_failed", err);
        return fail(
          "UPSERT_FAILED",
          `${succeeded} of ${stores.length} store writes succeeded before the open-store batch failed. Successful writes were not rolled back.`,
        );
      }
    }
    return ok(undefined);
  },

  /**
   * Update a specific store.
   *
   * F17 (review round 2): ONE Firestore transaction re-reads both documents,
   * applies ONLY the caller's keys, then commits the sanitized public
   * replacement plus the merged private companion. A two-read + full-rewrite
   * outside a transaction would overwrite any private value another writer
   * changed between the page load and this save (queue counters and financial
   * tallies are exactly that kind of field). A failed private read inside the
   * transaction writes nothing at all, so a denial can never persist an empty
   * private document.
   */
  async updateStore(
    storeId: string,
    updates: Partial<RichStore>,
  ): Promise<ApiResult<void>> {
    const patch = (isObject(updates) ? updates : {}) as Record<string, any>;

    // Rule C: a staff close is SERVER state. The link branch comes from
    // GET /stores/:storeId/link (cached), falling back only to the legacy
    // `branchId` while it exists — never from a raw store's `partnerBranchId`,
    // which the server owns and will remove. Read closure from the full
    // predicate (override on either document or legacy branch evidence). The
    // server alone decides what is persisted; this preflight only chooses
    // resolver vs. paired client write.
    let existing: Record<string, any> = {};
    let resolvedBranchId: string | null = null;
    let branch: Record<string, any> | null = null;
    try {
      const cachedSnap = await getDoc(doc(db, STORES_COLLECTION, storeId));
      if (cachedSnap.exists()) {
        existing = (cachedSnap.data() ?? {}) as Record<string, any>;
      }
      resolvedBranchId = await canonicalBranchId(storeId, existing);
      if (resolvedBranchId) {
        const branchSnap = await getDoc(doc(db, "branches", resolvedBranchId));
        if (branchSnap.exists()) {
          branch = (branchSnap.data() ?? {}) as Record<string, any>;
        }
      }
    } catch (err) {
      // A failed authority read can never be read as "open": that would hand a
      // possibly closed outlet back to the client writer. Fail with NO writes.
      logger.error("adminStoresService.updateStore_failed", err);
      return fail("UPDATE_FAILED", "Failed to update store");
    }

    if (isClosureInForceCanonical(existing, branch)) {
      // A branch link is server-owned on this path. The caller may NOT relink
      // or clear it: that would re-point a staff-closed store at a different
      // branch after the server authorised the write. Refuse with zero writes
      // before any transport call.
      if (
        "partnerBranchId" in patch &&
        !sameBranchLink(resolvedBranchId, patch.partnerBranchId)
      ) {
        logger.error("adminStoresService.updateStore_relink_refused", {
          key: "partnerBranchId",
        });
        return fail(
          "UPDATE_FAILED",
          "A store's branch link cannot be changed here; nothing was saved.",
          false,
        );
      }
      if (
        "branchId" in patch &&
        !sameBranchLink(existing.branchId, patch.branchId)
      ) {
        logger.error("adminStoresService.updateStore_relink_refused", {
          key: "branchId",
        });
        return fail(
          "UPDATE_FAILED",
          "A store's branch link cannot be changed here; nothing was saved.",
          false,
        );
      }

      // The resolver accepts ONLY the public projection, so an operator-owned
      // private edit (staff roster, documents, manager contacts, settings,
      // media, hours, delivery) cannot be persisted on this path. It must
      // never be dropped silently behind a success result — the page would
      // toast e.g. "staff assigned" for a roster that was never saved. Diff
      // the caller's private projection against the FRESH private document
      // (legacy public fallback when none exists yet): unchanged snapshot
      // values pass (whole-array saves carry them along), server-owned
      // values are ignored (the server owns them and this path never writes
      // them), and any genuine operator-private change refuses loudly with
      // zero writes and no resolver call.
      let freshPrivateRaw: Record<string, any> | null = null;
      try {
        const freshPrivateSnap = await getDoc(
          doc(db, PRIVATE_STORES_COLLECTION, storeId),
        );
        freshPrivateRaw = freshPrivateSnap.exists()
          ? ((freshPrivateSnap.data() ?? {}) as Record<string, any>)
          : null;
      } catch (err) {
        logger.error("adminStoresService.updateStore_failed", err);
        return PRIVATE_JOIN_FAILED();
      }
      const currentPrivateDoc = toPrivateStoreDoc(
        joinAdminStoreDocs(
          storeId,
          existing,
          freshPrivateRaw,
        ) as unknown as Record<string, any>,
      );
      const patchedPrivateDoc = toPrivateStoreDoc(patch);
      const unsupportedPrivateKeys = Object.keys(patchedPrivateDoc).filter(
        (key) =>
          !SERVER_OWNED_PRIVATE_KEY_SET.has(key) &&
          JSON.stringify(patchedPrivateDoc[key]) !==
            JSON.stringify(currentPrivateDoc[key]),
      );
      if (unsupportedPrivateKeys.length > 0) {
        logger.error("adminStoresService.updateStore_private_edit_refused", {
          keys: unsupportedPrivateKeys,
        });
        return fail(
          "UPDATE_FAILED",
          `This outlet is closed, so private edits (${unsupportedPrivateKeys.join(", ")}) cannot be saved here; nothing was saved. Reopen the outlet first, then retry.`,
          false,
        );
      }

      // toPublicStoreDoc is the exact anonymous-read whitelist: `storeStatus*`,
      // private fields, branch links, `petpoojaRestId`, and any closure flag
      // the caller attached are dropped before the payload leaves the device.
      const publicPatch: Record<string, any> = {};
      for (const key of Object.keys(patch)) {
        if (
          PUBLIC_KEY_SET.has(key) &&
          !key.startsWith("storeStatus") &&
          key !== "isOpen" &&
          key !== "status" &&
          key !== "acceptingOrdersStatus" &&
          key !== "active" &&
          key !== "branchId"
        ) {
          publicPatch[key] = patch[key];
        }
      }
      const publicDoc = toPublicStoreDoc({ ...existing, ...publicPatch });
      // PRE-SPLIT STORES keep their private half on the PUBLIC document. The
      // resolver REPLACES that document, so carry the legacy private fields
      // into the private companion first — otherwise a routine directory save
      // silently destroys the roster, documents, manager contacts, media and
      // rich hours. The carry must also run when a partial private document
      // exists: merge ONLY legacy keys the private document does not already
      // carry — a value the private document has is never overwritten. Built
      // from the legacy public keys directly (not a normalized join) so
      // absent fields do not synthesize defaults that would trigger a write.
      // The open transaction and bulk open staging carry the same way.
      const missingLegacyPrivate = missingLegacyPrivateDoc(
        existing,
        freshPrivateRaw,
      );
      if (Object.keys(missingLegacyPrivate).length > 0) {
        try {
          await runTransaction(db, async (tx) => {
            // Re-read inside the transaction and re-filter, so a private
            // value written since the preflight read still wins.
            const currentSnap = await tx.get(
              doc(db, PRIVATE_STORES_COLLECTION, storeId),
            );
            const currentRaw: Record<string, any> = currentSnap.exists()
              ? ((currentSnap.data() ?? {}) as Record<string, any>)
              : {};
            const stillMissing: Record<string, any> = {};
            for (const [key, value] of Object.entries(missingLegacyPrivate)) {
              if (!(key in currentRaw)) stillMissing[key] = value;
            }
            if (Object.keys(stillMissing).length > 0) {
              tx.set(doc(db, PRIVATE_STORES_COLLECTION, storeId), stillMissing, {
                merge: true,
              });
            }
          });
        } catch (err) {
          logger.error("adminStoresService.updateStore_private_carry_failed", err);
          return fail(
            "UPDATE_FAILED",
            "Could not preserve this outlet's private details; nothing was saved.",
          );
        }
      }
      try {
        await partnerFunctionsApi.resolveAdminStoreWrite({
          storeId,
          publicDoc,
        });
        return ok(undefined);
      } catch (err) {
        logger.error("adminStoresService.updateStore_failed", err);
        return fail("UPDATE_FAILED", "Failed to update store");
      }
    }

    try {
      return await runTransaction(db, async (tx) => {
        const publicSnap = await tx.get(doc(db, STORES_COLLECTION, storeId));
        if (!publicSnap.exists()) {
          // Throwing rolls the transaction back with zero writes.
          throw Object.assign(new Error("store not found"), {
            code: "STORE_NOT_FOUND",
          });
        }
        const publicRaw = publicSnap.data() as Record<string, any>;
        // Re-check the staff-close predicate against the FRESH documents
        // inside the transaction. The preflight above chose the client-write
        // path, but an outlet closed between that read and this commit must
        // not take it: the paired write below is a full public replacement
        // built by `toPublicStoreDoc`, which drops the closure marker, so
        // proceeding would silently un-close the directory document instead
        // of routing through the server resolver. Throwing rolls the
        // transaction back with zero writes.
        let freshBranch = branch;
        if (resolvedBranchId) {
          const branchSnap = await tx.get(doc(db, "branches", resolvedBranchId));
          freshBranch = branchSnap.exists()
            ? ((branchSnap.data() ?? {}) as Record<string, any>)
            : null;
        }
        if (isClosureInForceCanonical(publicRaw, freshBranch)) {
          throw Object.assign(new Error("store closed by staff"), {
            code: "STORE_CLOSED_BY_STAFF",
          });
        }
        let privateSnap: Awaited<ReturnType<typeof tx.get>>;
        try {
          privateSnap = await tx.get(
            doc(db, PRIVATE_STORES_COLLECTION, storeId),
          );
        } catch (err) {
          // Tag the failure here so the caller can never mistake a denied
          // private read for a missing document (which would write an empty
          // private doc over real data).
          throw Object.assign(new Error("private join failed"), {
            code: "PRIVATE_JOIN_FAILED",
            cause: err,
          });
        }
        const privateRaw = privateSnap.exists()
          ? (privateSnap.data() as Record<string, any>)
          : null;

        const merged: Record<string, any> = {
          ...joinAdminStoreDocs(storeId, publicRaw, privateRaw),
        };
        // Carry legacy private keys the (possibly partial) private document
        // does not carry — same rule as the closed-outlet path. The public
        // replacement below would otherwise destroy them, and the private
        // merge cannot resurrect what only ever lived in the public doc.
        // Applied BEFORE the caller's patch, so an explicit patch value wins;
        // server-owned patch keys are still excluded by the loop below, so a
        // stale snapshot cannot overwrite a live or carried value.
        Object.assign(
          merged,
          missingLegacyPrivateDoc(publicRaw, privateRaw),
        );
        for (const key of Object.keys(patch)) {
          if (PUBLIC_KEY_SET.has(key) || PRIVATE_KEY_SET.has(key)) {
            // Server-owned private fields are patch-excluded here too: the
            // transaction keeps the freshly read live queue/revenue/webhook
            // values even when a whole-record snapshot carries stale ones.
            if (SERVER_OWNED_PRIVATE_KEY_SET.has(key)) continue;
            // The close marker/source are server-owned; only the fresh
            // pre-write read may echo them (marker pin in rules).
            if (key.startsWith("storeStatus")) continue;
            // The customer ordering gate is server-owned too: open/close goes
            // through POST /stores/setOperatingStatus, never a directory patch
            // (a stale snapshot or direct isOpen patch must not move the gate).
            if (key === "isOpen") continue;
            merged[key] = patch[key];
          }
        }
        merged.id = storeId;

        stageStoreWrite(tx, merged, storeId);
        return ok(undefined);
      });
    } catch (err: any) {
      if (err && err.code === "STORE_NOT_FOUND") {
        return STORE_NOT_FOUND();
      }
      if (err && err.code === "STORE_CLOSED_BY_STAFF") {
        // Closed after the preflight: nothing was written. The caller must
        // reopen through the server gate first, then retry on the open path.
        logger.error("adminStoresService.updateStore_failed", err);
        return fail(
          "UPDATE_FAILED",
          "This outlet was closed, so nothing was saved. Reopen the outlet first, then retry.",
          false,
        );
      }
      if (err && err.code === "PRIVATE_JOIN_FAILED") {
        // A denied/failed private read is an integrity failure, not a missing
        // document: nothing was written.
        logger.error("adminStoresService.updateStore_failed", err);
        return PRIVATE_JOIN_FAILED();
      }
      logger.error("adminStoresService.updateStore_failed", err);
      return fail("UPDATE_FAILED", "Failed to update store");
    }
  },

  /**
   * Create a new store as the same paired atomic projection the update path
   * uses, so a freshly created store never publishes its roster anonymously.
   */
  async createStore(store: RichStore): Promise<ApiResult<void>> {
    try {
      const batch = writeBatch(db);
      stageStoreWrite(batch, store, store.id);
      await batch.commit();
      return ok(undefined);
    } catch (err: any) {
      logger.error("adminStoresService.createStore_failed", err);
      return fail("CREATE_FAILED", "Failed to create store");
    }
  },
};
