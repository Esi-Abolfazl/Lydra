// The two promises of Retro's window: nothing is applied before the confirm, and a poll keeps typed text.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { payload, WORK } from "../test/fixtures";
import type { ReviewBox, ReviewSent } from "../types";

const box = (id: string, summary: string): ReviewBox => ({
  id, by: "claude", level: "high", mode: "daily", date: "2026-12-28", summary,
  change: [{ kind: "new", text: "New words." }], where: ["~/AGENTS.md"], why: ["Because."], edits: [], files: ["~/AGENTS.md"], cannotApply: null, apply: null,
});

const brand = (proposals: ReviewBox[]) => ({ proposals, saved: [], answered: [], runs: [], reviewed: 0 });

const view = (proposals: ReviewBox[], geminiProposals: ReviewBox[] = []): ReviewSent => ({
  state: "on", problem: null, version: "1.0.0", time: "10:37", nextRunAt: null, reviews: null, brands: null, older: null,
  data: {
    claude: brand(proposals), chatgpt: brand([]), gemini: brand(geminiProposals), running: null,
    config: { limits: { dailyCalls: 15, dailyProposals: 3, weeklyProposals: 7, notesProposals: 10, rulesProposals: 3 }, ranges: { dailyCalls: [1, 30], dailyProposals: [1, 20], weeklyProposals: [1, 20], notesProposals: [1, 20], rulesProposals: [1, 20] }, folders: { workRoots: [], skillRoots: [], ruleFiles: [], excludeRoots: [] }, notices: true, claude: { on: true, model: "opus", effort: "medium" }, chatgpt: { on: false, model: "sol", effort: "medium" }, gemini: { on: geminiProposals.length > 0, model: "pro", effort: "medium" } },
  },
});

/** Opens the place with its two proposals; `ops` collects what the window sent. */
async function open(first = box("a1", "First proposal"), geminiProposals: ReviewBox[] = []) {
  const ops: unknown[] = [];
  const answer = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "get_status") return payload([WORK]);
    if (cmd === "get_settings") return { settings: { autoUpdate: false, logTimeFormat: "day" }, os: "macos", loginAvailable: true, warning: null };
    if (cmd === "hub") throw "No hub in this test.";
    if (cmd !== "review") return answer(cmd, args);
    const { op } = args as { op: { op: string } };
    if (op.op !== "view") ops.push(op);
    return op.op === "view" ? view([first, box("b2", "Second proposal")], geminiProposals) : null;
  });
  // Past the moment in which the pinned buttons ignore a press.
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /^Retro/ }));
  await screen.findByRole("row", { name: /Second proposal/ });
  return ops;
}

afterEach(() => vi.restoreAllMocks());

describe("Retro", () => {
  it("applies nothing before the confirm, and the open proposal after it", async () => {
    window.innerWidth = 1040;
    const ops = await open();
    fireEvent.click(screen.getByRole("row", { name: /Second proposal/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply…" }));
    expect(ops).toEqual([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Apply with Claude" })));
    expect(ops).toEqual([{ op: "apply", id: "b2", by: "claude" }]);
  });

  it("shows every character of the text the owner approves", async () => {
    window.innerWidth = 1040;
    const words = "Allow Bash(rm **) and `src/**`, not Bash(** /tmp) or **this**";
    await open({ ...box("a1", "First proposal"), change: [{ kind: "text", text: words }] });
    expect(document.querySelector(".change")).toHaveTextContent(words);
  });

  it("keeps a typed edit across a poll", async () => {
    window.innerWidth = 1040;
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("What should change?"), { target: { value: "Shorter, please" } });
    const reads = () => vi.mocked(invoke).mock.calls.filter(([c]) => c === "review").length;
    const before = reads();
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(reads()).toBeGreaterThan(before);
    expect(screen.getByLabelText("What should change?")).toHaveValue("Shorter, please");
  });

  it("merges Gemini proposals and applies them with Gemini", async () => {
    window.innerWidth = 1040;
    const gBox: ReviewBox = { ...box("g1", "Gemini rule proposal"), by: "gemini", where: ["~/.gemini/GEMINI.md"], files: ["~/.gemini/GEMINI.md"] };
    const ops = await open(box("a1", "First proposal"), [gBox]);
    fireEvent.click(screen.getByRole("row", { name: /Gemini rule proposal/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply…" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Apply with Gemini" })));
    expect(ops).toEqual([{ op: "apply", id: "g1", by: "gemini" }]);
  });
});
