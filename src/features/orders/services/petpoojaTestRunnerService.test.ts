import { describe, it, expect, vi, beforeEach } from 'vitest';
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';
import {
  PETPOOJA_TEST_SCENARIOS,
  canRunPetpoojaTestRunner,
  defaultTestScenarioRunner,
  formatPetpoojaIdsForCopy,
  initialTestResults,
  petpoojaCopyListLines,
  runnablePetpoojaTestScenarios,
  runAllPetpoojaTestScenarios,
} from './petpoojaTestRunnerService';

// The live Functions contract (functions/src/modules/petpooja/testRunner.ts)
// answers { success:true, petpoojaOrderId: string|null, petpoojaOrderIdReturned }.
// `petpoojaOrderId:null` means the POS ACCEPTED the relay without returning an
// id — Petpooja's save_order does this in the real sandbox. Mock the API module
// so the default runner (not an injected stub) is under test.
vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    runPetpoojaTestScenario: vi.fn(),
  },
}));

const runPetpoojaTestScenarioMock = vi.mocked(
  partnerFunctionsApi.runPetpoojaTestScenario,
);

beforeEach(() => {
  runPetpoojaTestScenarioMock.mockReset();
});

describe('Petpooja test runner service', () => {
  it('defines exactly 5 test scenarios', () => {
    expect(PETPOOJA_TEST_SCENARIOS).toHaveLength(5);
    const ids = PETPOOJA_TEST_SCENARIOS.map((s) => s.id);
    expect(new Set(ids).size).toBe(5);
  });

  it('starts runnable scenarios at Pending and the refused cancel scenario at Unavailable', () => {
    const results = initialTestResults();
    expect(results).toHaveLength(5);
    const runnable = results.filter((r) => r.scenarioId !== 'cancel-refund-sync');
    expect(runnable.every((r) => r.status === 'Pending')).toBe(true);
    const cancel = results.find((r) => r.scenarioId === 'cancel-refund-sync');
    expect(cancel?.status).toBe('Unavailable');
    expect(cancel?.error).toMatch(/409|no safe cancel relay/i);
    expect(results.every((r) => r.petpoojaOrderId === null)).toBe(true);
    expect(runnablePetpoojaTestScenarios()).toHaveLength(4);
    expect(
      PETPOOJA_TEST_SCENARIOS.find((s) => s.id === 'cancel-refund-sync')?.unavailable,
    ).toBe(true);
  });

  it('gates the DEV button to server roles (never branch_staff)', () => {
    expect(canRunPetpoojaTestRunner('branch_owner')).toBe(true);
    expect(canRunPetpoojaTestRunner('brand_owner')).toBe(true);
    expect(canRunPetpoojaTestRunner('developer')).toBe(true);
    expect(canRunPetpoojaTestRunner('branch_staff')).toBe(false);
    expect(canRunPetpoojaTestRunner('support')).toBe(false);
    expect(canRunPetpoojaTestRunner(undefined)).toBe(false);
    expect(canRunPetpoojaTestRunner(null)).toBe(false);
  });

  it('relays Pending -> Relaying -> Fulfilled and collects Petpooja Order IDs', async () => {
    const seen: string[][] = [];
    const runner = vi.fn(async (scenarioId: string) => ({
      petpoojaOrderId: `PP-TEST-${scenarioId.toUpperCase().slice(0, 4)}`,
    }));

    const finalResults = await runAllPetpoojaTestScenarios({
      runner,
      onUpdate: (next) => seen.push(next.map((r) => r.status)),
    });

    // 4 runnable relays; the refused cancel scenario is carried as
    // Unavailable and the runner is never invoked for it.
    expect(runner).toHaveBeenCalledTimes(4);
    expect(runner.mock.calls.map((c) => c[0])).not.toContain('cancel-refund-sync');
    const runnable = finalResults.filter((r) => r.status !== 'Unavailable');
    expect(runnable.every((r) => r.status === 'Fulfilled')).toBe(true);
    expect(runnable.every((r) => !!r.petpoojaOrderId)).toBe(true);
    // Lifecycle observed live: every scenario passed through Relaying.
    const flat = seen.flat();
    expect(flat).toContain('Relaying');
    expect(flat).toContain('Fulfilled');
  });

  it('marks relay failures as Failed without dropping the remaining scenarios', async () => {
    const runner = vi.fn(async (scenarioId: string) => {
      if (scenarioId === PETPOOJA_TEST_SCENARIOS[1].id) throw new Error('POS timeout');
      return { petpoojaOrderId: `PP-TEST-${scenarioId}` };
    });

    const finalResults = await runAllPetpoojaTestScenarios({ runner });

    expect(finalResults[1].status).toBe('Failed');
    expect(finalResults[1].error).toContain('POS timeout');
    expect(finalResults.filter((r) => r.status === 'Fulfilled')).toHaveLength(3);
  });

  it('formats fulfilled IDs as copy-ready lines for the support email', async () => {
    const runner = vi.fn(async (scenarioId: string) => ({
      petpoojaOrderId: `PP-TEST-${scenarioId}`,
    }));
    const finalResults = await runAllPetpoojaTestScenarios({ runner });

    const text = formatPetpoojaIdsForCopy(finalResults);
    const lines = text.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain(PETPOOJA_TEST_SCENARIOS[0].id);
    expect(lines[0]).toContain('PP-TEST-');
  });

  it('formats an empty string when nothing fulfilled yet', () => {
    expect(formatPetpoojaIdsForCopy(initialTestResults())).toBe('');
  });
});

