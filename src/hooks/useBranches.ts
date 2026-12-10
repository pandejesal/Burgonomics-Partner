import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { db } from "@/config/firebase";
import {
  collection,
  getDocs,
  doc,
  addDoc,
  deleteDoc,
  updateDoc,
  Timestamp,
} from "firebase/firestore";
import type { Branch } from "@/types";
import { useAuthStore } from "@/stores/authStore";
import { isBrandRole } from "@/core/auth/routePolicy";
import {
  BRANCH_SECRET_KEYS,
  restIDsForStoreId,
  writeBranchSecrets,
} from "@/utils/branchSecrets";
import {
  COMMERCIAL_FEE_KEYS,
  extractCommercialFees,
} from "@/utils/commercialFees";
// Type-only: erased at build time, so the hook never drags the HTTP client (or
// its env) into a module graph that does not open/close an outlet.
import type { StoreOperatingStatusResult } from "@/features/stores/services/storeOperatingStatus";

/**
 * SEC-11: `petpoojaStoreId`, `petpooja` and `restIDs` live in the brand-only
 * `branch_secrets/{branchId}` collection, NOT on `branches/*` (which every
 * operator role can read). They are split out by `takeBranchSecrets` below.
 *
 * `razorpayAccountId` is RETIRED (Razorpay Route per-order transfers are gone,
 * no reader exists in functions/src): it is never migrated, read or written.
 */
const BRANCH_DENIED_UPDATE_KEYS = [
  "monthlyFee",
  "settlementFee",
  "packaging",
  "packagingFee",
  "royaltyPercentage",
  "brandRoyaltyPercent",
  "servicedRadiusKm",
] as const;

/**
 * The secrets patch a caller sent, or `null`. Brand roles write it to
 * `branch_secrets`; branch roles never write it at all (rules deny them that
 * collection, and a default-filled form field counts as a change).
 */
function takeBranchSecrets(
  branchId: string,
  settings: Record<string, any>,
  role: string | undefined,
): Record<string, any> | null {
  const patch: Record<string, any> = {};
  let touched = false;
  for (const key of BRANCH_SECRET_KEYS) {
    if (!(key in settings)) continue;
    patch[key] = settings[key] ?? null;
    delete settings[key];
    touched = true;
  }
  // A POS store id alone implies its restID list — the backend mirror writes
  // exactly that, and a missing list would make the outlet invisible to the
  // customer app's menu read.
  if ("petpoojaStoreId" in patch && !("restIDs" in patch)) {
    patch.restIDs = restIDsForStoreId(patch.petpoojaStoreId);
  }
  if (!touched) return null;
  if (!isBrandRole(role as any)) return null;
  return { branchId, ...patch };
}

/**
 * Rule C: the explicit open/close intent a branch-settings patch carries, or
 * `null` when it carries none.
 *
 * The CUSTOMER GATE (`stores|admin_stores .isOpen`) and everything that mirrors
 * it on `branches/*` — `active`, the gate value of `acceptingOrdersStatus`, and
 * `storeStatusOverride` — belong to `POST /stores/setOperatingStatus`. A
 * settings save must never write them: the intent is extracted here and handed
 * to that route, and only the remaining branch fields are written directly.
 *
 * `active: true` on its own is deliberately NOT a reopen: it is the mirror the
 * route writes, and a "busy" surge keeps it. Only an explicit `active: false`
 * or a gate status value asks to move the gate; `busy` is a surge, not a close.
 */
export function requestedOperatingGate(
  settings: Record<string, unknown>,
): { status: "open" | "closed" } | null {
  const flagged = settings?.acceptingOrdersStatus;
  if (flagged === "closed") return { status: "closed" };
  if (flagged === "open") return { status: "open" };
  if (settings?.active === false) return { status: "closed" };
  return null;
}

export interface CreateBranchInput {
  name: string;
  city: string;
  address: string;
  phone: string;
  status: "active" | "coming_soon" | "paused";
  expectedLaunchDate?: string;
  bannerImage?: string;
  /** Written to `branch_secrets`, never to `branches` (SEC-11). */
  petpoojaStoreId?: string;
  /** Fixed monthly branch fee in rupees. */
  monthlyFee?: number;
  deliveryRadiusKm?: number;
  prepTimeMinutes?: number;
  operatingHours?: { open: string; close: string };
  coordinates?: { lat: number; lng: number };
  allowComingSoonSubscribers?: boolean;
}

