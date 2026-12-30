// @vitest-environment jsdom
/**
 * Cross-tab KDS audio coordination (BroadcastChannel + localStorage `storage`
 * fallback). Each tab is loaded as a separate module instance via
 * `vi.resetModules()` so each has its own `tabId`, latch, and repeat timer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AudioModule = typeof import('./kdsAudio');

class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  destination = {};
  async resume(): Promise<void> {}
  createOscillator() {
    const osc = {
      type: '',
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as null | (() => void),
    };
    oscillatorCalls.push(osc);
    return osc;
  }
  createGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }
}

const oscillatorCalls: unknown[] = [];

interface FakeMessageEvent {
  data?: unknown;
}

/**
 * Delivers every post to EVERY open channel with the same name — INCLUDING the
 * sender. Real browsers exclude the sender; loopback here stress-tests that
 * `origin === audioTabId` and `broadcast = false` make echo loops impossible.
 */
class LoopbackBroadcastChannel {
  static instances: LoopbackBroadcastChannel[] = [];
  static posted: Array<Record<string, unknown>> = [];
  readonly name: string;
  private listeners = new Set<(ev: FakeMessageEvent) => void>();
  onmessage: ((ev: FakeMessageEvent) => void) | null = null;
  closed = false;

  constructor(name: string) {
    this.name = name;
    LoopbackBroadcastChannel.instances.push(this);
  }

  addEventListener(type: string, listener: (ev: FakeMessageEvent) => void): void {
    if (type === 'message') this.listeners.add(listener);
  }

  removeEventListener(type: string, listener: (ev: FakeMessageEvent) => void): void {
    if (type === 'message') this.listeners.delete(listener);
  }

  postMessage(data: unknown): void {
    LoopbackBroadcastChannel.posted.push(data as Record<string, unknown>);
    for (const inst of [...LoopbackBroadcastChannel.instances]) {
      if (inst.closed || inst.name !== this.name) continue;
      inst.onmessage?.({ data });
      for (const listener of [...inst.listeners]) listener({ data });
    }
  }

  close(): void {
    this.closed = true;
    LoopbackBroadcastChannel.instances =
      LoopbackBroadcastChannel.instances.filter((inst) => inst !== this);
  }

  unref(): void {}
}

const STORAGE_SIGNAL_KEY = 'kds-audio-cross-tab:v1';
const originalBroadcastChannel = globalThis.BroadcastChannel;

async function loadTwoTabs(): Promise<{ modA: AudioModule; modB: AudioModule }> {
  vi.resetModules();
  const modA = (await import('./kdsAudio')) as AudioModule;
  vi.resetModules();
  const modB = (await import('./kdsAudio')) as AudioModule;
  return { modA, modB };
}

