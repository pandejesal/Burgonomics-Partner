import { db } from '@/config/firebase';
import {
  collection,
  doc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  addDoc,
  setDoc,
  updateDoc,
  getDoc,
  Timestamp,
  type DocumentReference,
  type Unsubscribe,
} from 'firebase/firestore';
import type { ChatMessage, ChatThread, UserRole } from '@/types';
import { resolveOrderReadScope, resolveScopedBranchIds } from '@/utils/branchScope';
import { resolveChatDisplayName } from '@/utils/chatSenderName';
import { isSafeImageUrl } from '@/utils/urlSafety';

export interface SendMessageParams {
  chatId: string;
  senderId: string;
  senderName: string;
  /**
   * Retained for caller compatibility only — NEVER trusted. The written
   * `senderRole` is resolved from the verified signed-in user record
   * (see `resolveVerifiedUserRecord`); a forged value here has no effect.
   */
  senderRole: UserRole;
  text: string;
  imageUrl?: string;
  orderReference?: {
    orderId: string;
    customerName: string;
    total: number;
    status: string;
  };
  ticketReference?: {
    ticketId: string;
    title: string;
    priority: string;
  };
  threadInfo?: {
    type: 'branch_channel' | 'direct_dm';
    title: string;
    branchId?: string;
    branchName?: string;
    participantIds: string[];
    participantNames: Record<string, string>;
  };
}

/**
 * The message to show for a listener failure. A message that is absent, empty
 * or whitespace-only gets the documented fallback so an error state can never
 * be visually blank — but a meaningful message is returned UNTRIMMED, exactly
 * as the SDK supplied it.
 */
function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = error.message;
    if (typeof message === 'string' && message.trim().length > 0) return message;
  }
  return fallback;
}

/**
 * The SDK `error.code`, forwarded untouched. Firestore denials are opaque or
 * localised in `message`, so the code is the only reliable denial signal.
 * Presence is a trim test (a whitespace-only code carries no information), but
 * a real code is returned UNTRIMMED and unchanged.
 */
function errorCodeOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string' && code.trim().length > 0) return code;
  }
  return undefined;
}

/**
 * The only failure codes that may mean "the target document does not exist".
 * Firestore reports an update against a missing document as `permission-denied`
 * (the rule reads `resource.data` on a null resource), and the alternate
 * transport shapes surface the same condition as `not-found` /
 * `failed-precondition` (numeric gRPC 5 / 7 / 9).
 *
 * Everything else — `unavailable`, `deadline-exceeded`, `aborted`, an internal
 * error, or an unknown thrown value — is a transport/unknown failure. Retrying
 * such a failure as a create could overwrite an existing thread for a role
 * whose update rule is unmasked (brand owner / developer), so it is never a
 * create signal.
 */
const MISSING_DOCUMENT_STATUS_CODES = new Set<number>([5, 7, 9]);
const MISSING_DOCUMENT_ERROR_CODES = new Set<string>([
  'permission-denied',
  'permission_denied',
  'not-found',
  'not_found',
  'failed-precondition',
  'failed_precondition',
]);

/** True only when an update rejection is evidence that the document may be missing. */
function isMissingDocumentRejection(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  const code = error.code;
  if (typeof code === 'number') return MISSING_DOCUMENT_STATUS_CODES.has(code);
  if (typeof code === 'string') return MISSING_DOCUMENT_ERROR_CODES.has(code.trim().toLowerCase());
  return false;
}

const VALID_USER_ROLES = new Set<UserRole>([
  'brand_owner',
  'developer',
  'support',
  'regional_manager',
  'branch_owner',
  'branch_staff',
  'customer',
]);

interface VerifiedUserRecord {
  readonly id: string;
  readonly role: UserRole;
  readonly branchIds: string[];
}

function parseVerifiedRecord(value: unknown, expectedId: string): VerifiedUserRecord | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record.id !== expectedId) return null;
  if (typeof record.role !== 'string' || !VALID_USER_ROLES.has(record.role as UserRole)) return null;
  const branchIds = Array.isArray(record.branchIds)
    ? record.branchIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  return { id: expectedId, role: record.role as UserRole, branchIds };
}

let authStoreModulePromise: Promise<unknown> | null = null;

/**
 * The signed-in user record, read from the auth store without a static import
 * (authStore transitively imports the app shell, so a static edge from this
 * service would close an init-time cycle). Store access outside React uses
 * `getState`; the hook-call fallback only ever fires for a plain-function
 * store double, never for the real zustand store. Any failure reads as "no
 * signed-in record", never as a guessed identity.
 */
async function signedInUserRecord(): Promise<Record<string, unknown> | null> {
  try {
    authStoreModulePromise ??= import('@/stores/authStore');
    const storeModule = (await authStoreModulePromise) as { useAuthStore?: unknown };
    const store = storeModule.useAuthStore as
      | { getState?: () => { user?: unknown } }
      | (() => { user?: unknown })
      | undefined;
    if (!store) return null;
    let user: unknown;
    if (typeof (store as { getState?: unknown }).getState === 'function') {
      user = (store as { getState: () => { user?: unknown } }).getState().user;
    } else if (typeof store === 'function') {
      try {
        user = (store as () => { user?: unknown })().user;
      } catch {
        return null;
      }
    }
    if (!user || typeof user !== 'object') return null;
    const record = user as Record<string, unknown>;
    return typeof record.id === 'string' && record.id.length > 0 ? record : null;
  } catch {
    return null;
  }
}

