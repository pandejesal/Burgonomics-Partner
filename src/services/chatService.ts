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
  type Unsubscribe,
} from 'firebase/firestore';
import type { ChatMessage, ChatThread, UserRole } from '@/types';

export interface SendMessageParams {
  chatId: string;
  senderId: string;
  senderName: string;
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

type FallbackThreadFields =
  | {
      type: 'direct_dm';
      title: string;
      participantIds: string[];
      participantNames: Record<string, string>;
    }
  | {
      type: 'branch_channel';
      title: string;
      branchId: string;
      branchName: string;
      participantIds: string[];
      participantNames: Record<string, string>;
    };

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
  senderName: string
): FallbackThreadFields | null {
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
    const participantNames: Record<string, string> = { [senderId]: senderName || senderId };
    if (!(otherId in participantNames)) participantNames[otherId] = otherId;
    return {
      type: 'direct_dm',
      title: participantIds.map((id) => participantNames[id] ?? id).join(' & '),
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
        [senderId]: senderName || senderId,
        [branchId]: branchId,
        brand_hq: 'Brand HQ',
        dev_team: 'Developer Team',
        support_team: 'Support Team',
      },
    };
  }

  return null;
}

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

    // Brand Owner and Developer see all threads; Support sees threads that
    // admit the support team; Branch Owner/Staff see their own DMs.
    // Bounded: the old code subscribed with no limit (and client-sorted) —
    // history grew the listener, bandwidth, and bill without bound. Scoped
    // roles keep client-side sort deliberately: array-contains + orderBy on
    // another field needs a composite index that is not deployed, and a
    // missing index fails the listener to empty (worse than sorting 50).
    const q =
      userRole === 'brand_owner' || userRole === 'developer'
        ? query(chatsRef, orderBy('lastMessageAt', 'desc'), limit(30))
        : userRole === 'support'
          ? query(chatsRef, where('participantIds', 'array-contains', 'support_team'), limit(30))
          : query(chatsRef, where('participantIds', 'array-contains', userId), limit(50));

    return onSnapshot(
      q,
      (snapshot) => {
        const threads: ChatThread[] = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        })) as ChatThread[];

        // Client-side sort by most recent message or creation timestamp
        threads.sort((a, b) => {
          const timeA = a.lastMessageAt?.toMillis?.() || a.createdAt?.toMillis?.() || 0;
          const timeB = b.lastMessageAt?.toMillis?.() || b.createdAt?.toMillis?.() || 0;
          return timeB - timeA;
        });

        callback(threads);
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
    const q = query(messagesRef, orderBy('createdAt', 'desc'), limit(50));

    return onSnapshot(
      q,
      (snapshot) => {
        const messages: ChatMessage[] = snapshot.docs
          .map((docSnap) => ({
            id: docSnap.id,
            ...docSnap.data(),
          })) as ChatMessage[];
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
    const now = Timestamp.now();
    const chatDocRef = doc(db, 'chats', params.chatId);

    // If thread info is provided and doc might not exist, ensure the parent thread is created
    if (params.threadInfo) {
      await setDoc(
        chatDocRef,
        {
          type: params.threadInfo.type,
          title: params.threadInfo.title,
          branchId: params.threadInfo.branchId || null,
          branchName: params.threadInfo.branchName || null,
          participantIds: params.threadInfo.participantIds,
          participantNames: params.threadInfo.participantNames,
          lastMessageText: params.text,
          lastMessageSender: params.senderName,
          lastMessageAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
    } else {
      await updateDoc(chatDocRef, {
        lastMessageText: params.text,
        lastMessageSender: params.senderName,
        lastMessageAt: now,
        updatedAt: now,
      }).catch(async (updateError: unknown) => {
        // Fallback create for a room whose thread the listener has not
        // delivered yet. Rules only admit a create stamped with the caller's
        // membership; a thread id that cannot yield that shape is refused and
        // the original failure is surfaced instead of swallowed.
        const fields = fallbackThreadFields(params.chatId, params.senderId, params.senderName);
        if (!fields) throw updateError;
        await setDoc(chatDocRef, {
          id: params.chatId,
          ...fields,
          lastMessageText: params.text,
          lastMessageSender: params.senderName,
          lastMessageAt: now,
          createdAt: now,
        });
      });
    }

    // Add message to messages subcollection
    const messagesRef = collection(db, 'chats', params.chatId, 'messages');
    const newMsg = await addDoc(messagesRef, {
      chatId: params.chatId,
      senderId: params.senderId,
      senderName: params.senderName,
      senderRole: params.senderRole,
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
    currentUser: { id: string; name: string }
  ): Promise<string> {
    const chatId = `channel_${branchId}`;
    const chatDocRef = doc(db, 'chats', chatId);

    const now = Timestamp.now();
    const existing = await getDoc(chatDocRef);
    if (existing.exists()) {
      // Rules freeze membership/identity and `createdAt` on an existing
      // thread: only reply metadata may be refreshed.
      await updateDoc(chatDocRef, {
        lastMessageText: 'Operational channel initialized',
        lastMessageSender: 'System',
        lastMessageAt: now,
        updatedAt: now,
      });
      return chatId;
    }

    await setDoc(chatDocRef, {
      id: chatId,
      type: 'branch_channel',
      title: `${branchName} Operations Hub`,
      branchId,
      branchName,
      participantIds: [branchId, currentUser.id, 'brand_hq', 'dev_team', 'support_team'],
      participantNames: {
        [currentUser.id]: currentUser.name,
        [branchId]: branchName,
        brand_hq: 'Brand HQ',
        dev_team: 'Developer Team',
        support_team: 'Support Team',
      },
      lastMessageText: 'Operational channel initialized',
      lastMessageSender: 'System',
      lastMessageAt: now,
      createdAt: now,
    });

    return chatId;
  },

  /**
   * Create or fetch a 1:1 Direct DM channel between two users
   */
  async getOrCreateDirectDm(
    userA: { id: string; name: string },
    userB: { id: string; name: string }
  ): Promise<string> {
    const sortedIds = [userA.id, userB.id].sort();
    const chatId = `dm_${sortedIds[0]}_${sortedIds[1]}`;
    const chatDocRef = doc(db, 'chats', chatId);
    const now = Timestamp.now();
    const existing = await getDoc(chatDocRef);
    if (existing.exists()) {
      // Rules freeze membership/identity and `createdAt` on an existing
      // thread: only reply metadata may be refreshed.
      await updateDoc(chatDocRef, {
        lastMessageText: 'Direct conversation initialized',
        lastMessageSender: 'System',
        lastMessageAt: now,
        updatedAt: now,
      });
      return chatId;
    }

    await setDoc(chatDocRef, {
      id: chatId,
      type: 'direct_dm',
      title: `${userA.name} & ${userB.name}`,
      participantIds: [userA.id, userB.id],
      participantNames: {
        [userA.id]: userA.name,
        [userB.id]: userB.name,
      },
      lastMessageText: 'Direct conversation initialized',
      lastMessageSender: 'System',
      lastMessageAt: now,
      createdAt: now,
    });

    return chatId;
  },
};
