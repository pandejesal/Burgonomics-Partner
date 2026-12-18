// @vitest-environment jsdom
/** A11y: named page-size select; Escape closes Columns from trigger or menu. */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import { ResponsiveTable, type TableColumn } from "./TableSystem";

type Row = { id: number; name: string };
const Table = ResponsiveTable as unknown as React.ComponentType<{
  data: Row[];
  columns: TableColumn<Row>[];
}>;
const columns: TableColumn<Row>[] = [{ header: "Name", accessorKey: "name" }];
const rows: Row[] = [{ id: 1, name: "Row 1" }];

let container: HTMLDivElement;
let root: Root;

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

const buttonByText = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

const pressEscape = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
};

describe("TableSystem a11y", () => {
  it("gives the page-size select an accessible name", async () => {
    await act(async () => root.render(React.createElement(Table, { data: rows, columns })));
    const select = container.querySelector("select");
    expect(select?.getAttribute("aria-label")).toBe("Records per page");
  });

  it("closes Columns on Escape from the trigger and returns focus to it", async () => {
    await act(async () => root.render(React.createElement(Table, { data: rows, columns })));
    const trigger = buttonByText("Columns") as HTMLButtonElement;
    const menuId = trigger.getAttribute("aria-controls")!;
    await act(async () => trigger.click());
    expect(document.getElementById(menuId)).not.toBeNull();

    // Focus remains on the trigger after click — Escape there must close.
    await pressEscape(trigger);
    expect(document.getElementById(menuId)).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("closes Columns on Escape from inside the menu", async () => {
    await act(async () => root.render(React.createElement(Table, { data: rows, columns })));
    const trigger = buttonByText("Columns") as HTMLButtonElement;
    const menuId = trigger.getAttribute("aria-controls")!;
    await act(async () => trigger.click());
    const toggle = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("Name") && b.hasAttribute("aria-pressed"),
    )!;
    toggle.focus();
    expect(document.activeElement).toBe(toggle);

    await pressEscape(toggle);
    expect(document.getElementById(menuId)).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("gives every column header a scope=col", async () => {
    await act(async () => root.render(React.createElement(Table, { data: rows, columns })));
    const headers = [...container.querySelectorAll("thead th")];
    expect(headers.length).toBeGreaterThan(0);
    for (const header of headers) {
      expect(header.getAttribute("scope")).toBe("col");
    }
  });
});