/**
 * The ONLY source of a sender's role and branch assignment: the verified
 * user record, never caller input. Resolution order: (1) the signed-in user
 * record — a signed-in user sending as a DIFFERENT id is refused outright;
 * (2) the server-owned `admins/{uid}` registry document. No record means no
 * verified role: callers must refuse (fail closed) rather than trust a
 * caller-supplied `senderRole`/`branchIds`.
 */
async function resolveVerifiedUserRecord(userId: string): Promise<VerifiedUserRecord | null> {
  const signedIn = await signedInUserRecord();
  if (signedIn) {
    if (signedIn.id !== userId) {
      throw new Error(
        `permission-denied: user '${userId}' does not match the signed-in user '${String(signedIn.id)}'`
      );
    }
    const parsed = parseVerifiedRecord(signedIn, userId);
    if (parsed) return parsed;
  }
  try {
    const snapshot = await getDoc(doc(db, 'admins', userId));
    if (snapshot.exists()) {
      return parseVerifiedRecord({ id: userId, ...snapshot.data() }, userId);
    }
  } catch {
    // A denied/unavailable registry read proves nothing: fail closed below.
  }
  return null;
}

/**
 * Read-time sanitisation. Firestore rules pin only participant identity on
 * chat writes, so any participant can store non-string `text`/`createdAt`/
 * `title`, malformed attachments, etc. Casting `docSnap.data()` straight to
 * `ChatMessage`/`ChatThread` let such a doc crash `/chat` for every viewer
 * (`.slice()`/`.toDate()`/object-as-child). Every field is therefore
 * type-checked here: non-strings become safe fallbacks, attachments without a
 * string id are dropped, numeric fields are coerced to finite numbers, and
 * invalid timestamps become an epoch `Timestamp` (sortable, formattable).
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}
function asStringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) if (typeof v === 'string') out[k] = v;
  }
  return out;
}
/** Millis for a duck-typed Timestamp-like value; 0 for anything unusable/throwing. */
export function chatTimestampMillis(value: unknown): number {
  if (!isRecord(value) && typeof value !== 'object') return 0;
  try {
    const v = value as { toMillis?: unknown; toDate?: unknown };
    if (typeof v.toMillis === 'function') {
      const ms = (v.toMillis as () => unknown).call(value);
      if (typeof ms === 'number' && Number.isFinite(ms)) return ms;
    }
    if (typeof v.toDate === 'function') {
      const d = (v.toDate as () => unknown).call(value);
      if (d instanceof Date && Number.isFinite(d.getTime())) return d.getTime();
    }
  } catch {
    return 0;
  }
  return 0;
}
/** A Timestamp for `ms` that never assumes `Timestamp.fromMillis` exists. */
function timestampAt(ms: number): Timestamp {
  try {
    if (typeof Timestamp.fromMillis === 'function') return Timestamp.fromMillis(ms);
  } catch {
    // fall through to the duck-typed shape below
  }
  return {
    toMillis: () => ms,
    toDate: () => new Date(ms),
  } as unknown as Timestamp;
}
/**
 * Keep a fully valid Timestamp as-is; normalise partially-valid ones (only
 * `toMillis`, or only `toDate`, as some fixtures/fakes provide) to the same
 * instant so sorting still works; anything else becomes epoch.
 */
function sanitizeTimestamp(value: unknown): Timestamp {
  if (typeof value === 'object' && value !== null) {
    const v = value as { toDate?: unknown; toMillis?: unknown };
    let ms: number | undefined;
    let dateValid = false;
    try {
      if (typeof v.toMillis === 'function') {
        const m = (v.toMillis as () => unknown).call(value);
        if (typeof m === 'number' && Number.isFinite(m)) ms = m;
      }
    } catch { /* try toDate below */ }
    try {
      if (typeof v.toDate === 'function') {
        const d = (v.toDate as () => unknown).call(value);
        if (d instanceof Date && Number.isFinite(d.getTime())) {
          dateValid = true;
          ms ??= d.getTime();
        }
      }
    } catch { /* ms from toMillis may still stand */ }
    if (ms !== undefined) {
      return typeof v.toDate === 'function' && typeof v.toMillis === 'function' && dateValid
        ? (value as Timestamp)
        : timestampAt(ms);
    }
  }
  return timestampAt(0);
}
/** Firestore doc / order / ticket ids: word chars + dashes only, bounded. */
const SAFE_REFERENCE_ID = /^[\w-]{1,64}$/;

function sanitizeOrderReference(value: unknown): ChatMessage['orderReference'] {
  if (!isRecord(value)) return undefined;
  const orderId = asString(value.orderId);
  // A participant can store ANY string here (rules admit the payload), and the
  // card builds `/orders/{id}` from it: `../../admin/refunds` would be a
  // working in-app lure. Refuse anything that is not a plain doc id.
  if (!orderId || !SAFE_REFERENCE_ID.test(orderId)) return undefined;
  return {
    orderId,
    customerName: asString(value.customerName) ?? '',
    total: asFiniteNumber(value.total) ?? 0,
    status: asString(value.status) ?? '',
  };
}
function sanitizeTicketReference(value: unknown): ChatMessage['ticketReference'] {
  if (!isRecord(value)) return undefined;
  const ticketId = asString(value.ticketId);
  if (!ticketId || !SAFE_REFERENCE_ID.test(ticketId)) return undefined;
  return { ticketId, title: asString(value.title) ?? '', priority: asString(value.priority) ?? '' };
}

