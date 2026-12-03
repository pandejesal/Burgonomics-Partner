/** @vitest-environment jsdom */
import React, { act, lazy, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./Sidebar', () => ({
  Sidebar: () => <nav data-testid="sidebar" />,
}));
vi.mock('./Header', () => ({
  Header: () => <div data-testid="header" />,
}));

import { AppLayout } from './AppLayout';

let container: HTMLDivElement;
let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

/**
 * The partner shell splits every non-boot route page (`/chat`, `/tickets`,
 * `/menu`, `/settings`, ...) into its own chunk. That only stays honest if the
 * Suspense boundary sits INSIDE the layout: a pending page chunk must leave the
 * sidebar and header mounted and put the placeholder in `<main>`, not replace
 * the frame. These tests pin that wiring with a deferred lazy page, so the
 * pending state is real (not simulated) rather than assumed.
 */
describe('AppLayout route-level code-split boundary', () => {
  function deferredPage() {
    let resolve!: (value: { default: ComponentType }) => void;
    const Page = lazy(
      () =>
        new Promise<{ default: ComponentType }>((res) => {
          resolve = res;
        })
    );
    return { Page, resolve: (component: ComponentType) => resolve({ default: component }) };
  }

  async function mountWithPage(Page: ComponentType) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <MemoryRouter initialEntries={['/split']}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="/split" element={<Page />} />
            </Route>
          </Routes>
        </MemoryRouter>
      );
    });
  }

  it('keeps the shell mounted and shows the placeholder while a page chunk loads', async () => {
    const { Page, resolve } = deferredPage();
    await mountWithPage(Page);

    // Suspended: the frame is still there, the page area is the placeholder.
    expect(container.querySelector('[data-testid="sidebar"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="header"]')).not.toBeNull();
    const placeholder = container.querySelector('main#main-content [role="status"]');
    expect(placeholder).not.toBeNull();
    expect(placeholder?.getAttribute('aria-label')).toBe('Loading page');
    expect(container.textContent).not.toContain('Split page content');

    await act(async () => {
      resolve(() => <div>Split page content</div>);
    });

    expect(container.textContent).toContain('Split page content');
    expect(container.querySelector('main#main-content [role="status"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar"]')).not.toBeNull();
  });

  it('renders an eager route child without a placeholder frame', async () => {
    await mountWithPage(() => <div>Eager page content</div>);

    expect(container.textContent).toContain('Eager page content');
    expect(container.querySelector('main#main-content [role="status"]')).toBeNull();
  });
});