export function useBranches() {
  const queryClient = useQueryClient();
  const { user } = useAuthStore();

  const {
    data: branches = [],
    isLoading,
    isError,
    error,
  } = useQuery<Branch[]>({
    queryKey: ["branches"],
    queryFn: async () => {
      try {
        const branchesSnap = await getDocs(collection(db, "branches"));
        const list = branchesSnap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        })) as Branch[];

        if (list.length > 0) return list;
        // Empty backend in production ⇒ no outlets (never seed fakes).
        if (!import.meta.env.DEV) return [];
      } catch (err) {
        // A denied/unreachable read must surface as an error. Swallowing it
        // rendered "no outlets" and let staff act on an empty directory while
        // the backend was simply unavailable.
        if (!import.meta.env.DEV) throw err;
        console.warn("Error fetching branches from Firestore:", err);
      }

      // Dev-only seed branches (Runbook §8) — production shows no outlets
      // rather than invented ones when the backend is empty/unreachable.
      if (!import.meta.env.DEV) return [];

      return [
        {
          id: "branch_surat_01",
          name: "Burgonomics Surat Adajan Outlet",
          city: "Surat",
          address: "Shop 4, Prime Arcade, Anand Mahal Rd, Adajan",
          phone: "+91 98765 43210",
          active: true,
          status: "active",
          acceptingOrdersStatus: "open",
          prepTimeMinutes: 20,
          deliveryRadiusKm: 7,
          announcementBanner: "Weekend special: 20% off burgers",
          coordinates: { lat: 21.1959, lng: 72.7933 },
          operatingHours: { open: "11:00 AM", close: "11:30 PM" },
          createdAt: Timestamp.now(),
        },
        {
          id: "branch_ahmedabad_01",
          name: "Burgonomics Ahmedabad SG Highway Flagship",
          city: "Ahmedabad",
          address: "Ground Floor, Titanium Square, Thaltej",
          phone: "+91 98765 43211",
          active: true,
          status: "active",
          acceptingOrdersStatus: "open",
          prepTimeMinutes: 25,
          deliveryRadiusKm: 8,
          coordinates: { lat: 23.0525, lng: 72.512 },
          operatingHours: { open: "11:00 AM", close: "11:30 PM" },
          createdAt: Timestamp.now(),
        },
        {
          id: "branch_vadodara_future",
          name: "Burgonomics Vadodara Alkapuri",
          city: "Vadodara",
          address: "RC Dutt Road, Alkapuri",
          phone: "+91 98765 43212",
          active: false,
          status: "coming_soon",
          expectedLaunchDate: "October 2026",
          bannerImage:
            "https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800&auto=format&fit=crop&q=80",
          allowComingSoonSubscribers: true,
          subscribersCount: 142,
          coordinates: { lat: 22.3106, lng: 73.1695 },
          createdAt: Timestamp.now(),
        },
      ];
    },
  });

  const createBranch = useMutation({
    mutationFn: async (branchInput: CreateBranchInput) => {
      // Fail loud: a branch without caller-supplied coordinates must never
      // be written to a default/fabricated location.
      if (!branchInput.coordinates) {
        throw new Error(
          "createBranch requires caller-supplied coordinates — no default location exists.",
        );
      }
      // sec/rules-branch-customer-gate: the customer gate is server-owned. A
      // branch is BORN with `active: false` and a lifecycle `status`
      // (coming_soon/paused) — the rules refuse an `active: true` /
      // `status: 'active'` birth. An operator-chosen 'active' is a launch
      // request, not a document state: the doc is born coming_soon and the
      // gate moves through POST /stores/setOperatingStatus after creation,
      // the same route `activateStore` uses. Never a client write of the gate.
      const wantsLaunch = branchInput.status === "active";
      const branchRef = collection(db, "branches");
      const created = await addDoc(branchRef, {
        name: branchInput.name,
        city: branchInput.city,
        address: branchInput.address,
        phone: branchInput.phone,
        active: false,
        status: wantsLaunch ? "coming_soon" : branchInput.status,
        expectedLaunchDate: branchInput.expectedLaunchDate || null,
        bannerImage: branchInput.bannerImage || null,
        // SEC-11: the POS identifiers now live in the brand-only
        // `branch_secrets/{branchId}` — `branches/*` is readable by every
        // operator role, so an outlet's POS credentials must not sit here.
        // `razorpayAccountId` is RETIRED (no reader anywhere): never written.
        // Commercial terms are brand-only too: they are NEVER written to the
        // branch directory, for ANY role — see the secrets write below.
        // (The flat monthly fee and per-order royalty are RETIRED: commercial
        // terms are never written on a new branch.)
        deliveryRadiusKm: branchInput.deliveryRadiusKm || 7,
        prepTimeMinutes: branchInput.prepTimeMinutes || 20,
        operatingHours: branchInput.operatingHours || {
          open: "11:00 AM",
          close: "11:30 PM",
        },
        allowComingSoonSubscribers:
          branchInput.allowComingSoonSubscribers ?? true,
        subscribersCount: 0,
        coordinates: branchInput.coordinates,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      // Brand-only commercial terms go to `branch_secrets/{branchId}` (merge),
      // never to the branch directory. A refused secrets write rejects loudly:
      // the branch exists but the fee was NOT saved, and the operator must see
      // that instead of a success toast. Non-brand roles never carry a real
      // fee choice (the form hides the field), so theirs is dropped — writing
      // the brand-only collection would only fail.
      const commercial = extractCommercialFees(
        branchInput as unknown as Record<string, unknown>,
      );
      if (Object.keys(commercial).length > 0 && isBrandRole(user?.role)) {
        try {
          await writeBranchSecrets(created.id, commercial);
        } catch (err) {
          throw new Error(
            `Branch created, but the commercial terms were NOT saved: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
      // Only when the form actually carried a POS id: an empty secrets document
      // is not "linked", it is noise the ops tooling would have to ignore.
      const petpoojaStoreId = branchInput.petpoojaStoreId?.trim();
      if (petpoojaStoreId) {
        await writeBranchSecrets(created.id, {
          petpoojaStoreId,
          restIDs: restIDsForStoreId(petpoojaStoreId),
        });
      }
      // Launch request: move the customer gate through the server route. A
      // refused launch rejects loudly — and the just-created coming_soon doc
      // (plus its `branch_secrets/{id}`, best-effort) is removed first, so a
      // form retry creates exactly one outlet instead of a duplicate.
      if (wantsLaunch) {
        try {
          const { applyStaffStoreStatus } =
            await import("@/features/stores/services/storeOperatingStatus");
          await applyStaffStoreStatus({ branchId: created.id, status: "open" });
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          // Best-effort compensation: a delete can itself be refused (rules,
          // offline), but it must never mask the launch failure.
          try {
            if (typeof deleteDoc === "function") {
              await deleteDoc(doc(db, "branches", created.id));
            }
          } catch {
            // Intentionally ignored — reported below via the launch error.
          }
          try {
            if (typeof deleteDoc === "function") {
              await deleteDoc(doc(db, "branch_secrets", created.id));
            }
          } catch {
            // Intentionally ignored — reported below via the launch error.
          }
          throw new Error(
            `Branch created as coming soon, but launch was NOT applied, so the pending branch was removed — retry the form to create it again: ${reason}`,
          );
        }
      }
      return created;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["branches"] });
    },
  });

  const broadcastLaunchAlert = useMutation({
    mutationFn: async ({
      branchId,
      branchName,
      title,
      body,
    }: {
      branchId: string;
      branchName: string;
      title: string;
      body: string;
    }) => {
      const targetTopic = `upcoming_${branchId}`;
      // SERVER-FIRST. The old order recorded the announcement, THEN fanned out,
      // so a refused fan-out left a `branch_announcements` row that the customer
      // app renders as a live bulletin for subscribers who were never pushed —
      // and the operator's only evidence was a toast. The push now runs first:
      // a refusal writes nothing and rejects, and `LaunchBroadcastModal` turns
      // that rejection into its inline `role="alert"` ("NOT notified") instead
      // of a success screen.
      const { partnerFunctionsApi } =
        await import("@/services/partnerFunctionsApi");
      const result = await partnerFunctionsApi.broadcastToTopic({
        topic: targetTopic,
        title,
        body,
      });
      if (!result?.success) {
        throw new Error(
          "Broadcast NOT sent — the push server refused the fan-out, so no subscribers were notified and nothing was recorded.",
        );
      }
      // Only a fan-out the server accepted earns the audit record, and the
      // record states that fact rather than implying it.
      await addDoc(collection(db, "branch_announcements"), {
        branchId,
        branchName,
        title,
        body,
        targetTopic,
        fanoutStatus: "sent",
        createdAt: Timestamp.now(),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["branches"] });
    },
  });

  /**
   * LAUNCH LIFECYCLE ONLY — a Rule C carve-out, not an exception to it.
   *
   * This runs a coming_soon outlet through launch: the customer gate moves via
   * `applyStaffStoreStatus` / `POST /stores/setOperatingStatus` (status 'open'),
   * which is the only path allowed to write the `active` / gate-`status`
   * mirrors — a client `updateDoc` of either is refused by
   * `branchGateFieldsUnchanged`. Only after the route succeeds is the POS id
   * linked in `branch_secrets` (SEC-11). A refused gate rejects and writes
   * nothing (not even secrets), so no caller can report a launch that the
   * server never made. It must NEVER be reused to open or close a LIVE outlet:
   * that is `toggleBranchStatus`.
   *
   * Reachability: `handleActivateStoreConfirm` in BranchesPage DOES call
   * `activateStore.mutateAsync`, but nothing sets a non-null branch today (no
   * launch button wires `setActivatingBranch(branch)`) and no confirm dialog
   * is mounted — so the mutation currently has no reachable entry point. If a
   * launch control is ever added, it must call this mutation, never a client
   * `updateDoc` of `active`/`status`.
   */
  const activateStore = useMutation({
    mutationFn: async ({
      branchId,
      petpoojaStoreId,
    }: {
      branchId: string;
      petpoojaStoreId?: string;
    }): Promise<StoreOperatingStatusResult> => {
      // Server-first: the gate moves on the route, and only the route may
      // write the `active` / gate-`status` mirrors (client writes are refused
      // by the hardened rules). A refusal throws, and nothing else is written.
      const { applyStaffStoreStatus } =
        await import("@/features/stores/services/storeOperatingStatus");
      const result = await applyStaffStoreStatus({ branchId, status: "open" });
      // SEC-11: the POS id is a secret, not a directory field. `razorpayAccountId`
      // is RETIRED and is not accepted at all (a caller still passing it is
      // deliberately ignored rather than silently persisted).
      const id = petpoojaStoreId?.trim();
      if (id) {
        await writeBranchSecrets(branchId, {
          petpoojaStoreId: id,
          restIDs: restIDsForStoreId(id),
        });
      }
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["branches"] });
    },
  });

  const updateBranchSettings = useMutation({
    mutationFn: async ({
      branchId,
      settings,
    }: {
      branchId: string;
      settings: Partial<Branch>;
    }) => {
      const branchRef = doc(db, "branches", branchId);
      const writable: Record<string, any> = { ...settings };
      // SEC-11: the POS identifiers belong to `branch_secrets` (brand-only).
      // Pulled out of the branches payload for EVERY role — writing them there is
      // rejected by the hardened rule and would leak them to every operator.
      // `razorpayAccountId` is retired: never written anywhere, by anyone.
      delete writable.razorpayAccountId;
      const secretsPatch = takeBranchSecrets(branchId, writable, user?.role);
      // Commercial terms are brand-only: NEVER on the branch directory, for
      // ANY role. `takeBranchSecrets` already pulled them out (brand roles get
      // them on `branch_secrets`); this is the second lock so a future key
      // cannot slip back onto the staff-readable directory.
      for (const key of COMMERCIAL_FEE_KEYS) {
        delete writable[key];
      }
      const persistSecrets = async (): Promise<void> => {
        if (!secretsPatch) return;
        try {
          await writeBranchSecrets(branchId, secretsPatch);
        } catch (err) {
          throw new Error(
            `Branch settings saved, but the commercial terms were NOT saved: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      };
      if (!isBrandRole(user?.role)) {
        // Rules reject ANY present value for these keys — even one identical
        // to the stored value. A default-filled form field therefore has to be
        // OMITTED, not sent, or an unrelated save fails.
        for (const key of BRANCH_DENIED_UPDATE_KEYS) {
          delete writable[key];
        }
      }
      // Rule C: an open/close is the customer gate, not a branch field. The
      // intent is extracted here, the server-owned mirrors are stripped from the
      // direct write, and the intent is handed to `POST /stores/setOperatingStatus`
      // — the only path allowed to move the gate. A client-asserted `active`
      // flip is exactly how a stale save used to reopen an outlet staff closed.
      const gate = requestedOperatingGate(writable);
      // r2 A5: a surge/busy write must be guarded against the FRESH branch,
      // not the session's cached view. A second operator may have closed the
      // outlet after this screen last loaded; without a re-check its stale
      // "busy" save would set active:true over an enforced staff close.
      const surgeWrite =
        !gate &&
        (writable.acceptingOrdersStatus === "busy" ||
          (writable.active === true && "acceptingOrdersStatus" in writable));
      delete writable.active;
      // `status: 'active' | 'inactive'` is the lifecycle mirror of the gate and
      // is written by the route; a launch lifecycle such as 'coming_soon' stays
      // an ordinary branch field.
      if (writable.status === "active" || writable.status === "inactive") {
        delete writable.status;
      }
      if (gate) {
        delete writable.acceptingOrdersStatus;
        // Server-first: a refused close must write NOTHING, so the branch patch
        // lands only after the route has moved the gate.
        const { applyStaffStoreStatus } =
          await import("@/features/stores/services/storeOperatingStatus");
        await applyStaffStoreStatus({ branchId, status: gate.status });
      }
      if (surgeWrite) {
        const firestore = await import("firebase/firestore");
        if (typeof firestore.runTransaction === "function") {
          const rejected = await firestore.runTransaction(db, async (tx) => {
            const snap = await tx.get(branchRef);
            const fresh = (snap.data?.() ?? {}) as Record<string, unknown>;
            const closed =
              fresh.storeStatusOverride === true ||
              fresh.acceptingOrdersStatus === "closed" ||
              fresh.active === false;
            if (closed) return true;
            tx.update(branchRef, { ...writable, updatedAt: Timestamp.now() });
            return false;
          });
          if (rejected) {
            throw new Error(
              "This outlet is closed — reopen it before setting the kitchen to busy.",
            );
          }
          // D-1: the transaction path must still persist the secrets patch;
          // returning here without it silently dropped a POS id the operator
          // just saved (or, worse, left the old one looking current).
          await persistSecrets();
          return;
        }
      }
      // F16/F21: NO create-on-fail fallback. The old
      // `.catch(() => setDoc(…, { merge: true }))` turned ANY refusal — a rules
      // denial, or an outlet deleted while the form was open — into a partial
      // `branches/{id}` document that skipped every `createBranch` default
      // (coordinates, fee, hours, lifecycle) and so planted an outlet nothing
      // downstream can place or bill. A refused save now rejects: the caller
      // toasts, nothing is written, and no document appears for a dead id.
      await updateDoc(branchRef, {
        ...writable,
        updatedAt: Timestamp.now(),
      });
      await persistSecrets();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["branches"] });
    },
  });

  /**
   * Rule C: open/close for an outlet is the CUSTOMER GATE.
   *
   * This used to `updateDoc(branches/{id}, { active, status })` — lifecycle
   * metadata no ordering path reads. "Go Offline" therefore left customers
   * ordering, and a stale card could reopen an outlet a different operator had
   * closed. It is now a thin client for `POST /stores/setOperatingStatus`, the
   * only path allowed to move `stores|admin_stores .isOpen`, to stamp the
   * `storeStatusOverride` a Petpooja "open" cannot clear, and to keep the
   * `branches/*` mirrors (`active`, `acceptingOrdersStatus`) in step.
   *
   * Nothing is written client-side; a refusal rejects with the server's own
   * reason, so no caller can report success on a failed close. Returns the
   * server's answer — the route, not the form, is the source of truth.
   */
  const toggleBranchStatus = useMutation({
    mutationFn: async ({
      branchId,
      active,
    }: {
      branchId: string;
      active: boolean;
    }): Promise<StoreOperatingStatusResult> => {
      const { applyStaffStoreStatus } =
        await import("@/features/stores/services/storeOperatingStatus");
      // `active: false` is a staff close (it outranks the POS); `true` is a
      // reopen, which clears the override so Petpooja owns open/closed again.
      return await applyStaffStoreStatus({
        branchId,
        status: active ? "open" : "closed",
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["branches"] });
    },
  });

  return {
    branches,
    isLoading,
    isError,
    error,
    createBranch,
    broadcastLaunchAlert,
    activateStore,
    updateBranchSettings,
    toggleBranchStatus,
  };
}