export function sanitizeChatMessage(id: string, data: unknown, fallbackChatId = ''): ChatMessage {
  const r = isRecord(data) ? data : {};
  const rawImageUrl = asString(r.imageUrl);
  // An image URL is rendered straight into `<img src>` in the partner console.
  // Firestore rules permit the field, so the client must not trust it: only an
  // https URL is kept. Anything else (http:, data:, javascript:, blob:,
  // protocol-relative, tracking host) is dropped before render.
  const imageUrl = rawImageUrl && isSafeImageUrl(rawImageUrl) ? rawImageUrl.trim() : undefined;
  return {
    id,
    chatId: asString(r.chatId) ?? fallbackChatId,
    senderId: asString(r.senderId) ?? '',
    senderName: asString(r.senderName) ?? '',
    senderRole:
      typeof r.senderRole === 'string' && VALID_USER_ROLES.has(r.senderRole as UserRole)
        ? (r.senderRole as UserRole)
        : 'branch_staff',
    ...(typeof r.senderAvatar === 'string' ? { senderAvatar: r.senderAvatar } : {}),
    text: asString(r.text) ?? '',
    ...(imageUrl ? { imageUrl } : {}),
    orderReference: sanitizeOrderReference(r.orderReference),
    ticketReference: sanitizeTicketReference(r.ticketReference),
    createdAt: sanitizeTimestamp(r.createdAt),
    readBy: asStringArray(r.readBy),
  };
}

export function sanitizeChatThread(id: string, data: unknown): ChatThread {
  const r = isRecord(data) ? data : {};
  const thread = {
    id,
    type: (r.type === 'branch_channel' || r.type === 'direct_dm' ? r.type : 'direct_dm') as ChatThread['type'],
    title: asString(r.title) ?? '',
    branchId: asString(r.branchId),
    branchName: asString(r.branchName),
    participantIds: asStringArray(r.participantIds),
    participantNames: asStringRecord(r.participantNames),
    lastMessageText: asString(r.lastMessageText),
    lastMessageSender: asString(r.lastMessageSender),
    lastMessageAt: r.lastMessageAt === undefined ? undefined : sanitizeTimestamp(r.lastMessageAt),
    createdAt: sanitizeTimestamp(r.createdAt),
  } as ChatThread;
  // `updatedAt` drives recency ordering but is not on ChatThread; keep a sanitised copy.
  const updatedAt = r.updatedAt === undefined ? undefined : sanitizeTimestamp(r.updatedAt);
  return Object.assign(thread, updatedAt ? { updatedAt } : {});
}

/**
 * Chat listeners keep their seed (membership/scope) query but order by
 * `updatedAt` desc BEFORE the limit, so the cap returns the most recently
 * active rooms instead of an arbitrary first page. The bounded snapshot is
 * still sorted client-side (regional chunks merge server-side pages).
 */
function sortThreadsByRecency(threads: readonly ChatThread[]): ChatThread[] {
  const recencyOf = (thread: ChatThread): number =>
    chatTimestampMillis((thread as ChatThread & { updatedAt?: unknown }).updatedAt) ||
    chatTimestampMillis(thread.lastMessageAt) ||
    chatTimestampMillis(thread.createdAt);
  return [...threads].sort((a, b) => recencyOf(b) - recencyOf(a));
}

/**
 * Regional managers have no membership in branch channels, so uid
 * `array-contains` finds nothing. The server-owned `admins/{uid}` registry is
 * the ONLY scope authority (the same contract as useOrders/useTickets): a
 * session's `branchIds`/`cityIds` are stale-local and never widen the read.
 *
 * Channel docs have deterministic ids (`channel_<branchId>`) and rules admit
 * a regional manager on a single-document `get` when `resource.data.branchId`
 * is assigned. A collection LIST with `where('branchId', 'in', ...)` cannot
 * prove `chatId == 'channel_' + branchId` (unbound `{chatId}` path variable),
 * so Firestore rejects it with `permission-denied`. Fan out one document
 * listener per unique assigned branch instead: each snapshot is stored in a
 * per-branch slot (missing docs contribute `null`), merged into one id-keyed
 * map and sorted by recency before delivery. A missing/cached/pending
 * registry, a malformed scope or an empty assignment fails closed: one empty
 * callback, zero branch listeners.
 */
