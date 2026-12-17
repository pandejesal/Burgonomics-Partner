import type { NavigateFunction } from 'react-router-dom';

/**
 * Whether react-router's own history stack has a previous entry.
 * Reads `history.state.idx` (written by react-router) instead of
 * `history.length`, which is >1 on a HashRouter cold start even with a
 * single app entry — that lie is what made Android BACK appear dead.
 */
export function canGoBackInApp(win: Window = window): boolean {
  try {
    const state = win.history.state as { idx?: unknown } | null;
    return typeof state?.idx === 'number' && state.idx > 0;
  } catch {
    return false;
  }
}

/**
 * Detail-page back arrow: go back through history when there is somewhere
 * to go (restoring list filters/search held in the URL), otherwise replace
 * to the list route. Pushing the list route created a forward history entry
 * Android BACK then walked back into the detail page — a loop.
 */
export function navigateBackOrReplace(
  navigate: NavigateFunction,
  fallbackPath: string,
  win: Window = window,
): void {
  if (canGoBackInApp(win)) {
    navigate(-1);
  } else {
    navigate(fallbackPath, { replace: true });
  }
}
