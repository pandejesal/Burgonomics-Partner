// @vitest-environment jsdom
/**
 * Admin command palette (A11Y-09, audit finding 5).
 *
 * BEFORE: the trigger was a button with no relationship to the panel it opens
 * (no aria-haspopup / aria-expanded / aria-controls), and the panel — a modal
 * overlay that takes the whole screen — had no dialog role or name and no
 * Escape handling at all, so assistive tech could neither announce the palette
 * nor tell where focus went afterwards.
 *
 * AFTER: haspopup=dialog + expanded + controls on the trigger, role=dialog
 * aria-modal named "Command palette" on the panel, focus entering the search
 * field, Escape closing it, and focus returned to the trigger.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getByRole, queryByRole } from "@/test/a11yQueries";

vi.mock("@/admin/theme/ThemeContext", () => ({
  useAdminTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));
vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ signOut: vi.fn() }),
}));

import { CommandPalette } from "./CommandPalette";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// cmdk measures its list with ResizeObserver and scrolls the selected item into
// view; jsdom implements neither. No-op shims keep the palette's real
// markup/behaviour under test.
if (!("ResizeObserver" in globalThis)) {
  Object.assign(globalThis, {
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
}
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = () => undefined;
}

let container: HTMLDivElement;
let root: Root;

async function flush(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render() {
  await act(async () => {
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(CommandPalette, null)),
    );
  });
  await flush();
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}

async function press(key: string) {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
  await flush();
}

function trigger(): HTMLElement {
  return getByRole(container, "button", { name: /Search admin/ }) as HTMLElement;
}

/** The panel lives in <AnimatePresence>; poll for the exit spring to finish. */
async function waitForPaletteToClose() {
  for (let i = 0; i < 80; i += 1) {
    if (queryByRole(document.body, "dialog") === null) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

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

describe("A11Y-09: command palette trigger announces its dialog", () => {
  it("starts collapsed with haspopup=dialog and no panel in the tree", async () => {
    await render();

    const button = trigger();
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBeNull();
    expect(queryByRole(document.body, "dialog")).toBeNull();
  });

  it("marks itself expanded and points at the panel id once open", async () => {
    await render();
    await click(trigger());

    const button = trigger();
    const panel = getByRole(document.body, "dialog", { name: "Command palette" });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-modal")).toBe("true");
    // Focus enters the palette, so the dialog is not a dead end.
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it("closes on Escape and hands focus back to the trigger", async () => {
    await render();
    const button = trigger();
    await click(button);
    getByRole(document.body, "dialog", { name: "Command palette" });

    await press("Escape");
    await waitForPaletteToClose();

    expect(queryByRole(document.body, "dialog")).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger());
  });
});