function subscribeToRegionalThreads(
  userId: string,
  sessionBranchIds: readonly string[],
  callback: (threads: ChatThread[]) => void,
  onError?: (message: string, code?: string) => void
): Unsubscribe {
  let chatUnsubscribers: Unsubscribe[] = [];
  let disposed = false;

  const stopChatListeners = (): void => {
    chatUnsubscribers.forEach((unsubscribe) => unsubscribe());
    chatUnsubscribers = [];
  };

  const fail = (error: unknown): void => {
    if (disposed) return;
    console.error('Error fetching chat threads:', error);
    onError?.(errorMessageOf(error, 'Chat threads failed to load'), errorCodeOf(error));
  };

  const startBranchListeners = (registry: unknown): void => {
    if (disposed) return;
    stopChatListeners();
    const { global, branchIds: resolvedBranchIds } = resolveOrderReadScope(
      'regional_manager',
      sessionBranchIds,
      null,
      registry
    );
    const branchIds = [
      ...new Set(
        resolvedBranchIds.filter(
          (branchId): branchId is string =>
            typeof branchId === 'string' && branchId.trim().length > 0
        )
      ),
    ];
    // `global` is unreachable for this role, but never let a resolver change
    // turn a scoped read into an unfiltered all-threads listener. An EMPTY
    // scope is not "no conversations": the registry may still be pending, so
    // say so instead of presenting a verified empty hub.
    if (global || branchIds.length === 0) {
      // Fail closed (no listener) but never present this as a verified empty hub:
      // the registry may still be pending, so the page must say so.
      callback([]);
      onError?.(
        'Waiting for your branch assignment - the chat list is not loaded yet.',
        'scope_pending'
      );
      return;
    }

    const latestByBranch = new Map<string, ChatThread | null>();
    for (const branchId of branchIds) latestByBranch.set(branchId, null);

    for (const branchId of branchIds) {
      const unsubscribe = onSnapshot(
        doc(db, 'chats', `channel_${branchId}`),
        (docSnap) => {
          if (disposed) return;
          latestByBranch.set(
            branchId,
            docSnap.exists() ? sanitizeChatThread(docSnap.id, docSnap.data()) : null
          );
          const merged = new Map<string, ChatThread>();
          for (const thread of latestByBranch.values()) {
            if (thread) merged.set(thread.id, thread);
          }
          callback(sortThreadsByRecency([...merged.values()]));
        },
        fail
      );
      chatUnsubscribers.push(unsubscribe);
    }
  };

  const unsubscribeRegistry = onSnapshot(
    doc(db, 'admins', userId),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (disposed) return;
      // Cached registry data cannot prove a current assignment.
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites || !snapshot.exists()) {
        startBranchListeners(null);
        return;
      }
      startBranchListeners(snapshot.data());
    },
    fail
  );

  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribeRegistry();
    stopChatListeners();
  };
}

/**
 * The identity half of a thread document. `branchId`/`branchName` are optional
 * because a `ChatThread` handed back by the listener may omit them.
 */
type ThreadIdentity =
  | {
      type: 'direct_dm';
      title: string;
      participantIds: string[];
      participantNames: Record<string, string>;
    }
  | {
      type: 'branch_channel';
      title: string;
      branchId?: string;
      branchName?: string;
      participantIds: string[];
      participantNames: Record<string, string>;
    };

/**
 * The only thread keys the update mask admits on an existing document. A type
 * alias (not an interface) so it stays assignable to Firestore's index-
 * signature `UpdateData` without a cast.
 */
type ThreadReplyMetadata = {
  lastMessageText: string;
  lastMessageSender: string;
  lastMessageAt: Timestamp;
  updatedAt: Timestamp;
};

/**
 * The full document written on CREATE. Rules admit a create only when the
 * caller is in `participantIds`, so this shape is never built for an existing
 * document — create and update are separate paths, never a merge.
 *
 * Note on the missing-document signal: Firestore does NOT report a read (or
 * update) against a missing document as `not-found`. The rule is evaluated with
 * `resource == null`, the rule reads `resource.data`, and the operation
 * fails as `permission-denied`. The create is therefore armed by
 * `permission-denied`/`not-found`/`failed-precondition` (and numeric 7/5/9) —
 * see `isMissingDocumentRejection` — and NOT by a transient failure, which
 * could otherwise overwrite an existing thread. The create rule still decides
 * whether the write is legitimate: an existing document turns the second write
 * into an update, which the hasOnly mask denies for membership fields — the
 * correct refusal for a caller who is not a member.
 */
/**
 * Reserved role-fallback labels (mirrors `profileNameIsReserved` in
 * firestore.rules). The create rule rejects a thread when the CALLER's own
 * `participantNames` entry is one of these exact labels, so a caller whose
 * resolved name fell back to a role label is written as plain 'Staff'
 * instead. Peer/system entries are not rule-checked for reserved labels and
 * keep their role label. Message `senderName`/`lastMessageSender` are
 * unaffected: the rules admit the exact fallback there via
 * `chatSenderNameIsOwn`.
 */
const RESERVED_PARTICIPANT_LABELS = new Set([
  'support',
  'administrator',
  'staff',
  'staff member',
  'customer',
  'burgonomics support',
]);

/**
 * The exact role-fallback labels the create rule admits via
 * `chatRoleFallbackNameIsOwn` (firestore.rules): Support for a `support` admin,
 * Administrator for brand_owner/developer, Staff Member for
 * branch_owner/branch_staff/regional_manager, Customer for a plain user.
 *
 * The rewritten label MUST be the caller's OWN fallback. The old code wrote
 * plain 'Staff', which no arm admits, so a caller whose stored name resolved to
 * a fallback could not create a thread at all (the DM path swallowed the denial
 * in a console.warn).
 */
const ROLE_FALLBACK_PARTICIPANT_LABELS: Record<string, string> = {
  support: 'Support',
  brand_owner: 'Administrator',
  developer: 'Administrator',
  branch_owner: 'Staff Member',
  branch_staff: 'Staff Member',
  regional_manager: 'Staff Member',
  customer: 'Customer',
};

function isReservedParticipantLabel(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    RESERVED_PARTICIPANT_LABELS.has(value.trim().toLowerCase().replace(/\s+/g, ' '))
  );
}

/**
 * The caller's own create-time participant label: never a reserved label, but
 * always a label the create rule can prove belongs to this caller.
 */
