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

function unnamedButtons(source: string): number[] {
  const lines: number[] = [];
  const re = /<button\b([\s\S]*?)>([\s\S]*?)<\/button>|<button\b([^>]*?)\/>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) {
    const attrs = match[1] ?? match[3] ?? "";
    const inner = match[2] ?? "";
    if (attrs.includes("{...")) continue; // caller-supplied props
    if (/aria-label|aria-labelledby|\btitle=/.test(attrs)) continue;
    const text = inner
      .replace(/<[^>]*>/g, "")
      .replace(/&[a-z]+;/g, "")
      .trim();
    if (text === "")
      lines.push(source.slice(0, match.index).split("\n").length);
  }
  return lines;
}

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
