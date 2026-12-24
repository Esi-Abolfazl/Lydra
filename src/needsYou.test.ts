import { expect, it } from "vitest";
import { needsYou } from "./needsYou";
import { HOME, payload, WORK } from "./test/fixtures";
import type { HubChannel, HubJob, Machine } from "./types";

const machine = (name: string | null, state: Machine["state"]): Machine => ({ name, url: null, fingerprint: null, state, owner: true });
const job = (name: string, state: HubJob["job"]["state"], lastExit: string | null, at = "2026-12-24T10:00:00Z", change: HubJob["change"] = null): HubJob => ({
  job: { name, schedule: { every: "1h" }, cmd: ["x"], cwd: null, env: {}, timeoutSecs: 60, state, createdBy: "agent" },
  specHash: null, change, running: false,
  run: { lastRunAt: lastExit === null ? null : at, lastExit, nextRunAt: null, interrupted: false },
});
const result = (at: string, error: string | null) => ({ at, ok: error === null, error });
const channel = (name: string, test: string | null, delivery: string | null, testAt = "2026-12-24T09:00:00Z"): HubChannel => ({
  name, kind: "telegram", default: "all", level: "all", secret: true, storedFor: [],
  lastTest: result(testAt, test), lastDelivery: result("2026-12-24T10:00:00Z", delivery),
});

it("lists what needs the owner, in order, and nothing that solves itself", () => {
  const items = needsYou({
    status: payload([WORK, { ...HOME, resolved: false }], { sync: { atMs: 1, ok: false, dry: false }, syncLine: "Sync failed", error: "bad file", taskWarnings: ["Task twice", "Task twice"] }),
    view: { machines: [machine(null, "down"), machine("nas", "online"), machine("pi", "pin"), machine("off", "offline"), machine("odd", "error")], lastRead: {}, readIds: {}, daemon: "turnedOff" },
    jobs: {
      nas: [
        job("old-fail", "enabled", "1", "2026-12-24T08:00:00Z"), job("new-fail", "enabled", "timeout", "2026-12-24T09:00:00Z"),
        job("off-fail", "disabled", "1"), job("stopped", "enabled", "stopped"), job("fine", "enabled", "0"),
        job("wait", "pending", null), job("edited", "enabled", "0", undefined, { job: job("edited", "enabled", null).job, addedBy: null, created: "x", hash: "h" }),
      ],
      off: [job("unreadable", "pending", null)],
    },
    channels: {
      nas: [
        channel("phone", null, "status:401"), channel("hook", null, "status:503"), channel("slow", null, "timeout"),
        channel("fixed", null, "no-chat", "2026-12-24T11:00:00Z"),
      ],
    },
  });
  expect(items.map((i) => i.id)).toEqual([
    "hub/./hub", "approval/nas/wait", "change/nas/edited", "job/nas/new-fail", "job/nas/old-fail", "channel/nas/phone",
    "machine/pi/pi", "signin/./home", "sync/./sync", "file/./accounts.json", "task/./Task twice",
  ]);
  // Two equal task warnings are one item.
  expect(items.filter((i) => i.type === "task")).toHaveLength(1);
});