function createSafeCallerParticipantName(value: string, role?: string | null): string {
  if (!isReservedParticipantLabel(value)) return value;
  const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
  return ROLE_FALLBACK_PARTICIPANT_LABELS[normalizedRole] ?? 'Staff Member';
}

function sanitizeParticipantNamesForCreate(
  participantNames: Record<string, string>,
  callerId: string,
  callerRole?: string | null
): Record<string, string> {
  const callerName = participantNames[callerId];
  if (callerName === undefined) return participantNames;
  const safeName = createSafeCallerParticipantName(callerName, callerRole);
  return safeName === callerName
    ? participantNames
    : { ...participantNames, [callerId]: safeName };
}

function threadCreatePayload(
  chatId: string,
  identity: ThreadIdentity,
  reply: ThreadReplyMetadata,
  callerId: string,
  callerRole?: string | null
): Record<string, unknown> {
  return {
    id: chatId,
    type: identity.type,
    title: identity.title,
    ...(identity.type === 'branch_channel'
      ? { branchId: identity.branchId ?? null, branchName: identity.branchName ?? null }
      : {}),
    participantIds: identity.participantIds,
    participantNames: sanitizeParticipantNamesForCreate(
      identity.participantNames,
      callerId,
      callerRole
    ),
    lastMessageText: reply.lastMessageText,
    lastMessageSender: reply.lastMessageSender,
    lastMessageAt: reply.lastMessageAt,
    // Room listeners order by `updatedAt` desc; a created room must carry the
    // field or the ordered query would exclude it until its first reply.
    updatedAt: reply.updatedAt,
    createdAt: reply.lastMessageAt,
  };
}

/**
 * Create-if-missing for `getOrCreate*`: the init reply metadata is written
 * ONLY when the thread is actually created. Opening an existing thread must
 * never touch `lastMessage*`/`updatedAt` — otherwise every open rewrites the
 * preview to the init text and bumps the thread to the top of the list.
 *
 * Existence is probed with a read: an existing thread returns untouched (no
 * update, no create). A missing document reads back as not-exists — or, for
 * non-brand callers, as `permission-denied` because the read rule touches
 * `resource.data` on a null resource — and ONLY that missing-document signal
 * arms the create (see `isMissingDocumentRejection`). If the document in fact
 * exists but is unreadable to this caller, the create is evaluated as an
 * update and the membership mask denies it, so nothing is overwritten.
 *
 * A transient probe failure (`unavailable`, `deadline-exceeded`, `aborted`, …)
 * is re-thrown WITHOUT creating: the document may well exist. When the probe
 * itself reported a possibly-missing document and the create is then refused,
 * the ORIGINAL probe error is re-thrown (it is the first, most informative
 * failure); membership is never merged onto an existing document.
 */
async function createThreadIfMissing(
  chatDocRef: DocumentReference,
  chatId: string,
  identity: ThreadIdentity,
  reply: ThreadReplyMetadata,
  callerId: string,
  callerRole?: string | null
): Promise<void> {
  let snapshot: Awaited<ReturnType<typeof getDoc>>;
  try {
    snapshot = await getDoc(chatDocRef);
  } catch (probeError) {
    if (!isMissingDocumentRejection(probeError)) throw probeError;
    try {
      await setDoc(
        chatDocRef,
        threadCreatePayload(chatId, identity, reply, callerId, callerRole)
      );
    } catch {
      throw probeError;
    }
    return;
  }
  if (snapshot.exists()) return;
  await setDoc(chatDocRef, threadCreatePayload(chatId, identity, reply, callerId, callerRole));
}

/**
 * A rules-legal thread can only be created with the caller in `participantIds`.
 * The missing-thread fallback runs for a room the listener has not delivered
 * yet, so the room id convention is the only identity available:
 * `dm_<a>_<b>` or `channel_<branchId>`. Anything else must surface the original
 * update failure instead of inventing an illegal document.
 */
function fallbackThreadFields(
  chatId: string,
  senderId: string,
  senderName: string,
  senderRole: UserRole
): ThreadIdentity | null {
  // The refresh/fallback path can be the FIRST write for a thread, so a
  // caller-supplied email/uid must be rejected here too, not only in the
  // getOrCreate entry points.
  const selfName = createSafeCallerParticipantName(
    resolveBoundaryName(senderName, senderRole),
    senderRole
  );
  if (chatId.startsWith('dm_')) {
    // User ids may themselves contain `_`, so the pair cannot be split on the
    // separator. The known sender is the anchor for locating the other id.
    const pair = chatId.slice('dm_'.length);
    if (senderId.length === 0) return null;
    const leading = `${senderId}_`;
    const trailing = `_${senderId}`;
    const otherId = pair.startsWith(leading)
      ? pair.slice(leading.length)
      : pair.endsWith(trailing)
        ? pair.slice(0, -trailing.length)
        : null;
    if (!otherId) return null;
    const participantIds = [...new Set([senderId, otherId])];
    // The peer is a customer in the partner DM convention. Never print a raw
    // uid as a person's name, even when the thread has not been delivered yet.
    const participantNames: Record<string, string> = {
      [senderId]: selfName,
      [otherId]: resolveChatDisplayName({ role: 'customer' }),
    };
    return {
      type: 'direct_dm',
      title: participantIds
        .map((id) => participantNames[id] ?? resolveChatDisplayName({ role: senderRole }))
        .join(' & '),
      participantIds,
      participantNames,
    };
  }

  if (chatId.startsWith('channel_')) {
    const branchId = chatId.slice('channel_'.length);
    if (branchId.length === 0) return null;
    return {
      type: 'branch_channel',
      title: `${branchId} Operations Hub`,
      branchId,
      branchName: branchId,
      participantIds: [...new Set([branchId, senderId, 'brand_hq', 'dev_team', 'support_team'])],
      participantNames: {
        [senderId]: selfName,
        [branchId]: resolveChatDisplayName({ role: 'branch_staff' }),
        brand_hq: resolveChatDisplayName({ role: 'brand_owner' }),
        dev_team: resolveChatDisplayName({ role: 'developer' }),
        support_team: resolveChatDisplayName({ role: 'support' }),
      },
    };
  }

  return null;
}

