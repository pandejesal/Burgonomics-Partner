import { describe, it, expect } from 'vitest';
import { branchSaveFailureCopy } from './BranchSettingsModal';
import { annotateBranchSaveError } from '@/features/stores/services/storeOperatingStatus';

/**
 * LOW — partial save with no error.
 *
 * `handleSaveBranchSettings` moves the customer gate first and patches the
 * branch second. When the gate lands and the patch throws, the outlet really
 * moved — the toast must say so instead of hanging silently.
 */
describe('branch settings partial save', () => {
  it('gate-applied failure names the applied gate state', () => {
    const err = annotateBranchSaveError(new Error('POS patch refused: permission-denied'), {
      gateApplied: true,
      gateStatus: 'closed',
    });
    expect(err.message).toMatch(/WAS applied/i);
    expect(err.message).toMatch(/close/i);
    expect(err.message).toContain('POS patch refused');
  });

  it('gate failure untouched: nothing is claimed to have landed', () => {
    const original = new Error('gate refused: server 500');
    const err = annotateBranchSaveError(original, { gateApplied: false });
    expect(err).toBe(original);
  });

  it('modal copy: partial failure says the gate moved; total failure says nothing did', () => {
    const partial = branchSaveFailureCopy(
      new Error('Outlet close WAS applied; settings were not saved — POS patch refused')
    );
    expect(partial.title).toMatch(/NOT fully saved/i);
    expect(partial.description).toMatch(/WAS applied/i);

    const total = branchSaveFailureCopy(new Error('gate refused: server 500'));
    expect(total.title).toMatch(/nothing was applied/i);
    expect(total.description).toContain('gate refused');
  });
});
