import { doc, getDoc, onSnapshot, type Unsubscribe } from "firebase/firestore";
import { db } from "@/core/config/firebase";
import type { User } from "@/types";
import { resolveOrderReadScope, type OrderReadScope } from "./branchScope";

/**
 * Server-confirmed branch scope for admin data reads.
 *
 * `authStore.user.branchIds` is a LOGIN-TIME claim: an admin relink or
 * demotion changes `admins/{uid}` without changing the session. Every
 * regional read must therefore resolve the registry doc again (or subscribe
 * to it), and must ignore a cached/pending snapshot — a local write cannot
 * prove a current assignment. `resolveOrderReadScope` is the single source of
 * truth for the resulting scope, so a demotion (registry role no longer
 * `regional_manager`) fails closed to no branches.
 *
 * Brand roles keep their brand-wide path: the resolver returns `global` and
 * no registry read is issued. Branch roles keep their session branchIds;
 * only `regional_manager` is registry-authorised.
 */
export type RegistryScopeUser = Pick<User, "id" | "role" | "branchIds">;

const REGISTRY_COLLECTION = "admins";

/** Minimal snapshot surface used here; keeps the contract testable. */
interface RegistrySnapshot {
  exists(): boolean;
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
  data(): unknown;
}

function confirmedRegistry(snapshot: RegistrySnapshot): unknown {
  if (!snapshot.exists() || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
    return null;
  }
  return snapshot.data();
}

function scopeFrom(
  user: RegistryScopeUser | null | undefined,
  selection: string | null,
  registry: unknown,
): OrderReadScope {
  if (!user) return { global: false, branchIds: [] };
  return resolveOrderReadScope(user.role, user.branchIds ?? [], selection, registry);
}

/** One-shot scope resolution for imperative dashboard queries. */
export async function readOrderReadScope(
  user: RegistryScopeUser | null | undefined,
  selection: string | null = null,
): Promise<OrderReadScope> {
  if (!user || user.role !== "regional_manager") {
    return scopeFrom(user, selection, null);
  }
  const snapshot = await getDoc(doc(db, REGISTRY_COLLECTION, user.id));
  return scopeFrom(user, selection, confirmedRegistry(snapshot as unknown as RegistrySnapshot));
}

/**
 * Live scope for a long-running listener. `onScope` is called on every
 * server-confirmed registry change; a cached/pending/missing doc yields an
 * empty scope so the caller opens no data listener. `isCurrent` lets the
 * caller discard a late callback from a session that has since changed.
 */
export function subscribeOrderReadScope(
  user: RegistryScopeUser | null | undefined,
  selection: string | null,
  onScope: (scope: OrderReadScope) => void,
  onError: (error: Error) => void,
  isCurrent: () => boolean = () => true,
): Unsubscribe {
  if (!user || user.role !== "regional_manager") {
    onScope(scopeFrom(user, selection, null));
    return () => {};
  }

  return onSnapshot(
    doc(db, REGISTRY_COLLECTION, user.id),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (isCurrent()) {
        onScope(scopeFrom(user, selection, confirmedRegistry(snapshot as unknown as RegistrySnapshot)));
      }
    },
    (error) => {
      if (isCurrent()) onError(error);
    },
  );
}
