// @vitest-environment jsdom
/**
 * TableSystem CSV export — P2 spreadsheet formula injection:
 * customer-controlled text must not execute as a formula when the exported
 * CSV is opened in Excel/Sheets, numbers stay numeric, the blob carries a
 * UTF-8 BOM, and the object URL is revoked after the download click.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import { ResponsiveTable, type TableColumn } from "./TableSystem";

type Row = { id: number; name: string; amount: number; note: string };

// `ResponsiveTable` is generic; JSX-free createElement cannot infer `T` from a
// plain props object in this harness, so pin the instantiation once.
const Table = ResponsiveTable as unknown as React.ComponentType<{
  data: Row[];
  columns: TableColumn<Row>[];
}>;

const columns: TableColumn<Row>[] = [
  { header: "=Hacked", accessorKey: "name" },
  { header: "Amount", accessorKey: "amount" },
  { header: "Note", accessorKey: "note" },
];

const rows: Row[] = [
  { id: 1, name: "=2+5+cmd", amount: -450, note: "@SUM(A1:A9)" },
  { id: 2, name: '\t=HYPERLINK("http://x")', amount: 12.5, note: 'say "hi"=' },
];

let container: HTMLDivElement;
let root: Root;
let capturedParts: unknown[] = [];
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let anchorClick: ReturnType<typeof vi.fn>;
const originalBlob = globalThis.Blob;
const originalAnchorClick = HTMLAnchorElement.prototype.click;

class CapturingBlob {
  constructor(parts: unknown[]) {
    capturedParts = parts;
  }
}

beforeEach(() => {
  capturedParts = [];
  createObjectURL = vi.fn(() => "blob:mock-export-url");
  revokeObjectURL = vi.fn();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  vi.stubGlobal("Blob", CapturingBlob);
  anchorClick = vi.fn();
  HTMLAnchorElement.prototype.click = anchorClick as typeof HTMLAnchorElement.prototype.click;

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.stubGlobal("Blob", originalBlob);
  HTMLAnchorElement.prototype.click = originalAnchorClick;
  vi.restoreAllMocks();
});

describe("ResponsiveTable CSV export", () => {
  it("neutralizes formula cells/headers, keeps numbers numeric, adds BOM, revokes URL", async () => {
    await act(async () => {
      root.render(React.createElement(Table, { data: rows, columns }));
    });

    const exportButton = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("CSV Export"),
    );
    expect(exportButton, "CSV Export button must be present").toBeTruthy();

    vi.useFakeTimers();
    await act(async () => {
      exportButton!.click();
    });
    // Revoke is deferred so same-tick revocation cannot abort the download.
    expect(revokeObjectURL).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    vi.useRealTimers();

    const expected =
      "\uFEFF\"'=Hacked\",\"Amount\",\"Note\"\n" +
      "\"'=2+5+cmd\",\"-450\",\"'@SUM(A1:A9)\"\n" +
      "\"'\t=HYPERLINK(\"\"http://x\"\")\",\"12.5\",\"say \"\"hi\"\"=\"";

    expect(capturedParts).toEqual([expected]);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-export-url");
    expect((createObjectURL.mock.invocationCallOrder[0] ?? 0)).toBeLessThan(
      revokeObjectURL.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
  });
});
