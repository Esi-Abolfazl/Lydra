import { describe, expect, it } from "vitest";
import { attentionFor } from "./attention";
import { HOME, NOW, WORK } from "./test/fixtures";
import type { AccountStatus, LimitRow } from "./types";

const row = (over: Partial<LimitRow>): LimitRow => ({ ...WORK.limits[0], ...over });
const acct = (over: Partial<AccountStatus>): AccountStatus => ({ ...WORK, at: NOW - 1000, limits: [], split: null, ...over });

describe("attention", () => {
  it("is empty for a fresh account with low use", () => {
    expect(attentionFor(acct({ limits: [row({ pct: 10 })] }))).toEqual([]);
  });

  it("flags a used-up window with its reset", () => {
    const [x] = attentionFor(acct({ limits: [row({ pct: 100, alert: "hot", leftMs: 3_720_000 })] }));
    expect(x).toMatchObject({ kind: "out", text: "5-hour used up · resets in 1 h 2 min" });
  });

  it("flags a used-up window without a reset time (history source)", () => {
    const [x] = attentionFor(acct({ limits: [row({ pct: 100, alert: "hot", leftMs: null })] }));
    expect(x.text).toBe("5-hour used up");
  });

  it("flags a nearly used-up window at the hot alert (85%)", () => {
    const [x] = attentionFor(acct({ limits: [row({ pct: 90, alert: "hot", leftMs: 3_720_000 })] }));
    expect(x).toMatchObject({ kind: "nearly", text: "5-hour at 90% · resets in 1 h 2 min" });
  });

  it("says nothing for a warn-level window (60%): only out and nearly out count", () => {
    expect(attentionFor(acct({ limits: [row({ pct: 64, alert: "warn" })] }))).toEqual([]);
  });

  it("never flags an old reading: an idle account's numbers are still right", () => {
    for (const source of ["usage-band", "history"] as const) {
      expect(attentionFor(acct({ source, at: NOW - 30 * 86_400_000 }))).toEqual([]);
    }
  });

  it("tells an unresolved account to sign in, and nothing else", () => {
    const a = acct({ resolved: false, state: "no_data", at: null });
    expect(attentionFor(a)).toEqual([
      { kind: "unresolved", text: "Sign in to this account in Claude" },
    ]);
  });

  it("says nothing about an account with no reading yet", () => {
    expect(attentionFor(HOME)).toEqual([]);
  });

  it("puts a used-up window before a nearly used-up one", () => {
    const a = acct({ limits: [row({ pct: 90, alert: "hot" }), row({ kind: "seven_day", label: "7-day", pct: 100, alert: "hot" })] });
    expect(attentionFor(a).map((i) => i.kind)).toEqual(["out", "nearly"]);
  });

});
