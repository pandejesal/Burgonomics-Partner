/**
 * Churn reading for a CRM record (W1-R3-F4).
 *
 * The customer dossier banner used to append a fabricated "Standard support
 * risk index is healthy" clause to a computed summary, and show a separate
 * "CHURN INDEX: STABLE/MONITOR" chip derived from loyalty tier — which
 * contradicted the sentence next to it ("Critically At-Risk"). This module is
 * the single derivation both the sentence and the chip read, and it uses only
 * fields the record actually carries (orders count + last order date). When
 * those cannot support a reading it says so instead of inventing a level.
 */

const DAY_MS = 86_400_000;

export interface ChurnAssessment {
  level: "none" | "unknown" | "critical" | "medium" | "low";
  /** Short chip label. */
  chip: string;
  /** Sentence fragment used inside the summary. */
  sentence: string;
}

export function assessChurnRisk(
  profile: { ordersCount: number; lastOrderDate: string },
  nowMs: number = Date.now(),
): ChurnAssessment {
  if (!(Number(profile.ordersCount) > 0)) {
    return {
      level: "none",
      chip: "NO HISTORY",
      sentence: "has no completed orders yet, so churn risk cannot be measured",
    };
  }
  const lastMs = new Date(profile.lastOrderDate).getTime();
  if (!Number.isFinite(lastMs)) {
    return {
      level: "unknown",
      chip: "UNKNOWN",
      sentence: "has no usable last-order date, so churn risk cannot be measured",
    };
  }
  const daysDiff = Math.max(0, Math.ceil((nowMs - lastMs) / DAY_MS));
  if (daysDiff > 90) {
    return {
      level: "critical",
      chip: "CRITICAL",
      sentence: "is critically at risk (last order 90+ days ago)",
    };
  }
  if (daysDiff > 45) {
    return {
      level: "medium",
      chip: "MEDIUM",
      sentence: "is at medium churn risk (inactive over 45 days)",
    };
  }
  return {
    level: "low",
    chip: "LOW",
    sentence: "is at low churn risk (ordered within the last 45 days)",
  };
}
