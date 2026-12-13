import { describe, it, expect } from 'vitest';
import {
  CategoryToggleWriteError,
  categoryToggleFailureCopy,
  staleRetryToastCopy,
} from './useBranchMenu';

describe('staleRetryToastCopy (server-error must not claim the row dropped)', () => {
  it('warns that the row survived when the server clear failed', () => {
    const copy = staleRetryToastCopy('server-error');
    expect(copy.variant).toBe('warning');
    expect(copy.title).not.toContain('row dropped');
    expect(copy.title).toContain('NOT cleared on the server');
    expect(copy.description).toContain('Nothing was pushed to Petpooja');
    expect(copy.description).toContain('may still list this row');
  });

  it('keeps the dropped copy when the clear succeeded', () => {
    for (const cleared of ['server', 'device'] as const) {
      const copy = staleRetryToastCopy(cleared);
      expect(copy.variant).toBe('info');
      expect(copy.title).toContain('POS sync row dropped');
    }
  });
});

describe('categoryToggleFailureCopy (sequential batches are not atomic)', () => {
  it('reports earlier committed chunks instead of claiming nothing changed', () => {
    const err = new CategoryToggleWriteError('batch 3 rejected', 800, 900, new Error('denied'));
    const copy = categoryToggleFailureCopy(err);
    expect(copy.title).toContain('some items were changed');
    expect(copy.title).not.toContain('no items were changed');
    expect(copy.description).toContain('800 of 900 items were already updated');
    expect(copy.description).toContain('menu has been refreshed');
    expect(copy.description).toContain('batch 3 rejected');
  });

  it('only claims nothing changed when zero items were tracked as committed', () => {
    const copy = categoryToggleFailureCopy(
      new CategoryToggleWriteError('first batch rejected', 0, 900),
    );
    expect(copy.title).toContain('no items were changed');
    expect(copy.description).toBe('first batch rejected');
  });

  it('says items MAY have changed for untracked failures', () => {
    const copy = categoryToggleFailureCopy(new Error('network lost'));
    expect(copy.title).toContain('some items may have been changed');
    expect(copy.title).not.toContain('no items were changed');
    expect(copy.description).toContain('may already have been updated');
    expect(copy.description).toContain('menu has been refreshed');
    expect(copy.description).toContain('network lost');
  });

  it('falls back honestly for non-Error failures', () => {
    const copy = categoryToggleFailureCopy('boom');
    expect(copy.title).toContain('some items may have been changed');
    expect(copy.description).toContain('Firestore batch write failed.');
  });

  it('CategoryToggleWriteError carries counts and cause', () => {
    const cause = new Error('denied');
    const err = new CategoryToggleWriteError('write failed', 400, 401, cause);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('CategoryToggleWriteError');
    expect(err.committedItems).toBe(400);
    expect(err.totalItems).toBe(401);
    expect(err.cause).toBe(cause);
  });
});
