import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * I4 (session 20261129, cross-cutting verification, Medium): icon-only buttons
 * must carry an accessible name.
 *
 * The round-2 scan found fourteen `<button>` elements whose only child was an
 * icon and which had no `aria-label`/`title`; thirteen of them were modal close
 * buttons (`onClick={onClose}`). A screen reader announced them as "button".
 * This scans the source so a new one fails here instead of in an audit.
 *
 * A button counts as named when it has `aria-label`, `aria-labelledby` or
 * `title`, or when it renders text of its own (tags stripped; a
 * `<span className="sr-only">` label counts). A button that spreads caller
 * props (`{...props}`, the `ui/Button` primitive) is skipped: its name comes
 * from the call site.
 */
const SRC = join(process.cwd(), "src");

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (/node_modules|dist|\.git/.test(entry)) continue;
      tsxFiles(full, out);
    } else if (/\.tsx$/.test(entry) && !/\.test\./.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Index just past the `>` that closes the JSX tag opening at `start`, honouring
 * `{...}` expressions and quoted strings. A plain regex stops at the first `>`,
 * and the `=>` of `onClick={() => ...}` contains one: the round-3 scanner read
 * the rest of the tag as button TEXT and passed unnamed icon buttons (the
 * order-stepper circles were missed exactly this way).
 */
function tagEnd(source: string, start: number): { end: number; selfClosing: boolean } {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) {
      return { end: i + 1, selfClosing: source[i - 1] === "/" };
    }
  }
  return { end: source.length, selfClosing: false };
}

/** Removes JSX comments and every tag (brace-aware), leaving text and `{expr}`. */
function visibleText(inner: string): string {
  const noComments = inner.replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "");
  let out = "";
  for (let i = 0; i < noComments.length; ) {
    if (noComments[i] === "<") {
      i = tagEnd(noComments, i).end;
    } else {
      out += noComments[i];
      i++;
    }
  }
  return out.replace(/&[a-z]+;/g, "").trim();
}

function unnamedButtons(source: string): number[] {
  const lines: number[] = [];
  const open = /<button\b/g;
  let match: RegExpExecArray | null;
  while ((match = open.exec(source))) {
    const { end, selfClosing } = tagEnd(source, match.index);
    const attrs = source.slice(match.index + "<button".length, end - 1);
    let inner = "";
    if (!selfClosing) {
      const close = source.indexOf("</button>", end);
      inner = close === -1 ? "" : source.slice(end, close);
    }
    if (attrs.includes("{...")) continue; // caller-supplied props
    if (/aria-label|aria-labelledby|\btitle=/.test(attrs)) continue;
    if (visibleText(inner) === "") lines.push(source.slice(0, match.index).split("\n").length);
  }
  return lines;
}

describe("the scanner itself (regression for its round-3 blind spot)", () => {
  it("does not let an arrow function inside onClick pass as button text", () => {
    const sample = `<button onClick={() => go(x)} className="p-2">\n  <Icon />\n</button>`;
    expect(unnamedButtons(sample)).toEqual([1]);
  });

  it("accepts visible text, a {label} expression, aria-label and spread props", () => {
    expect(unnamedButtons(`<button onClick={() => a()}>Save</button>`)).toEqual([]);
    expect(unnamedButtons(`<button onClick={() => a()}>{label}</button>`)).toEqual([]);
    expect(unnamedButtons(`<button aria-label="Close" onClick={() => a()}><X /></button>`)).toEqual([]);
    expect(unnamedButtons(`<button {...props} />`)).toEqual([]);
  });

  it("ignores JSX comments when deciding whether a button has text", () => {
    expect(unnamedButtons(`<button onClick={f}>{/* icon only */}<X /></button>`)).toEqual([1]);
  });
});

describe("icon-only buttons have an accessible name (I4)", () => {
  it("finds none unnamed in src", () => {
    const offenders: string[] = [];
    for (const file of tsxFiles(SRC)) {
      const source = readFileSync(file, "utf8");
      for (const line of unnamedButtons(source)) {
        offenders.push(`${relative(process.cwd(), file)}:${line}`);
      }
    }
    expect(
      offenders,
      `unnamed icon-only buttons:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });
});
