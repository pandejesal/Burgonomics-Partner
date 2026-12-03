/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./Sidebar', () => ({
  Sidebar: () => (
    <nav data-testid="sidebar">
      <a href="/a">Sidebar link</a>
    </nav>
  ),
}));
vi.mock('./Header', () => ({
  Header: () => <div data-testid="header" />,
}));

import { AppLayout } from './AppLayout';

let container: HTMLDivElement;
let root: Root | null = null;

async function mountAt(path: string) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route
              path="/a"
              element={
                <>
                  <Link to="/b">Go to B</Link>
                  <div>Page A</div>
                </>
              }
            />
            <Route path="/b" element={<div>Page B</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
});

/**
 * Lane 2 (3): sidebar + header precede `<main>` and every navigation left
 * focus on the sidebar link. A skip link plus route-change focus fixes it.
 */
describe('AppLayout skip link and route-change focus', () => {
  it('renders a skip link to the main content as the first focusable element', async () => {
    await mountAt('/a');
    const skip = container.querySelector('a[href="#main-content"]');
    expect(skip?.textContent).toContain('Skip to main content');

    const focusables = [...container.querySelectorAll('a[href], button')];
    expect(focusables.length).toBeGreaterThan(1);
    expect(focusables[0]).toBe(skip);
  });

  it('gives main a focusable id target', async () => {
    await mountAt('/a');
    const main = container.querySelector('main#main-content');
    expect(main).not.toBeNull();
    expect(main?.getAttribute('tabindex')).toBe('-1');
  });

  it('moves focus to main content on route change', async () => {
    await mountAt('/a');
    const main = container.querySelector('main#main-content') as HTMLElement;
    expect(document.activeElement).not.toBe(main);

    const go = [...container.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('Go to B')
    );
    expect(go).toBeDefined();
    await act(async () => {
      go!.click();
    });
    expect(container.textContent).toContain('Page B');
    expect(document.activeElement).toBe(main);
  });
});
