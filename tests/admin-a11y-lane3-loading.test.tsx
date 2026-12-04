// @vitest-environment jsdom
/**
 * Admin accessibility lane 3, finding (4): loading skeletons/spinners were
 * silent. A screen reader got no status text and the table region was not
 * marked busy, so a loading table looked identical to an empty one.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getByRole, queryByRole } from "../src/test/a11yQueries";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
import { SkeletonTable } from "../src/admin/components/FeedbackStates";
import { ResponsiveTable, type TableColumn } from "../src/admin/components/TableSystem";

let container: HTMLDivElement;
let root: Root;

async function render(element: React.ReactElement) {
  await act(async () => {
    root.render(element);
  });
}

const columns: TableColumn<{ id: string; name: string }>[] = [
  { header: "Name", accessorKey: "name" },
];
const rows = [{ id: "r1", name: "Burgonomics Adajan" }];

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("finding 4 — loading feedback is announced", () => {
  it("exposes SkeletonTable as a labelled status region", async () => {
    await render(React.createElement(SkeletonTable, { rows: 2, cols: 2 }));

    const status = getByRole(container, "status", { name: "Loading table data" });
    expect(status.textContent).toContain("Loading table data");
  });

  it("marks the ResponsiveTable region busy only while loading", async () => {
    await render(
      React.createElement(ResponsiveTable, {
        data: rows,
        columns,
        isLoading: true,
        loadingLabel: "Loading records",
      }),
    );

    const status = getByRole(container, "status", { name: "Loading records" });
    expect(status.textContent).toContain("Loading records");
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

    await render(
      React.createElement(ResponsiveTable, {
        data: rows,
        columns,
        isLoading: false,
      }),
    );

    expect(queryByRole(container, "status")).toBeNull();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    expect(container.querySelector("table")).not.toBeNull();
  });
});
