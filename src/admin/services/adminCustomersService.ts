import { db } from "@/core/config/firebase";
import { collection, query, orderBy, limit, onSnapshot } from "firebase/firestore";
import { CustomerProfile } from "../pages/customersData";

/**
 * Firestore Timestamp / Date / epoch number / ISO string -> render-safe ISO
 * string. One unreadable timestamp must never abort the whole snapshot
 * callback (the old `new Date(value.seconds * 1000).toISOString()` threw a
 * RangeError on an ISO string or `{ toMillis }` shape). `""` means unknown.
 */
function customerTimeIso(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    // A finite epoch can still be outside Date's range (1e20): toISOString
    // throws a RangeError on an Invalid Date, which would abort the whole
    // snapshot callback. Validate the constructed date instead.
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : "";
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : "";
  }
  const candidate = value as {
    toDate?: () => unknown;
    toMillis?: () => unknown;
    seconds?: unknown;
  };
  try {
    if (typeof candidate.toDate === "function") {
      const date = candidate.toDate();
      if (date instanceof Date && Number.isFinite(date.getTime())) return date.toISOString();
    }
    if (typeof candidate.toMillis === "function") {
      const ms = candidate.toMillis();
      if (typeof ms === "number" && Number.isFinite(ms)) {
        const date = new Date(ms);
        if (Number.isFinite(date.getTime())) return date.toISOString();
      }
    }
    if (typeof candidate.seconds === "number" && Number.isFinite(candidate.seconds)) {
      const date = new Date(candidate.seconds * 1000);
      if (Number.isFinite(date.getTime())) return date.toISOString();
    }
  } catch {
    // Unreadable shape: report unknown instead of failing the snapshot.
  }
  return "";
}

export const adminCustomersService = {
  /**
   * Listen for live incoming customers.
   */
  listenLiveCustomers(
    onUpdate: (customers: CustomerProfile[]) => void,
    onError: (err: Error) => void,
    limitCount = 100,
  ) {
    const q = query(collection(db, "users"), orderBy("lastActiveAt", "desc"), limit(limitCount));

    return onSnapshot(
      q,
      (snapshot) => {
        const liveCustomers: CustomerProfile[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          // Map Firebase Auth/Firestore fields to CustomerProfile
          liveCustomers.push({
            id: docSnap.id,
            fullName: data.name || data.displayName || "Unknown",
            email: data.email || "",
            phone: data.phone || data.phoneNumber || "",
            // No generated placeholder: a customer without a stored photo keeps
            // `null` and the UI renders their initials. Building a third-party
            // avatar URL from `docSnap.id` would leak the customer id.
            avatar: data.avatar || data.photoURL || null,
            city: data.city || "Unknown",
            preferredStore: data.preferredStore || "Main",
            ordersCount: data.ordersCount || 0,
            totalSpent: data.totalSpent || 0,
            loyaltyTier: data.loyaltyTier || "Bronze",
            // Absence stays absence: the old fallback stamped "now", which made
            // an unknown last order look like today's and an unknown join date
            // look newly registered. Consumers (churn, inactive segments,
            // ordered-today, growth) treat "" as unknown and skip it.
            lastOrderDate: customerTimeIso(data.lastActiveAt),
            status: data.status || "Active",
            joinedAt: customerTimeIso(data.createdAt),
            gender: data.gender || "Prefer not to say",
            birthday: data.birthday || "",
            preferredLanguage: data.preferredLanguage || "English",
            notes: data.notes || "",
            addresses: data.addresses || [],
            loyalty: data.loyalty || {
              currentPoints: 0,
              lifetimePoints: 0,
              pointsExpiring: 0,
              expiringDate: "",
              tierProgress: 0,
              history: [],
            },
            coupons: data.coupons || [],
            notifications: data.notifications || [],
            supportHistory: data.supportHistory || [],
            auditLogs: data.auditLogs || [],
          } as CustomerProfile);
        });
        onUpdate(liveCustomers);
      },
      (error) => onError(error),
    );
  },
};
