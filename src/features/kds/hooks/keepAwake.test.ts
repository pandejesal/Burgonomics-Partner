import { describe, expect, it, vi } from "vitest";
import { installKeepAwake, type WakeLockSentinelLike } from "./keepAwake";

/**
 * D10 (session 20261129): the KDS tablet must not sleep. The lifecycle lives in
 * `installKeepAwake` so it can be driven here with fake document/navigator
 * objects - no browser, no React.
 */
function fakeDoc(initial: DocumentVisibilityState = "visible") {
  const listeners = new Set<() => void>();
  return {
    visibilityState: initial,
    addEventListener: vi.fn((_type: string, cb: () => void) => listeners.add(cb)),
    removeEventListener: vi.fn((_type: string, cb: () => void) => listeners.delete(cb)),
    fireVisibility(state: DocumentVisibilityState) {
      this.visibilityState = state;
      for (const cb of listeners) cb();
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

function fakeSentinel(): WakeLockSentinelLike & { release: ReturnType<typeof vi.fn> } {
  return { released: false, release: vi.fn(async () => {}) };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("installKeepAwake (D10)", () => {
  it("requests a screen lock on mount and releases it on dispose", async () => {
    const lock = fakeSentinel();
    const request = vi.fn(async () => lock);
    const dispose = installKeepAwake({
      document: fakeDoc(),
      navigator: { wakeLock: { request } },
    });

    await flush();
    expect(request).toHaveBeenCalledWith("screen");

    dispose();
    expect(lock.release).toHaveBeenCalledTimes(1);
  });

  it("re-acquires when the page becomes visible again (the lock drops when hidden)", async () => {
    const request = vi.fn(async () => fakeSentinel());
    const doc = fakeDoc();
    const dispose = installKeepAwake({ document: doc, navigator: { wakeLock: { request } } });
    await flush();
    expect(request).toHaveBeenCalledTimes(1);

    doc.fireVisibility("hidden");
    doc.fireVisibility("visible");
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    dispose();
  });

  it("releases only once and removes its listener on dispose", async () => {
    const lock = fakeSentinel();
    const doc = fakeDoc();
    const dispose = installKeepAwake({
      document: doc,
      navigator: { wakeLock: { request: vi.fn(async () => lock) } },
    });
    await flush();

    dispose();
    dispose();
    expect(lock.release).toHaveBeenCalledTimes(1);
    expect(doc.listenerCount).toBe(0);
  });

  it("releases a lock that resolves after dispose instead of holding it", async () => {
    const lock = fakeSentinel();
    let resolveRequest: (s: WakeLockSentinelLike) => void = () => {};
    const request = vi.fn(
      () => new Promise<WakeLockSentinelLike>((resolve) => {
        resolveRequest = resolve;
      }),
    );
    const dispose = installKeepAwake({ document: fakeDoc(), navigator: { wakeLock: { request } } });

    dispose();
    resolveRequest(lock);
    await flush();
    expect(lock.release).toHaveBeenCalledTimes(1);
  });

  it("is a no-op, never a crash, where the API is absent or refuses", async () => {
    expect(() => installKeepAwake({ document: fakeDoc(), navigator: {} })()).not.toThrow();
    expect(() => installKeepAwake({})()).not.toThrow();

    const doc = fakeDoc();
    const dispose = installKeepAwake({
      document: doc,
      navigator: {
        wakeLock: {
          request: vi.fn(async () => {
            throw new Error("not allowed");
          }),
        },
      },
    });
    await flush();
    // The listener stays installed so a later visibility change can retry.
    expect(doc.listenerCount).toBe(1);
    expect(() => dispose()).not.toThrow();
    expect(doc.listenerCount).toBe(0);
  });
});