describe('kdsAudio — cross-tab arrival-cue dedupe and acknowledge sync', () => {
  let tabs: { modA: AudioModule; modB: AudioModule } | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T10:00:00.000Z'));
    oscillatorCalls.length = 0;
    LoopbackBroadcastChannel.instances = [];
    LoopbackBroadcastChannel.posted = [];
    window.localStorage.clear();
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    (globalThis as unknown as Record<string, unknown>).BroadcastChannel =
      LoopbackBroadcastChannel;
  });

  afterEach(() => {
    tabs?.modA.__resetKDSAudioStateForTests();
    tabs?.modB.__resetKDSAudioStateForTests();
    tabs = null;
    for (const inst of [...LoopbackBroadcastChannel.instances]) inst.close();
    LoopbackBroadcastChannel.instances = [];
    window.localStorage.clear();
    if (originalBroadcastChannel) {
      (globalThis as unknown as Record<string, unknown>).BroadcastChannel =
        originalBroadcastChannel;
    } else {
      delete (globalThis as unknown as Record<string, unknown>).BroadcastChannel;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('suppresses a second tab\'s duplicate arrival cue within 4s and allows cues again after the window', async () => {
    tabs = await loadTwoTabs();
    const { modA, modB } = tabs;

    // Tab B attaches cross-tab listeners without starting an audible loop.
    modB.syncKDSAlarmState(0, { silent: true });
    expect(oscillatorCalls).toHaveLength(0);

    // Tab A gets the order burst first and starts its alarm (2 tones).
    modA.syncKDSAlarmState(1);
    expect(oscillatorCalls).toHaveLength(2);
    expect(LoopbackBroadcastChannel.posted.filter((m) => m.type === 'kds-sound')).toHaveLength(1);

    vi.advanceTimersByTime(100);
    // Tab B receives the SAME order burst 100ms later: its duplicate immediate
    // arrival cue is suppressed, and it does NOT re-broadcast a sound event.
    oscillatorCalls.length = 0;
    modB.playKDSArrivalCue(true, 1);
    modB.syncKDSAlarmState(1);

    expect(oscillatorCalls).toHaveLength(0);
    expect(modB.isKDSAlarmRepeating()).toBe(true);
    expect(
      LoopbackBroadcastChannel.posted.filter((m) => m.type === 'kds-sound'),
    ).toHaveLength(1);

    // After the 4s window elapses (< 10s repeat tick, so only the cue chimes),
    // a genuinely new arrival in tab B chimes normally.
    vi.advanceTimersByTime(4100);
    modB.playKDSArrivalCue(true, 2);
    expect(oscillatorCalls).toHaveLength(2);
  });

  it('acknowledging in tab A stops and latches tab B\'s alarm without echo loops', async () => {
    tabs = await loadTwoTabs();
    const { modA, modB } = tabs;

    // Arm both tabs' repeating loops (>4s apart so cross-tab sound dedupe does
    // not silence tab B's arming, <10s so no interval tick has fired yet).
    modA.syncKDSAlarmState(2);
    vi.advanceTimersByTime(4100);
    modB.syncKDSAlarmState(2);
    vi.advanceTimersByTime(4100);
    expect(modA.isKDSAlarmRepeating()).toBe(true);
    expect(modB.isKDSAlarmRepeating()).toBe(true);

    modA.acknowledgeKDSAlarm(2);

    expect(modA.isKDSAlarmRepeating()).toBe(false);
    expect(modB.isKDSAlarmRepeating()).toBe(false);
    expect(modB.getKDSAlarmAcknowledgeState()).toEqual({
      acknowledged: true,
      pendingCount: 2,
    });
    // Exactly ONE kds-ack was ever posted: loopback delivery to tab A was
    // ignored by `origin === audioTabId`, and tab B applied with broadcast=false.
    expect(LoopbackBroadcastChannel.posted.filter((m) => m.type === 'kds-ack')).toHaveLength(1);

    // Tab B's acknowledge latch holds against further same-count syncs and
    // timer ticks, so the kitchen stays silent until new orders arrive.
    oscillatorCalls.length = 0;
    modB.syncKDSAlarmState(2);
    vi.advanceTimersByTime(30_000);
    expect(modB.isKDSAlarmRepeating()).toBe(false);
    expect(oscillatorCalls).toHaveLength(0);
  });

  it('uses the localStorage storage-event fallback when BroadcastChannel is unavailable', async () => {
    delete (globalThis as unknown as Record<string, unknown>).BroadcastChannel;
    tabs = await loadTwoTabs();
    const { modA, modB } = tabs;

    expect(LoopbackBroadcastChannel.instances).toHaveLength(0);
    modB.syncKDSAlarmState(3);
    expect(modB.isKDSAlarmRepeating()).toBe(true);

    modA.acknowledgeKDSAlarm(3);
    const stored = window.localStorage.getItem(STORAGE_SIGNAL_KEY);
    expect(stored).not.toBeNull();

    // Simulate the browser delivering tab A's localStorage write to tab B.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: STORAGE_SIGNAL_KEY,
        newValue: stored,
      }),
    );

    expect(modB.isKDSAlarmRepeating()).toBe(false);
    expect(modB.getKDSAlarmAcknowledgeState().acknowledged).toBe(true);

    // A remote sound via storage also suppresses tab B's immediate arrival cue.
    oscillatorCalls.length = 0;
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: STORAGE_SIGNAL_KEY,
        newValue: JSON.stringify({
          type: 'kds-sound',
          ts: Date.now(),
          origin: 'another-tab-id',
          id: 'external-sound-1',
        }),
      }),
    );
    modB.playKDSArrivalCue(true, 3);
    expect(oscillatorCalls).toHaveLength(0);
  });

  it('ignores a same-window storage replay of its own sound message (origin === tabId)', async () => {
    tabs = await loadTwoTabs();
    const { modA } = tabs;

    modA.syncKDSAlarmState(2);
    const ownSoundRaw = window.localStorage.getItem(STORAGE_SIGNAL_KEY);
    expect(ownSoundRaw).not.toBeNull();

    // Replay tab A's own `kds-sound` write back at tab A through the storage
    // event channel. If self-origin were not filtered, tab A would treat it as
    // another tab's sound and wrongly suppress its next arrival cue.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: STORAGE_SIGNAL_KEY,
        newValue: ownSoundRaw,
      }),
    );

    oscillatorCalls.length = 0;
    modA.playKDSArrivalCue(true, 3);
    expect(oscillatorCalls).toHaveLength(2);
  });
});
