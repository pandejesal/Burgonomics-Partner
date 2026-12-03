/** @vitest-environment jsdom */
/**
 * AdminNotificationsPage copy + send-gate contract.
 *
 * The page has two different actions and the audit found the subtitle
 * describing BOTH as an unsent draft while "Broadcast to Devices" is a real,
 * irreversible push to every registered device. These tests pin the copy to
 * reality and prove the send cannot happen without the confirm dialog.
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));

vi.mock("@/core/config/firebase", () => ({
  app: {},
  auth: { currentUser: null },
  db: {},
}));

import { AdminNotificationsPage } from "./AdminNotificationsPage";
import { partnerFunctionsApi } from "@/services/partnerFunctionsApi";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const broadcastResult = {
  broadcastId: "bcast_test_1",
  targeted: 120,
  successCount: 118,
  failureCount: 2,
  prunedCount: 0,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function textOf(element: Element | null): string {
  return (element?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function findButton(label: string): HTMLButtonElement {
  const match = Array.from(document.querySelectorAll("button")).find((button) =>
    textOf(button).includes(label),
  );
  if (!match) throw new Error(`No button containing "${label}"`);
  return match as HTMLButtonElement;
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

/** Lets the async confirm handler settle before asserting on its effects. */
async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

function setValue(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new Error("No value setter on field prototype");
  act(() => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function renderPage() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AdminNotificationsPage />
      </MemoryRouter>,
    );
  });
}

describe("AdminNotificationsPage - creator copy states what is real", () => {
  it("does not claim the broadcast is unsent or unwired, and names its real reach", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AdminNotificationsPage />
      </MemoryRouter>,
    );

    // The pre-fix subtitle said the broadcast was unwired and nothing was sent.
    expect(html).not.toMatch(/nothing (here )?is sent/i);
    expect(html).not.toMatch(/not wired/i);
    expect(html).not.toMatch(/customer broadcast is not wired/i);

    // It must distinguish the local draft from the real, device-wide send.
    expect(html).toContain("Drafts save to this device only");
    expect(html).toContain("Broadcast to Devices sends to every registered device");
    expect(html).toMatch(/after you confirm/i);
  });
});

describe("AdminNotificationsPage - no misleading cohort control", () => {
  it("renders no cohort selector or cohort option in either render path", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AdminNotificationsPage />
      </MemoryRouter>,
    );

    // The server broadcast schema has no target field: a selector would let an
    // operator pick a cohort that the send cannot honour.
    expect(html).not.toMatch(/<select\b/i);
    expect(html).not.toMatch(/Target Cohort Segment/i);
    expect(html).not.toMatch(/High Frequency Buyers/i);
    expect(html).toContain("All registered devices — cohort targeting is not available yet");
  });

  it("keeps the confirm dialog device-wide and the send payload title/body only", async () => {
    const sendSpy = vi
      .spyOn(partnerFunctionsApi, "sendBroadcast")
      .mockResolvedValue(broadcastResult);

    await renderPage();
    expect(document.querySelector("select")).toBeNull();

    setValue(document.querySelector<HTMLInputElement>('input[type="text"]')!, "Test campaign");
    setValue(document.querySelector<HTMLTextAreaElement>("textarea")!, "Test body copy");

    await click(findButton("Broadcast to Devices"));
    expect(textOf(document.querySelector('[role="dialog"]'))).toContain(
      "every registered device",
    );
    await click(findButton("Send Broadcast"));
    await flush();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith({
      title: "Test campaign",
      body: "Test body copy",
    });
  });
});

describe("AdminNotificationsPage - the broadcast cannot skip confirmation", () => {
  it("does not send from the draft form's submit path", async () => {
    const sendSpy = vi
      .spyOn(partnerFunctionsApi, "sendBroadcast")
      .mockResolvedValue(broadcastResult);

    await renderPage();
    setValue(document.querySelector<HTMLInputElement>('input[type="text"]')!, "Test campaign");
    setValue(document.querySelector<HTMLTextAreaElement>("textarea")!, "Test body copy");

    // Saving a draft is local only: submitting the form must never send.
    await act(async () => {
      document
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(sendSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Draft saved on this device — not dispatched");
  });

  it("sends only after the confirm dialog's confirm action", async () => {
    const sendSpy = vi
      .spyOn(partnerFunctionsApi, "sendBroadcast")
      .mockResolvedValue(broadcastResult);

    await renderPage();
    setValue(document.querySelector<HTMLInputElement>('input[type="text"]')!, "Test campaign");
    setValue(document.querySelector<HTMLTextAreaElement>("textarea")!, "Test body copy");

    // Pressing Broadcast opens a confirmation step; still nothing sent.
    await click(findButton("Broadcast to Devices"));
    expect(sendSpy).not.toHaveBeenCalled();

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(textOf(dialog)).toContain("every registered device");

    // Cancelling leaves the broadcast unsent (the exit animation may keep the
    // node in the DOM briefly, so DOM absence is not the contract — no send is).
    await click(findButton("Cancel"));
    await flush();
    expect(sendSpy).not.toHaveBeenCalled();

    // Only the dialog's explicit confirm action fires the real send.
    await click(findButton("Broadcast to Devices"));
    expect(sendSpy).not.toHaveBeenCalled();
    await click(findButton("Send Broadcast"));
    await flush();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith({
      title: "Test campaign",
      body: "Test body copy",
    });
  });
});
