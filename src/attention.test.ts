import { describe, expect, it } from "vitest";
import { attention, attentionFor, taskItems } from "./attention";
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
    expect(x).toMatchObject({ kind: "out", accountName: "Work", text: "5-hour limit is used up · resets in 1h 2m" });
  });

  it("flags a used-up window without a reset time (history source)", () => {
    const [x] = attentionFor(acct({ limits: [row({ pct: 100, alert: "hot", leftMs: null })] }));
    expect(x.text).toBe("5-hour limit is used up");
  });

  it("flags a nearly used-up window at the hot alert (85%)", () => {
    const [x] = attentionFor(acct({ limits: [row({ pct: 90, alert: "hot" })] }));
    expect(x).toMatchObject({ kind: "nearly", text: "5-hour limit is nearly used up · 90%" });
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
      { accountId: "work", accountName: "Work", kind: "unresolved", text: "Sign in to this account in Claude" },
    ]);
  });

  it("says nothing about an account with no reading yet", () => {
    expect(attentionFor(HOME)).toEqual([]);
  });

  it("orders the most urgent first across accounts", () => {
    const nearly = acct({ id: "a", name: "A", limits: [row({ pct: 90, alert: "hot" })] });
    const out = acct({ id: "b", name: "B", limits: [row({ pct: 100, alert: "hot" })] });
    const unresolved = acct({ id: "c", name: "C", resolved: false });
    expect(attention([nearly, out, unresolved]).map((i) => i.kind)).toEqual(["unresolved", "out", "nearly"]);
  });
});

describe("taskItems", () => {
  it("turns each warning line into one item with no account name", () => {
    const items = taskItems(["Task A is on in X and Y. It runs twice.", "Task B is in an old account folder of X. It never runs."]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: "task", accountName: "", text: "Task A is on in X and Y. It runs twice." });
  });

  it("is empty without warnings", () => {
    expect(taskItems([])).toEqual([]);
  });
});
