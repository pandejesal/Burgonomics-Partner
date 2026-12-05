import {
  collection,
  getDocs,
  limit,
  orderBy,
  query,
  Timestamp,
  where,
  type Firestore,
} from 'firebase/firestore';
import { chunkOrderBranchIds } from './branchScope';

export interface RawOrderDoc {
  id: string;
  data: Record<string, any>;
}

export interface ChunkedOrderWindow {
  /** Merged pages, deduped by document id. */
  docs: RawOrderDoc[];
  /**
   * True when any chunk returned its full page: more rows may exist behind it,
   * so the merged set is a window and callers must disclose that, never
   * present it as the complete period.
   */
  windowCapped: boolean;
}

/**
 * Period orders for a scoped branch set, in Firestore `in` chunks.
 *
 * `where('branchId','in',…)` accepts ten values PER QUERY. Slicing the scope to
 * ten does not "limit the query", it silently drops every outlet past the tenth
 * — a regional manager with twelve branches saw the first ten and callers
 * presented that as their total. Chunking keeps the same window and page bound
 * on each query (oldest-first from `startDate`, at most `pageCap` rows) and
 * merges the pages by document id.
 *
 * The window semantics are preserved per query on purpose: capping the MERGED
 * set would bias coverage toward whichever branch happened to sort first. A
 * page that reaches `pageCap` is reported as `windowCapped` instead.
 */
export async function fetchOrdersForBranchChunks(
  db: Firestore,
  branchIds: readonly string[],
  startDate: Date,
  pageCap: number,
): Promise<ChunkedOrderWindow> {
  const chunks = chunkOrderBranchIds(branchIds);
  if (chunks.length === 0) return { docs: [], windowCapped: false };

  const startTimestamp = Timestamp.fromDate(startDate);
  // launchIn order is preserved by Promise.all, so the merged map is stable.
  const pages = await Promise.all(
    chunks.map((chunk) =>
      getDocs(
        query(
          collection(db, 'orders'),
          where('branchId', 'in', chunk),
          where('createdAt', '>=', startTimestamp),
          orderBy('createdAt', 'asc'),
          limit(pageCap),
        ),
      ),
    ),
  );

  const byId = new Map<string, RawOrderDoc>();
  let windowCapped = false;
  for (const snap of pages) {
    if (snap.docs.length >= pageCap) windowCapped = true;
    for (const doc of snap.docs) {
      if (byId.has(doc.id)) continue;
      byId.set(doc.id, { id: doc.id, data: doc.data() as Record<string, any> });
    }
  }
  return { docs: [...byId.values()], windowCapped };
}
