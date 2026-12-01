/**
 * F21 — the ticket reply path has NO client-side timeline fallback.
 *
 * The old fallback appended `message_added` to the ticket document's `timeline`
 * array whenever the server route failed. It re-derived `actorRole` from the
 * session store (still a client assertion, still spoofable in the sense that
 * nothing the server verifies backs it), skipped notifications, and for
 * support/regional_manager attempted a write the rules deny — turning one
 * failure into two, the second of them a permission error.
 *
 * The contract now: a rejected send stays rejected, nothing is written to either
 * collection, and the caller is told the draft is kept.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const state = vi.hoisted(() => ({
  role: 'support' as string,
  updateDoc: vi.fn(async (_ref: unknown, _data: unknown) => undefined),
  setDoc: vi.fn(async (_ref: unknown, _data: unknown, _opts?: unknown) => undefined),
  sendTicketMessage: vi.fn(async (_payload: unknown) => {
    throw new Error('permission-denied');
  }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: null, isLoading: false, error: null }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: (options: any) => ({
    mutateAsync: (vars: any) => options.mutationFn(vars),
    isPending: false,
  }),
}));
vi.mock('@/config/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, path: string, id: string) => ({ path, id }),
  getDoc: vi.fn(async () => ({ exists: () => false })),
  updateDoc: state.updateDoc,
  setDoc: state.setDoc,
  collection: (_db: unknown, path: string) => ({ path }),
  arrayUnion: (value: unknown) => value,
  Timestamp: { now: () => ({}) },
}));
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: { sendTicketMessage: state.sendTicketMessage },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign(() => ({ user: { role: state.role } }), {
    getState: () => ({ user: { role: state.role } }),
  }),
}));

import { canWriteTicketTimelineDirectly } from '@/core/auth/routePolicy';
import { useTicket } from '@/hooks/useTicket';

const DRAFT_KEPT = /draft is kept/i;

beforeEach(() => {
  state.role = 'support';
  state.updateDoc.mockClear();
  state.setDoc.mockClear();
  state.sendTicketMessage.mockClear();
});

describe('useTicket.addMessage — no direct-timeline fallback, for any role', () => {
  it('still documents which roles the RULES would admit a direct write for', () => {
    // The capability predicate stays pinned even though nothing exercises it:
    // if a future path reintroduces a direct write, it must not offer it to
    // support/regional_manager.
    expect(canWriteTicketTimelineDirectly('brand_owner')).toBe(true);
    expect(canWriteTicketTimelineDirectly('developer')).toBe(true);
    expect(canWriteTicketTimelineDirectly('branch_owner')).toBe(true);
    expect(canWriteTicketTimelineDirectly('branch_staff')).toBe(true);
    expect(canWriteTicketTimelineDirectly('support')).toBe(false);
    expect(canWriteTicketTimelineDirectly('regional_manager')).toBe(false);
  });

  for (const role of ['support', 'regional_manager', 'branch_staff', 'branch_owner']) {
    it(`rejects instead of writing a timeline entry when the server fails (${role})`, async () => {
      state.role = role;
      const { addMessage } = useTicket('tkt_1');

      await expect(
        addMessage.mutateAsync({ text: 'typed reply', authorName: 'Someone' })
      ).rejects.toThrow(DRAFT_KEPT);

      expect(state.sendTicketMessage).toHaveBeenCalledTimes(1);
      // Neither collection may receive a client-authored timeline entry.
      expect(state.updateDoc).not.toHaveBeenCalled();
      expect(state.setDoc).not.toHaveBeenCalled();
    });
  }

  it('keeps the server failure as the cause instead of swallowing it', async () => {
    const { addMessage } = useTicket('tkt_1');

    await expect(
      addMessage.mutateAsync({ text: 'typed reply', authorName: 'Support' })
    ).rejects.toMatchObject({
      message: expect.stringMatching(DRAFT_KEPT),
      cause: expect.objectContaining({ message: 'permission-denied' }),
    });
  });

  it('returns the server result untouched when the send succeeds', async () => {
    const serverEvent = { action: 'message_added', message: 'typed reply', actorRole: 'support' };
    state.sendTicketMessage.mockResolvedValueOnce(serverEvent);
    const { addMessage } = useTicket('tkt_1');

    await expect(
      addMessage.mutateAsync({ text: 'typed reply', authorName: 'Support' })
    ).resolves.toEqual(serverEvent);
    expect(state.updateDoc).not.toHaveBeenCalled();
    expect(state.setDoc).not.toHaveBeenCalled();
  });
});

describe('the ticket screen keeps the typed draft when a send rejects', () => {
  it('clears the draft only after the send resolves', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/pages/TicketDetailPage.tsx'),
      'utf8'
    );
    const handlerStart = source.indexOf('const handleSendReply = async () => {');
    expect(handlerStart).toBeGreaterThan(-1);
    const handler = source.slice(handlerStart, handlerStart + 700);

    const awaitSend = handler.indexOf('await addMessage.mutateAsync(');
    const clearDraft = handler.indexOf("setReplyText('')");
    const rejection = handler.indexOf('catch (err)');

    expect(awaitSend).toBeGreaterThan(-1);
    expect(clearDraft).toBeGreaterThan(awaitSend);
    // The clear sits inside `try`, AFTER the await: a rejection skips it.
    expect(clearDraft).toBeLessThan(rejection);
  });
});

