/**
 * W7-R3-F6 — collision-resistant ids for records kept in local storage.
 *
 * The admin marketing/CRM stores minted ids like `CAM-${Date.now().slice(-4)}`
 * and `AUD-${Date.now().slice(-4)}`. Two records created in the same
 * millisecond — or in two different seconds whose last digits repeat (every
 * 10 s for CAM/OFF/TMP/AUT, every 10 s for AUD/L/N) — collided, so React keys
 * merged rows and `deleteX(id)` removed BOTH records.
 *
 * `crypto.randomUUID()` is the primary source. The fallback keeps a
 * millisecond base in base36 (shorter, sortable) plus a per-session counter and
 * random suffix, so a runtime without `crypto.randomUUID` cannot repeat an id
 * either. The visible prefix is preserved so the UI and audit copy keep
 * reading the same way.
 */

let localRecordIdCounter = 0;

/** Build one local record id: `<PREFIX>-<unique>`. */
export function createLocalRecordId(prefix: string): string {
  const normalized = prefix.trim().replace(/[^A-Za-z0-9_-]/g, "") || "LOCAL";
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${normalized}-${crypto.randomUUID()}`;
  }
  localRecordIdCounter += 1;
  return `${normalized}-${Date.now().toString(36)}-${localRecordIdCounter.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}