describe('defaultTestScenarioRunner — POS-accepted-without-id honesty contract', () => {
  it('returns the id when the POS returns one', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      scenarioId: 'dinein-basic-kot',
      petpoojaOrderId: 'PP-123',
    } as never);
    await expect(defaultTestScenarioRunner('dinein-basic-kot')).resolves.toEqual({
      petpoojaOrderId: 'PP-123',
      clientOrderRef: null,
      simulated: false,
    });
  });

  it('does NOT throw on the documented accepted-without-id response (petpoojaOrderId null)', async () => {
    // Real sandbox norm: /petpooja/testRunner answers success:true with
    // petpoojaOrderId:null (POS registered the order, returned no id).
    // Reporting this as a failure is a false negative — the old code threw.
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      scenarioId: 'dinein-basic-kot',
      petpoojaOrderId: null,
      petpoojaOrderIdReturned: false,
    } as never);
    await expect(defaultTestScenarioRunner('dinein-basic-kot')).resolves.toEqual({
      petpoojaOrderId: null,
      clientOrderRef: null,
      simulated: false,
    });
  });

  it('does NOT throw when the legacy field is simply absent but success is true', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      scenarioId: 'delivery-gst-fee',
    } as never);
    await expect(defaultTestScenarioRunner('delivery-gst-fee')).resolves.toEqual({
      petpoojaOrderId: null,
      clientOrderRef: null,
      simulated: false,
    });
  });

  it('still throws when the relay is reported as not accepted (success !== true)', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: false,
      scenarioId: 'cancel-refund-sync',
    } as never);
    await expect(defaultTestScenarioRunner('cancel-refund-sync')).rejects.toThrow(
      /did not accept/i,
    );
  });

  it('truthy numeric/string success spellings count as acceptance', async () => {
    // Mirrors the server's own accepted set (success "1" | 1 | true | status "success").
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: '1',
      scenarioId: 'delivery-gst-fee',
    } as never);
    await expect(defaultTestScenarioRunner('delivery-gst-fee')).resolves.toEqual({
      petpoojaOrderId: null,
      clientOrderRef: null,
      simulated: false,
    });
  });

  it('an id present on a body without success is accepted with that id', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      petpoojaOrderId: 'PP-9',
    } as never);
    await expect(defaultTestScenarioRunner('dinein-basic-kot')).resolves.toEqual({
      petpoojaOrderId: 'PP-9',
      clientOrderRef: null,
      simulated: false,
    });
  });

  it('a whitespace-only client reference from the server normalises like the id', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      petpoojaOrderId: null,
      clientOrderID: '  pp_test_dinein-basic-kot_12  ',
    } as never);
    await expect(defaultTestScenarioRunner('dinein-basic-kot')).resolves.toEqual({
      petpoojaOrderId: null,
      clientOrderRef: 'pp_test_dinein-basic-kot_12',
      simulated: false,
    });
  });

  it('petpoojaCopyListLines returns the same strings the copy text joins', async () => {
    const runner = vi.fn(async (scenarioId: string) => ({
      petpoojaOrderId: null,
      clientOrderRef: `pp_ref_${scenarioId}`,
    }));
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    expect(petpoojaCopyListLines(finalResults).join('\n')).toBe(
      formatPetpoojaIdsForCopy(finalResults),
    );
    expect(petpoojaCopyListLines(finalResults)).toHaveLength(4);
  });

  it('a whitespace-only id is treated as no id, not as a present id', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      petpoojaOrderId: '   ',
    } as never);
    await expect(defaultTestScenarioRunner('bulk-party-order')).resolves.toEqual({
      petpoojaOrderId: null,
      clientOrderRef: null,
      simulated: false,
    });
  });

  it('an explicit refusal throws even if the body carries an id string', async () => {
    // Acceptance is the server's say — an id on a success:false body is ignored.
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: false,
      scenarioId: 'cancel-refund-sync',
      petpoojaOrderId: 'PP-suspicious',
    } as never);
    await expect(defaultTestScenarioRunner('cancel-refund-sync')).rejects.toThrow(
      /did not accept/i,
    );
  });

  it('refusal spellings success 0 / "0" still throw even with an id', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: 0,
      petpoojaOrderId: 'PP-suspicious',
    } as never);
    await expect(defaultTestScenarioRunner('cancel-refund-sync')).rejects.toThrow(
      /did not accept/i,
    );
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: '0',
    } as never);
    await expect(defaultTestScenarioRunner('cancel-refund-sync')).rejects.toThrow(
      /did not accept/i,
    );
  });

  it('still throws on an empty/unexpected body (fail-closed)', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce(null as never);
    await expect(defaultTestScenarioRunner('bulk-party-order')).rejects.toThrow(/no response|failed/i);
  });

  it('still throws when the API transport rejects', async () => {
    runPetpoojaTestScenarioMock.mockRejectedValueOnce(new Error('HTTP 502 from /petpooja/testRunner'));
    await expect(defaultTestScenarioRunner('bulk-party-order')).rejects.toThrow(
      'HTTP 502 from /petpooja/testRunner',
    );
  });

  it('runAllPetpoojaTestScenarios marks an accepted-no-id relay Fulfilled with a null id', async () => {
    const runner = vi.fn(async () => ({ petpoojaOrderId: null }));
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    expect(
      finalResults.filter((r) => r.status !== 'Unavailable').every((r) => r.status === 'Fulfilled'),
    ).toBe(true);
    expect(finalResults.every((r) => r.petpoojaOrderId === null)).toBe(true);
    // The copy-ready support list must not invent or include a null id.
    expect(formatPetpoojaIdsForCopy(finalResults)).toBe('');
  });

  it('runAllPetpoojaTestScenarios keeps mixing real ids and accepted-no-id outcomes', async () => {
    const runner = vi.fn(async (scenarioId: string) =>
      scenarioId === PETPOOJA_TEST_SCENARIOS[0].id
        ? { petpoojaOrderId: 'PP-1' }
        : { petpoojaOrderId: null },
    );
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    expect(finalResults[0].petpoojaOrderId).toBe('PP-1');
    expect(finalResults[1].status).toBe('Fulfilled');
    expect(finalResults[1].petpoojaOrderId).toBeNull();
    expect(formatPetpoojaIdsForCopy(finalResults)).toBe(
      `${PETPOOJA_TEST_SCENARIOS[0].id}: POS order id PP-1`,
    );
  });

  it('accepted-no-id relays echo OUR client reference in the support copy list', async () => {
    // The vendor's Order No. column is our clientOrderID and no POS id is
    // reachable via the API (ref §16.2/§16.8) — an accepted relay must not
    // leave the copy list empty.
    const runner = vi.fn(async (scenarioId: string) => ({
      petpoojaOrderId: null,
      clientOrderRef: `pp_test_${scenarioId}_1792168821493`,
    }));
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    const text = formatPetpoojaIdsForCopy(finalResults);
    expect(text).toContain(
      `${PETPOOJA_TEST_SCENARIOS[0].id}: POS returned no order id — client reference pp_test_${PETPOOJA_TEST_SCENARIOS[0].id}_1792168821493`,
    );
    expect(text.split('\n')).toHaveLength(4);
  });

  it('a POS-issued id comes first and its client reference accompanies it', async () => {
    const runner = vi.fn(async (scenarioId: string) => ({
      petpoojaOrderId: `PP-${scenarioId}`,
      clientOrderRef: `pp_test_${scenarioId}_1`,
    }));
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    const lines = formatPetpoojaIdsForCopy(finalResults).split('\n');
    expect(lines[0]).toBe(
      `${PETPOOJA_TEST_SCENARIOS[0].id}: POS order id PP-${PETPOOJA_TEST_SCENARIOS[0].id} — client reference pp_test_${PETPOOJA_TEST_SCENARIOS[0].id}_1`,
    );
  });

  it('a whitespace-only runner ref normalises to null and never prints a blank line', async () => {
    const runner = vi.fn(async () => ({ petpoojaOrderId: null, clientOrderRef: '   ' }));
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    expect(finalResults.every((r) => r.clientOrderRef === null)).toBe(true);
    expect(formatPetpoojaIdsForCopy(finalResults)).toBe('');
  });

  it('a failed scenario clears both the id and the client reference', async () => {
    const runner = vi.fn(async (scenarioId: string) => {
      if (scenarioId === PETPOOJA_TEST_SCENARIOS[0].id) {
        throw new Error('POS timeout');
      }
      return { petpoojaOrderId: null, clientOrderRef: `pp_test_${scenarioId}_9` };
    });
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    expect(finalResults[0].status).toBe('Failed');
    expect(finalResults[0].petpoojaOrderId).toBeNull();
    expect(finalResults[0].clientOrderRef).toBeNull();
    // The failed scenario must not appear in the support reconciliation list.
    expect(formatPetpoojaIdsForCopy(finalResults)).not.toContain(
      PETPOOJA_TEST_SCENARIOS[0].id,
    );
  });

  it("the default runner carries the server's client reference through to results", async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      scenarioId: 'dinein-basic-kot',
      petpoojaOrderId: null,
      clientOrderID: 'pp_test_dinein-basic-kot_1792168821493',
    } as never);
    const final = await runAllPetpoojaTestScenarios({
      // Explicitly exercise BOTH layers: the runner contract AND the default
      // runner's extraction from the live API body.
      runner: defaultTestScenarioRunner, scenarios: [
        {
          id: 'dinein-basic-kot',
          title: 'one',
          description: 'one',
        },
      ],
    });
    expect(final[0].status).toBe('Fulfilled');
    expect(final[0].petpoojaOrderId).toBeNull();
    expect(final[0].clientOrderRef).toBe('pp_test_dinein-basic-kot_1792168821493');
    expect(formatPetpoojaIdsForCopy(final)).toBe(
      'dinein-basic-kot: POS returned no order id — client reference pp_test_dinein-basic-kot_1792168821493',
    );
  });

  it('a loosely-shaped runner result (no id key) normalises to null, never undefined', async () => {
    const runner = vi.fn(async () => ({}) as { petpoojaOrderId: string | null });
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    expect(
      finalResults.filter((r) => r.status !== 'Unavailable').every((r) => r.status === 'Fulfilled'),
    ).toBe(true);
    expect(finalResults.every((r) => r.petpoojaOrderId === null)).toBe(true);
  });

  it('the default runner forwards the outlet code as branchId (object context)', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      scenarioId: 'dinein-basic-kot',
      petpoojaOrderId: 'PP-1',
    } as never);
    await defaultTestScenarioRunner('dinein-basic-kot', { branchId: 'PP-OUTLET-9' });
    expect(runPetpoojaTestScenarioMock).toHaveBeenCalledWith({
      scenarioId: 'dinein-basic-kot',
      branchId: 'PP-OUTLET-9',
    });
  });

  it('the default runner accepts a bare-string branchId context', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      scenarioId: 'dinein-basic-kot',
      petpoojaOrderId: 'PP-2',
    } as never);
    await defaultTestScenarioRunner('dinein-basic-kot', 'PP-OUTLET-9');
    expect(runPetpoojaTestScenarioMock).toHaveBeenCalledWith({
      scenarioId: 'dinein-basic-kot',
      branchId: 'PP-OUTLET-9',
    });
  });

  it('runAll forwards branchId to the runner on every call', async () => {
    const runner = vi.fn(
      async (_scenarioId: string, _context?: string | { branchId?: string }) => ({
        petpoojaOrderId: 'PP-1',
      }),
    );
    await runAllPetpoojaTestScenarios({ runner, branchId: 'PP-OUTLET-9' });
    expect(runner).toHaveBeenCalledTimes(4);
    for (const call of runner.mock.calls) {
      expect(call[1]).toEqual({ branchId: 'PP-OUTLET-9' });
    }
  });

  it('propagates simulated:true from the server through runner, results and copy lines', async () => {
    runPetpoojaTestScenarioMock.mockResolvedValueOnce({
      success: true,
      scenarioId: 'dinein-basic-kot',
      petpoojaOrderId: null,
      petpoojaOrderIdReturned: false,
      simulated: true,
      clientOrderID: 'pp_test_dinein-basic-kot_1',
    } as never);
    await expect(defaultTestScenarioRunner('dinein-basic-kot', { branchId: 'PP-9' })).resolves.toEqual({
      petpoojaOrderId: null,
      clientOrderRef: 'pp_test_dinein-basic-kot_1',
      simulated: true,
    });

    const runner = vi.fn(async (scenarioId: string) => ({
      petpoojaOrderId: null,
      clientOrderRef: `pp_test_${scenarioId}_1`,
      simulated: true,
    }));
    const finalResults = await runAllPetpoojaTestScenarios({ runner });
    const fulfilled = finalResults.filter((r) => r.status === 'Fulfilled');
    expect(fulfilled.length).toBeGreaterThan(0);
    expect(fulfilled.every((r) => r.simulated)).toBe(true);
    expect(formatPetpoojaIdsForCopy(finalResults)).toContain('simulated (not relayed to POS)');
  });
});
