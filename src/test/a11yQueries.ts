/**
 * DOM-only role/name queries for the dialog accessibility suites.
 *
 * The partner test harness has no @testing-library dependency (suites drive
 * `createRoot` and query the DOM directly), so this module implements the
 * narrow slice of ARIA the dialog contracts assert:
 *
 *  - `roleOf` — the explicit `role` attribute, otherwise the implicit role of
 *    the handful of native elements the dialogs use;
 *  - `resolveAccessibleName` — `aria-labelledby` -> `aria-label` ->
 *    associated `<label>` -> text content;
 *  - `getByRole` / `queryByRole` — the queries the audit findings are written
 *    in. `getByRole` throws when the match count is not exactly one, so a
 *    missing role or an overridden name fails the assertion instead of
 *    silently returning undefined.
 *
 * Test-support only: nothing in `src` imports this module.
 */

const IMPLICIT_INPUT_ROLES: Record<string, string | undefined> = {
  button: 'button',
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  search: 'searchbox',
  submit: 'button',
  text: 'textbox',
};

function elementWithId(root: ParentNode, id: string): Element | null {
  return Array.from(root.querySelectorAll('[id]')).find((element) => element.id === id) ?? null;
}

/** `<label for>` targets plus labels that wrap the control. */
export function labelsFor(element: Element): HTMLLabelElement[] {
  const documentRoot = element.ownerDocument;
  if (!documentRoot) return [];
  return Array.from(documentRoot.querySelectorAll('label')).filter(
    (label) =>
      (element.id !== '' && label.htmlFor === element.id) || label.contains(element),
  );
}

export function resolveAccessibleName(element: Element, root: ParentNode): string {
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) {
    const name = labelledBy
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => (elementWithId(root, id)?.textContent ?? '').trim())
      .filter(Boolean)
      .join(' ');
    if (name) return name;
  }

  const ariaLabel = element.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel;

  const label = labelsFor(element)[0];
  if (label) return (label.textContent ?? '').trim();

  // A group's name comes from its first <legend>, not from all its children.
  if (element.tagName === 'FIELDSET') {
    const legend = Array.from(element.children).find((child) => child.tagName === 'LEGEND');
    if (legend) return (legend.textContent ?? '').trim();
  }

  return (element.textContent ?? '').trim();
}

export function roleOf(element: Element): string | null {
  const explicit = element.getAttribute('role');
  if (explicit) return explicit.trim().split(/\s+/)[0] ?? null;

  switch (element.tagName) {
    case 'BUTTON':
      return 'button';
    case 'SELECT':
      return 'combobox';
    case 'FIELDSET':
      return 'group';
    case 'TEXTAREA':
      return 'textbox';
    case 'INPUT':
      return IMPLICIT_INPUT_ROLES[(element as HTMLInputElement).type] ?? null;
    case 'A':
      return element.hasAttribute('href') ? 'link' : null;
    default:
      return null;
  }
}

interface RoleQueryOptions {
  name?: string | RegExp;
}

export function getAllByRole(
  root: ParentNode,
  role: string,
  { name }: RoleQueryOptions = {},
): Element[] {
  const candidates = Array.from(root.querySelectorAll('*')).filter(
    (element) => roleOf(element) === role,
  );
  if (name === undefined) return candidates;

  return candidates.filter((element) => {
    const resolved = resolveAccessibleName(element, root);
    return typeof name === 'string' ? resolved === name : name.test(resolved);
  });
}

function describeQuery(role: string, name: string | RegExp | undefined): string {
  return name === undefined ? `role="${role}"` : `role="${role}" named ${String(name)}`;
}

export function queryByRole(
  root: ParentNode,
  role: string,
  options: RoleQueryOptions = {},
): Element | null {
  return getAllByRole(root, role, options)[0] ?? null;
}

/**
 * Exactly-one match or a thrown error that prints what WAS found — a failing
 * assertion then reads "no dialog, found: ''" instead of "undefined is not an
 * element".
 */
export function getByRole(
  root: ParentNode,
  role: string,
  options: RoleQueryOptions = {},
): Element {
  const matches = getAllByRole(root, role, options);
  if (matches.length === 1) return matches[0];

  const found = Array.from(root.querySelectorAll('*'))
    .filter((element) => roleOf(element) === role)
    .map((element) => `<${element.tagName.toLowerCase()}> "${resolveAccessibleName(element, root)}"`)
    .join(', ');

  throw new Error(
    `Expected exactly one element for ${describeQuery(role, options.name)}, found ${matches.length}. ` +
      `Rendered ${role} elements: ${found || '(none)'}`,
  );
}
