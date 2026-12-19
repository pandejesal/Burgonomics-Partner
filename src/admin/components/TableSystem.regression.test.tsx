// @vitest-environment jsdom
/** Regression: deferred object-URL revoke, Columns disclosure a11y,
 *  whitespace-hidden CSV formula injection, synchronous pagination clamp. */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import { ResponsiveTable, type TableColumn } from "./TableSystem";
import { escapeCsvValue } from "../../utils/exportCsv";

type Row = { id: number; name: string };
const Table = ResponsiveTable as unknown as React.ComponentType<{
  data: Row[];
  columns: TableColumn<Row>[];
  windowTruncated?: boolean;
  exportFileName?: string;
}>;
const columns: TableColumn<Row>[] = [{ header: "Name", accessorKey: "name" }];
const rows: Row[] = Array.from({ length: 25 }, (_, i) => ({
  id: i + 1,
  name: `Row ${i + 1}`,
}));

let container: HTMLDivElement;
let root: Root;
let revokeObjectURL: ReturnType<typeof vi.fn>;

beforeEach(() => {
  revokeObjectURL = vi.fn();
  Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:mock-export-url"),
    revokeObjectURL,
  });
  vi.stubGlobal(
    "Blob",
    class {
      constructor(public parts: unknown[]) {}
    },
  );
  HTMLAnchorElement.prototype.click = vi.fn() as typeof HTMLAnchorElement.prototype.click;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const buttonByText = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

describe("TableSystem regressions", () => {
  it("revokes the export object URL only after a delay, not in the click tick", async () => {
    await act(async () => root.render(React.createElement(Table, { data: rows, columns })));
    vi.useFakeTimers();
    await act(async () => buttonByText("CSV Export")!.click());
    expect(revokeObjectURL).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-export-url");
  });

  it("exposes Columns as an aria disclosure with pressed toggles", async () => {
    await act(async () => root.render(React.createElement(Table, { data: rows, columns })));
    const trigger = buttonByText("Columns")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("true");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const controls = trigger.getAttribute("aria-controls");
    expect(controls).toBeTruthy();

    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(controls!)).not.toBeNull();
    const toggle = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("Name") && b.hasAttribute("aria-pressed"),
    );
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
  });

  it("neutralizes whitespace/BOM-hidden formula cells", () => {
    expect(escapeCsvValue("  =2+5")).toBe("\"'  =2+5\"");
    expect(escapeCsvValue("\uFEFF@SUM(A1)")).toBe("\"'\uFEFF@SUM(A1)\"");
    expect(escapeCsvValue("  hello")).toBe("\"  hello\"");
    expect(escapeCsvValue(-450)).toBe("\"-450\"");
  });

  it("labels a bounded data window as partial in the footer and the CSV name", async () => {
    const setAttribute = vi.spyOn(HTMLAnchorElement.prototype, "setAttribute");
    await act(async () =>
      root.render(
        React.createElement(Table, {
          data: rows,
          columns,
          windowTruncated: true,
          exportFileName: "orders-audit",
        }),
      ),
    );

    expect(container.textContent).toContain("records of 25 loaded (partial window)");

    await act(async () => buttonByText("CSV Export")!.click());
    const download = setAttribute.mock.calls.find(([name]) => name === "download")?.[1];
    expect(String(download)).toMatch(/^orders-audit-partial_\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it("clamps to the last page synchronously when data shrinks", async () => {
    await act(async () => root.render(React.createElement(Table, { data: rows, columns })));
    const next = () => container.querySelector('button[aria-label="Next page"]') as HTMLButtonElement;
    await act(async () => next().click());
    await act(async () => next().click());
    expect(container.textContent).toContain("Page 3 of 3");
    expect(container.textContent).toContain("Row 25");

    await act(async () =>
      root.render(React.createElement(Table, { data: rows.slice(0, 5), columns })),
    );
    expect(container.textContent).toContain("Page 1 of 1");
    expect(container.textContent).toContain("Row 5");
    expect(container.textContent).not.toContain("No matching records found.");
  });
});