/**
 * True only for real id shapes, never for a long single-word human name such
 * as `Venkatanarasimharaju`. `-` and `_` are normalised away so hyphenated
 * uuids and prefixed ids are caught too.
 */
function looksLikeUid(value: string): boolean {
  if (/^(?:usr|uid|user|dm|channel|branch|admin|staff|cust)[_-]/i.test(value)) return true;
  // Any 8-4-4-4-12 hex uuid: v1-v5, v6/v7, nil and custom versions.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return true;
  }
  const normalized = value.replace(/[-_]/g, '');
  // Firebase UIDs are 28 chars; longer id shapes carry at least one digit.
  // A long single-word name such as `Venkatanarasimharaju` has no digit.
  return (
    /^[A-Za-z0-9]{28}$/.test(normalized) ||
    /^(?=.*[0-9])[A-Za-z0-9]{20,}$/.test(normalized)
  );
}

/**
 * Service boundary for caller-supplied display fields. A direct caller can
 * hand us an email prefix, a raw uid or whitespace instead of a stored name;
 * none of those are identities, so they resolve to the exact role label
 * before any thread field is written.
 */
function resolveBoundaryName(value: unknown, role: UserRole): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0 && !trimmed.includes('@') && !looksLikeUid(trimmed)) {
      return resolveChatDisplayName({ role, name: trimmed });
    }
  }
  return resolveChatDisplayName({ role });
}

/** A branch label is not an identity, but must still never carry an email/uid. */
function safeBranchName(branchName: string, branchId: string): string {
  const trimmed = branchName.trim();
  if (trimmed.length > 0 && !trimmed.includes('@') && !looksLikeUid(trimmed)) {
    return trimmed.slice(0, 120);
  }
  return branchId;
}

/** Both DM participant ids must be real, distinct user ids — never blank/self. */
function validateDirectDmParticipantIds(
  userA: { id: string },
  userB: { id: string }
): readonly [string, string] {
  const ids: unknown[] = [userA?.id, userB?.id];
  if (ids.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
    throw new Error('Invalid DM participant id: both participant ids must be non-empty strings');
  }
  const [a, b] = ids as [string, string];
  if (a === b) {
    throw new Error('Invalid DM participant ids: a direct DM requires two distinct participants');
  }
  return [a, b];
}

/**
 * The DM caller must be one of the two participants, verified exactly like
 * `getOrCreateBranchChannel` verifies its caller: the signed-in user record
 * (then the server-owned `admins/{uid}` registry) via
 * `resolveVerifiedUserRecord` — never a caller-asserted participant list. A
 * signed-in user opening a DM between two other people, or a caller with no
 * verified record at all, is refused before any write. With no signed-in
 * record there is no caller identity to verify: a participant's readable
 * registry document proves nothing about who is calling, so it must never
 * be guessed from the participant list.
 */
async function resolveVerifiedDmCaller(
  participantIds: readonly string[]
): Promise<VerifiedUserRecord> {
  const signedIn = await signedInUserRecord();
  const verified =
    signedIn && typeof signedIn.id === 'string' && signedIn.id.length > 0
      ? await resolveVerifiedUserRecord(signedIn.id)
      : null;
  if (!verified) {
    throw new Error(
      'permission-denied: no verified user record for the caller; cannot verify DM participant identity'
    );
  }
  if (!participantIds.includes(verified.id)) {
    throw new Error(
      `permission-denied: caller '${verified.id}' is not a participant of this direct DM; refusing to open it`
    );
  }
  return verified;
}

/**
 * Newest messages a thread subscription reads. The UI must disclose that older
 * history exists whenever this window is full.
 */
export const CHAT_MESSAGE_PAGE_LIMIT = 50;

