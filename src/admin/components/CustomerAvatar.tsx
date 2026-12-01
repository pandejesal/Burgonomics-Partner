import React from "react";
import { isSafeImageUrl } from "@/utils/urlSafety";

/**
 * Customer avatar for the admin CRM.
 *
 * The customer record no longer carries a generated avatar: the previous
 * fallback was `https://i.pravatar.cc/150?u=<firestoreId>`, which shipped the
 * customer's document id to a third-party host and showed a stock face for a
 * real person. A customer without a stored photo renders their initials —
 * entirely local, no network, no invented identity.
 */

export interface CustomerAvatarProps {
  fullName: string;
  /** Stored `avatar`/`photoURL`. `null`/empty renders the initials placeholder. */
  avatarUrl?: string | null;
  /** Size/shape classes shared by the photo and the initials fallback. */
  className?: string;
}

/** First letters of the first two name parts, uppercase; "?" when nameless. */
export function customerInitials(fullName: string): string {
  const initials = fullName
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
  return initials || "?";
}

export function CustomerAvatar({
  fullName,
  avatarUrl,
  className = "w-10 h-10",
}: CustomerAvatarProps) {
  // Only an https URL is renderable; anything else (javascript:, data:, blank)
  // falls back to initials rather than being handed to the browser.
  const safeAvatar = avatarUrl && isSafeImageUrl(avatarUrl) ? avatarUrl.trim() : null;

  if (safeAvatar) {
    return (
      <img
        src={safeAvatar}
        alt={fullName}
        referrerPolicy="no-referrer"
        className={`${className} object-cover`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${className} flex items-center justify-center bg-[#0E4825] text-white font-black select-none`}
    >
      {customerInitials(fullName)}
    </div>
  );
}

export default CustomerAvatar;
