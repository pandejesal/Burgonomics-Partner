/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadCsv } from "./exportCsv";

describe("downloadCsv", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("appends, clicks and removes the link, then revokes the blob URL on a later task", () => {
    vi.useFakeTimers();
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:ops");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    downloadCsv("ops.csv", "a,b");

    expect(create).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe("ops.csv");
    // The anchor is not left behind in the document.
    expect(document.querySelector("a")).toBeNull();
    // The same tick must NOT revoke: the browser reads the blob asynchronously.
    expect(revoke).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledWith("blob:ops");
  });
});
