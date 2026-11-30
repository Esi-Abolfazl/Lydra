import { describe, expect, it } from "vitest";
import parity from "../tests/fixtures/usage-band-parity.json";
import tokens from "./tokens.css?raw";
import { labelOk, meterColor, PALETTE, updatedText } from "./format";

describe("meterColor", () => {
  // Expected values come from running usage-band's own meterColor (hooks/pills.ts:241).
  it("matches usage-band: grey below 60%, then amber to orange to red", () => {
    const cases: [number, string][] = [
      [0, "#9a988f"], [59.9, "#9a988f"], [60, "#f5b544"], [66, "#f49c3f"],
      [72.5, "#f2803a"], [80, "#ec5e3d"], [85, "#e8483f"], [100, "#e8483f"],
    ];
    for (const [pct, hex] of cases) expect(meterColor(pct)).toBe(hex);
  });
});

describe("updatedText", () => {
  const MIN = 60_000;
  it.each([
    [0, "Updated just now"],
    [59_999, "Updated just now"],
    [MIN, "Updated 1 min ago"],
    [59 * MIN, "Updated 59 min ago"],
    [60 * MIN, "Updated 1 h ago"],
    [3 * 60 * MIN, "Updated 3 h ago"],
    [24 * 60 * MIN, "Updated 1 d ago"],
    [5 * 24 * 60 * MIN, "Updated 5 d ago"],
  ])("%i ms old reads %s", (age, want) => {
    expect(updatedText(1_000_000 - age, 1_000_000)).toBe(want);
  });

  it("never reads negative when the clock is behind", () => {
    expect(updatedText(2_000_000, 1_000_000)).toBe("Updated just now");
  });
});

// The palette and the label rule are usage-band's; Rust reads the same fixture (claude::frames tests).
describe("format against the usage-band parity fixture", () => {
  it("has exactly the fixture palette, in order", () => {
    expect(Object.fromEntries(PALETTE)).toEqual(parity.frames.palette);
    expect(PALETTE.map(([n]) => n)).toEqual(Object.keys(parity.frames.palette));
  });

  it("accepts the label of every valid frame file in the fixture", () => {
    const labels = parity.frames.files
      .map((f) => f.parsed as { label?: string } | null)
      .filter((p): p is { label: string } => !!p && typeof p.label === "string")
      .map((p) => p.label);
    expect(labels.length).toBeGreaterThan(0);
    for (const l of labels) expect(labelOk(l), JSON.stringify(l)).toBe(true);
  });

  it("refuses what a frame file may not hold", () => {
    for (const bad of ["a:b", "a,b", "x".repeat(17), "tab\there"]) expect(labelOk(bad), bad).toBe(false);
  });
});

describe("Fable shade", () => {
  it("matches usage-band's FABLE in dark mode (shared fixture)", () => {
    const dark = tokens.match(/--sfab:\s*light-dark\([^,]+,\s*([^)]+)\)/)?.[1].trim();
    expect(dark).toBe(parity.colors.fable);
  });
});
