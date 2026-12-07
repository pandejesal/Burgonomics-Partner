// @vitest-environment jsdom
/**
 * Review finding 2: after an acknowledge the control kept showing the same
 * prominent Acknowledge button, with no visible sign that the alarm had been
 * silenced. The latch lived only inside kdsAudio.
 *
 * Contract pinned here: the latch is observable (getter + subscribe), the
 * control reads it, and a new pending order that clears the latch restores the
 * actionable button without a page remount.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AcousticChimePlayer } from './AcousticChimePlayer';
import {
  __resetKDSAudioStateForTests,
  acknowledgeKDSAlarm,
  getKDSAlarmAcknowledgeState,
  subscribeKDSAlarmAcknowledge,
  syncKDSAlarmState,
} from '@/utils/kdsAudio';

/** Mirrors the KDSPage wiring: subscribe once, pass the derived state down. */
function PageMirror({ pendingCount }: { pendingCount: number }) {
  const state = React.useSyncExternalStore(
    subscribeKDSAlarmAcknowledge,
    getKDSAlarmAcknowledgeState,
    getKDSAlarmAcknowledgeState,
  );
  const alarmAcknowledged =
    state.acknowledged && state.pendingCount !== null && pendingCount <= state.pendingCount;
  return (
    <AcousticChimePlayer
      isMuted={false}
      audioUnlocked
      onToggleMute={() => {}}
      onUnlockAudio={() => {}}
      pendingCount={pendingCount}
      alarmAcknowledged={alarmAcknowledged}
    />
  );
}

describe('AcousticChimePlayer acknowledge state', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    __resetKDSAudioStateForTests();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;
    __resetKDSAudioStateForTests();
  });

  async function render(pendingCount: number) {
    await act(async () => {
      root!.render(<PageMirror pendingCount={pendingCount} />);
    });
  }

  it('publishes the latch through a getter and subscribers', () => {
    const seen: Array<ReturnType<typeof getKDSAlarmAcknowledgeState>> = [];
    const unsubscribe = subscribeKDSAlarmAcknowledge((state) => seen.push(state));

    expect(getKDSAlarmAcknowledgeState()).toEqual({ acknowledged: false, pendingCount: null });
    acknowledgeKDSAlarm(2);
    expect(getKDSAlarmAcknowledgeState()).toEqual({ acknowledged: true, pendingCount: 2 });
    expect(seen.at(-1)).toEqual({ acknowledged: true, pendingCount: 2 });

    __resetKDSAudioStateForTests();
    expect(seen.at(-1)).toEqual({ acknowledged: false, pendingCount: null });
    unsubscribe();
  });

  it('shows an acknowledged state instead of the Acknowledge button, then recovers on new orders', async () => {
    await render(2);
    expect(container!.textContent).toContain('Acknowledge');
    expect(container!.textContent).not.toContain('Alarm acknowledged');

    await act(async () => {
      acknowledgeKDSAlarm(2);
    });
    expect(container!.textContent).toContain('Alarm acknowledged — silent until new orders');
    expect(container!.querySelector('button[title^="Acknowledge alarm"]')).toBeNull();
    expect(container!.querySelector('[role="status"]')).not.toBeNull();

    // A higher backend count means a NEW ticket: the latch clears and the
    // control must become actionable again on the same mounted page.
    // (No AudioContext exists in jsdom, so the chime call is a no-op here.)
    await act(async () => {
      syncKDSAlarmState(3);
    });
    expect(container!.textContent).toContain('Acknowledge');
    expect(container!.textContent).not.toContain('Alarm acknowledged');
  });
});
