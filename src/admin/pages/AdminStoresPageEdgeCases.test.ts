import { describe, it, expect } from "vitest";
import { parseCoord, escapeCsvField, buildNewStore } from "./AdminStoresPage";

// Edge cases: coordinates outside the valid axis range (or non-decimal text
// Number() accepts) must become honestly "not pinned" (null), never a fake
// pin; exported CSV cells must not execute as spreadsheet formulas.
describe("parseCoord: axis range + plain-decimal validation", () => {
  it("accepts in-range coordinates on each axis", () => {
    expect(parseCoord("23.034362", "lat")).toBe(23.034362);
    expect(parseCoord(-90, "lat")).toBe(-90);
    expect(parseCoord("72.5548094", "lng")).toBe(72.5548094);
    expect(parseCoord(180, "lng")).toBe(180);
  });

  it("rejects finite but impossible coordinates per axis", () => {
    expect(parseCoord("999", "lat")).toBeNull();
    expect(parseCoord("90.0001", "lat")).toBeNull();
    expect(parseCoord(-91, "lat")).toBeNull();
    expect(parseCoord("181", "lng")).toBeNull();
    expect(parseCoord(999, "lng")).toBeNull();
  });

  it("rejects hex/Infinity/garbage that Number() would otherwise accept", () => {
    expect(parseCoord("0x10", "lng")).toBeNull();
    expect(parseCoord("Infinity", "lat")).toBeNull();
    expect(parseCoord("23abc", "lat")).toBeNull();
    expect(parseCoord("", "lat")).toBeNull();
    expect(parseCoord(null, "lng")).toBeNull();
  });

  it("buildNewStore leaves an impossible pin unpinned instead of persisting it", () => {
    const store = buildNewStore(
      {
        name: "Burgonomics Edge",
        city: "Ahmedabad",
        area: "Satellite",
        address: "1 Test Road",
        phone: "+91 78781 82109",
        lat: "999",
        lng: "72.5548094",
      },
      [],
    );
    expect(store.lat).toBeNull();
    expect(store.lng).toBe(72.5548094);
  });
});

describe("escapeCsvField: quoting + formula-injection neutralisation", () => {
  it("neutralises leading formula triggers, even after whitespace", () => {
    expect(escapeCsvField("=2+5+cmd|' /C calc'!A0")).toBe("'=2+5+cmd|' /C calc'!A0");
    expect(escapeCsvField("  @SUM(A1:A9)")).toBe("'  @SUM(A1:A9)");
    expect(escapeCsvField("+91 78781 82109")).toBe("'+91 78781 82109");
    expect(escapeCsvField("-2+3+cmd")).toBe("'-2+3+cmd");
  });

  it("leaves plain text and plain (negative) numbers unchanged", () => {
    expect(escapeCsvField("Burgonomics Satellite")).toBe("Burgonomics Satellite");
    expect(escapeCsvField(-123)).toBe("-123");
    expect(escapeCsvField(null)).toBe("");
    expect(escapeCsvField(undefined)).toBe("");
  });

  it("quotes commas, quotes, LF and CR so rows cannot split", () => {
    expect(escapeCsvField('A, "B"')).toBe('"A, ""B"""');
    expect(escapeCsvField("line1\rline2")).toBe('"line1\rline2"');
    expect(escapeCsvField("line1\nline2")).toBe('"line1\nline2"');
  });
});