export const chatService = {
  /**
   * Subscribe to chat threads for a user (either by participation or branch scoping)
   */
  subscribeToThreads(
    userId: string,
    userRole: UserRole,
    branchIds: string[],
    callback: (threads: ChatThread[]) => void,
    onError?: (message: string, code?: string) => void
  ): Unsubscribe {
    const chatsRef = collection(db, 'chats');

    // Regional scope resolves from the live registry, not the session copy
    // passed in by useChats; it owns several listeners and returns a composite
    // unsubscribe. Every other role keeps the single bounded listener below.
    if (userRole === 'regional_manager') {
      return subscribeToRegionalThreads(userId, branchIds, callback, onError);
    }

    // Brand Owner and Developer see all threads; Support sees threads that
    // admit the support team; Branch Owner/Staff see their own DMs.
    // Bounded AND ordered: every branch keeps its seed membership/scope
    // filter, but `orderBy('updatedAt', 'desc')` runs BEFORE `limit`, so the
    // cap returns the most recently active rooms. ChatPage discloses it when
    // the cap is hit — older rooms are simply not in the returned page.
    const q =
      userRole === 'brand_owner' || userRole === 'developer'
        ? query(chatsRef, orderBy('updatedAt', 'desc'), limit(30))
        : userRole === 'support'
          ? query(
              chatsRef,
              where('participantIds', 'array-contains', 'support_team'),
              orderBy('updatedAt', 'desc'),
              limit(30)
            )
          : query(
              chatsRef,
              where('participantIds', 'array-contains', userId),
              orderBy('updatedAt', 'desc'),
              limit(50)
            );

    return onSnapshot(
      q,
      (snapshot) => {
        const threads: ChatThread[] = snapshot.docs.map((docSnap) =>
          sanitizeChatThread(docSnap.id, docSnap.data())
        );

        callback(sortThreadsByRecency(threads));
      },
      (error) => {
        console.error('Error fetching chat threads:', error);
        // Listener death is an error, never an empty list: keep existing
        // data on screen and let the caller render the failure. The SDK code
        // travels with the message so callers can treat a denial as a denial
        // even when the message is opaque or localised.
        onError?.(errorMessageOf(error, 'Chat threads failed to load'), errorCodeOf(error));
      }
    );
  },

  /**
   * Subscribe to real-time messages of a specific chat thread
   */
  subscribeToMessages(
    chatId: string,
    callback: (messages: ChatMessage[]) => void,
    onError?: (message: string, code?: string) => void
  ): Unsubscribe {
    const messagesRef = collection(db, 'chats', chatId, 'messages');
    // Latest 50 only: the old code subscribed to the thread's ENTIRE history
    // and re-downloaded it on every new message. Descending + reverse keeps
    // the UI's oldest-first order. ("Load older" pagination: follow-up.)
    const q = query(messagesRef, orderBy('createdAt', 'desc'), limit(CHAT_MESSAGE_PAGE_LIMIT));

    return onSnapshot(
      q,
      (snapshot) => {
        const messages: ChatMessage[] = snapshot.docs.map((docSnap) =>
          sanitizeChatMessage(docSnap.id, docSnap.data(), chatId)
        );
        messages.reverse();
        callback(messages);
      },
      (error) => {
        console.error(`Error fetching messages for chat ${chatId}:`, error);
        // Listener death is an error, never an empty list. The SDK code is
        // forwarded unchanged alongside the message.
        onError?.(errorMessageOf(error, 'Messages failed to load'), errorCodeOf(error));
      }
    );
  },

  /**
   * Send a message to a chat thread and update thread metadata
   */
  async sendMessage(params: SendMessageParams): Promise<string> {
    // The role is resolved from the verified signed-in user record — the
    // caller-supplied `senderRole` is never read, so a forged role cannot be
    // written. No verified record means no send (fail closed).
    const verifiedSender = await resolveVerifiedUserRecord(params.senderId);
    if (!verifiedSender) {
      throw new Error(
        'permission-denied: no verified user record for the sender; refusing to trust caller-supplied senderRole'
      );
    }
    const senderRole = verifiedSender.role;
    const now = Timestamp.now();
    const chatDocRef = doc(db, 'chats', params.chatId);
    // One boundary-resolved value feeds BOTH the thread reply metadata and
    // the message. Empty, email/uid-shaped or malformed values degrade to the
    // exact role label, never free text.
    const senderName = resolveBoundaryName(params.senderName, senderRole);
    const reply: ThreadReplyMetadata = {
      lastMessageText: params.text,
      lastMessageSender: senderName,
      lastMessageAt: now,
      updatedAt: now,
    };

    // Thread metadata lands FIRST, the message only after it commits. The
    // old message-first order delivered the message and then reported
    // failure when the thread update rejected, so a retry duplicated the
    // message. Thread-first inverts that: a failed update/create rejects
    // before anything is delivered and the caller can safely retry. The
    // trade-off is accepted deliberately — if the message write then fails,
    // the thread preview is ahead of delivery (roll-forward), which a retry
    // repairs, unlike a silently duplicated message.
    //
    // ALWAYS the narrow reply update on an existing thread. Membership and
    // identity are frozen there, so any create-shaped field
    // (type/title/branchId/participantIds) in an update is denied — the old
    // `setDoc({ merge: true })` carried exactly those and could never reply
    // to a live thread.
    try {
      await updateDoc(chatDocRef, reply);
    } catch (updateError) {
      // Only a missing-document signal may arm the create. A transient failure
      // (unavailable/deadline/aborted) or an unknown error is re-thrown before
      // any message is written: the thread may exist, and an unmerged setDoc
      // would overwrite it.
      if (!isMissingDocumentRejection(updateError)) throw updateError;
      // `threadInfo` is the listener's view of the thread; otherwise the room
      // id convention is the only identity available, and an unusable id
      // surfaces the original failure.
      const identity: ThreadIdentity | null =
        params.threadInfo ??
        fallbackThreadFields(params.chatId, params.senderId, senderName, senderRole);
      if (!identity) throw updateError;
      try {
        await setDoc(
          chatDocRef,
          threadCreatePayload(params.chatId, identity, reply, params.senderId, senderRole)
        );
      } catch {
        // The create is also refused (an existing thread denies membership
        // fields): report the update's error, the real cause.
        throw updateError;
      }
    }

    const messagesRef = collection(db, 'chats', params.chatId, 'messages');
    const newMsg = await addDoc(messagesRef, {
      chatId: params.chatId,
      senderId: params.senderId,
      senderName,
      senderRole,
      text: params.text,
      imageUrl: params.imageUrl || null,
      orderReference: params.orderReference || null,
      ticketReference: params.ticketReference || null,
      createdAt: now,
      readBy: [params.senderId],
    });

    return newMsg.id;
  },

  /**
   * Create or fetch a branch-level group chat channel
   */
  async getOrCreateBranchChannel(
    branchId: string,
    branchName: string,
    currentUser: { id: string; name: string; role?: UserRole; branchIds?: string[] }
  ): Promise<string> {
    // Verify assignment BEFORE any write: the caller's role + branches come
    // from the verified user record (signed-in profile, then the server-owned
    // `admins/{uid}` registry), never from caller input. A caller-supplied
    // `role`/`branchIds` on `currentUser` is never a fallback identity: with
    // no verified record the call fails closed below instead of trusting it.
    const verifiedCaller = await resolveVerifiedUserRecord(currentUser.id);
    if (!verifiedCaller) {
      throw new Error(
        'permission-denied: no verified user record for the caller; cannot verify branch assignment'
      );
    }
    const assignedBranchIds = resolveScopedBranchIds(
      { role: verifiedCaller.role, branchIds: verifiedCaller.branchIds },
      branchId
    );
    if (!assignedBranchIds.includes(branchId)) {
      throw new Error(
        `permission-denied: caller is not assigned to branch '${branchId}'; refusing to open its channel`
      );
    }
    const chatId = `channel_${branchId}`;
    const chatDocRef = doc(db, 'chats', chatId);
    const now = Timestamp.now();
    const currentUserName = createSafeCallerParticipantName(
      resolveBoundaryName(currentUser.name, verifiedCaller.role),
      verifiedCaller.role
    );
    const branchLabel = safeBranchName(branchName, branchId);

    await createThreadIfMissing(
      chatDocRef,
      chatId,
      {
        type: 'branch_channel',
        title: `${branchLabel} Operations Hub`,
        branchId,
        branchName: branchLabel,
        participantIds: [branchId, currentUser.id, 'brand_hq', 'dev_team', 'support_team'],
        participantNames: {
          [currentUser.id]: currentUserName,
          [branchId]: branchLabel,
          brand_hq: resolveChatDisplayName({ role: 'brand_owner' }),
          dev_team: resolveChatDisplayName({ role: 'developer' }),
          support_team: resolveChatDisplayName({ role: 'support' }),
        },
      },
      {
        lastMessageText: 'Operational channel initialized',
        lastMessageSender: 'System',
        lastMessageAt: now,
        updatedAt: now,
      },
      currentUser.id,
      verifiedCaller.role
    );

    return chatId;
  },

  /**
   * Create or fetch a 1:1 Direct DM channel between two users
   */
  async getOrCreateDirectDm(
    userA: { id: string; name: string; role?: UserRole },
    userB: { id: string; name: string; role?: UserRole }
  ): Promise<string> {
    // Validate the participant pair, then verify the caller is one of them
    // against the resolved user record — BEFORE any thread read or write.
    const participantIds = validateDirectDmParticipantIds(userA, userB);
    const verifiedCaller = await resolveVerifiedDmCaller(participantIds);
    const sortedIds = [userA.id, userB.id].sort();
    const chatId = `dm_${sortedIds[0]}_${sortedIds[1]}`;
    const chatDocRef = doc(db, 'chats', chatId);
    const now = Timestamp.now();
    // The initiator is a staff operator by default; the peer is a customer
    // unless the caller supplies a role. Neither default is ever written when
    // a valid stored name is supplied. Only the CALLER's entry is made
    // create-safe (a reserved role label there is rejected by the create
    // rule); the peer label is rule-legal as resolved.
    const resolvedNameA = resolveBoundaryName(userA.name, userA.role ?? 'branch_staff');
    const resolvedNameB = resolveBoundaryName(userB.name, userB.role ?? 'customer');
    const callerRole = verifiedCaller.role;
    const nameA =
      verifiedCaller.id === userA.id
        ? createSafeCallerParticipantName(resolvedNameA, callerRole ?? userA.role)
        : resolvedNameA;
    const nameB =
      verifiedCaller.id === userB.id
        ? createSafeCallerParticipantName(resolvedNameB, callerRole ?? userB.role)
        : resolvedNameB;
    // The DM preview sender is the CALLER's own resolved name, never
    // 'System': the rules pin a DM preview to the caller (a System preview is
    // a channel-create seed only), so a spoofed inbox row cannot be minted.
    const callerName = verifiedCaller.id === userA.id ? resolvedNameA : resolvedNameB;

    await createThreadIfMissing(
      chatDocRef,
      chatId,
      {
        type: 'direct_dm',
        title: `${nameA} & ${nameB}`,
        participantIds: [userA.id, userB.id],
        participantNames: {
          [userA.id]: nameA,
          [userB.id]: nameB,
        },
      },
      {
        lastMessageText: 'Direct conversation initialized',
        lastMessageSender: callerName,
        lastMessageAt: now,
        updatedAt: now,
      },
      verifiedCaller.id,
      verifiedCaller.role
    );

    return chatId;
  },
};
