import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import AccountCard, { displayOrder, type Props } from "./AccountCard";
import type { GroupInfo } from "./MoveTo";
import { HOME, NOW, WORK } from "../test/fixtures";

describe("displayOrder", () => {
  it("puts 5-hour, then 7-day, then per-model rows, keeping their order", () => {
    const rows = [{ kind: "five_hour" }, { kind: "seven_day_fable" }, { kind: "seven_day_opus" }, { kind: "seven_day" }];
    expect(displayOrder(rows).map((r) => r.kind)).toEqual(["five_hour", "seven_day", "seven_day_fable", "seven_day_opus"]);
  });
});

const noop = () => {};
const base = {
  nowMs: NOW,
  opening: false,
  onOpen: noop,
  onSaveFrame: async () => null,
  onRemove: async () => null,
  otherRunning: false,
  groups: [] as GroupInfo[],
  canMove: false,
  onSetGroup: async () => null,
};

/** AccountCard with the open state its parent (App) owns. */
function Card(p: Partial<Props> & { a: Props["a"] }) {
  const [open, setOpen] = useState(false);
  return <AccountCard {...base} open={open} onToggle={() => setOpen((o) => !o)} {...p} />;
}

const TASK = { id: "t1", name: "Daily report", enabled: true, kind: "code" as const, lastRunAt: "2026-10-14T11:00:00.000Z", fireAt: null, cron: "0 9 * * *", stale: false };
/** The row's expand toggle: the first button that reports aria-expanded. */
const expandToggle = () => screen.getAllByRole("button", { expanded: false })[0];
const NOTE = "Quit your other Claude windows before you sign in. The sign-in can open in another account.";

describe("AccountCard", () => {
  it("renders the card from a fixture status", () => {
    render(<Card a={WORK} />);
    expect(screen.getByRole("group", { name: "Work account" })).toBeInTheDocument();
    expect(screen.getByText("WORK")).toBeInTheDocument();
    expect(screen.getByText("Max")).toBeInTheDocument();
    expect(screen.getByText("Updated 4 min ago")).toBeInTheDocument();
    const open = screen.getByRole("button", { name: "Open Work, 2 new" });
    expect(within(open).getByText("2")).toBeInTheDocument();
    // The row toggle opens the details and back; closed details are inert, and the open row drops its mini meters.
    const toggle = expandToggle();
    const item = toggle.closest("li")!;
    const detail = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(detail).toHaveAttribute("inert");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(item).toHaveAttribute("data-open");
    expect(detail).not.toHaveAttribute("inert");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(item).not.toHaveAttribute("data-open");
    expect(detail).toHaveAttribute("inert");
  });

  it("shows a Use next badge only on the chosen account", () => {
    const { rerender } = render(<Card a={WORK} />);
    expect(screen.queryByText("Use next")).not.toBeInTheDocument();
    rerender(<Card a={{ ...WORK, useNext: true }} />);
    expect(screen.getByText("Use next")).toHaveClass("use-next");
    rerender(<Card a={WORK} />);
    expect(screen.queryByText("Use next")).not.toBeInTheDocument();
  });

  it("shows each limit row with its percent and reset", () => {
    render(<Card a={WORK} />);
    const five = screen.getByTestId("limit-five_hour");
    expect(within(five).getByText("5-hour")).toBeInTheDocument();
    expect(within(five).getByText("22%")).toBeInTheDocument();
    expect(within(five).getByText("Resets in 1h 29m")).toBeInTheDocument();
    expect(within(five).getByRole("meter", { name: "5-hour" })).toHaveAttribute("aria-valuetext", "22% used, resets in 1h 29m");
    const week = screen.getByTestId("limit-seven_day");
    expect(within(week).getByText("41%")).toHaveClass("warn");
    expect(screen.getByText("Full in ~2h, before the reset.")).toBeInTheDocument();
  });

  it("splits the 7-day bar: every share, then other models, with a hatched part", () => {
    render(<Card a={WORK} />);
    expect(screen.getByText("Fable 7% and other models 34%.")).toBeInTheDocument();
    const week = screen.getByTestId("limit-seven_day");
    const hatch = within(week).getByTestId("hatch");
    // 7% of the bar, inside a 41% fill: 7 / 41 of the fill.
    expect(parseFloat(hatch.style.width)).toBeCloseTo((7 / 41) * 100, 1);
    // The per-model row has no split of its own.
    expect(within(screen.getByTestId("limit-seven_day_fable")).queryByTestId("hatch")).toBeNull();
  });

  it("lists several shares in file order", () => {
    const a = { ...WORK, split: { shares: [{ label: "Fable", pct: 7 }, { label: "Opus", pct: 2 }], restPct: 32 } };
    render(<Card a={a} />);
    expect(screen.getByText("Fable 7%, Opus 2% and other models 32%.")).toBeInTheDocument();
  });

  it("marks a hot row and shows the elapsed-window tick", () => {
    const a = { ...WORK, limits: [{ ...WORK.limits[0], pct: 92, alert: "hot" as const }], split: null };
    render(<Card a={a} />);
    const row = screen.getByTestId("limit-five_hour");
    expect(within(row).getByText("92%")).toHaveClass("hot");
    expect(within(row).getByTestId("tick").style.left).toBe("70.33%");
  });

  it("shows an empty line instead of limits when there is no data", () => {
    render(<Card a={HOME} />);
    expect(screen.getByText("No data yet · open this account once")).toBeInTheDocument();
    expect(screen.getByText("Home")).toBeInTheDocument();
    expect(screen.queryByText(/^Updated/)).toBeNull();
    expect(screen.getByRole("button", { name: "Open Home" })).toBeInTheDocument();
  });

  it("shows an old reading's age as a quiet line, without any warning", () => {
    render(<Card a={{ ...WORK, at: NOW - 3 * 3_600_000 }} />);
    expect(screen.getByText("Updated 3 h ago")).toBeInTheDocument();
  });

  it("an account that is not signed in yet says so on its card", () => {
    render(<Card a={{ ...HOME, resolved: false }} />);
    expect(screen.getByText("Sign in to this account in Claude")).toBeInTheDocument();
    expect(screen.queryByText(/No data yet/)).toBeNull();
  });

  describe("remove from Lydra", () => {
    const edit = () => fireEvent.click(expandToggle());

    it("asks first, with the folder-stays line, and Keep backs out", () => {
      const onRemove = vi.fn().mockResolvedValue(null);
      render(<Card a={WORK} onRemove={onRemove} />);
      edit();
      fireEvent.click(screen.getByRole("button", { name: "Remove from Lydra" }));
      expect(screen.getByText("Remove WORK from Lydra?")).toBeInTheDocument();
      expect(onRemove).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Keep" }));
      expect(screen.queryByText(/Remove WORK from Lydra\?/)).toBeNull();
      expect(screen.getByRole("button", { name: "Remove from Lydra" })).toBeInTheDocument();
    });

    it("removes only after the confirm", async () => {
      const onRemove = vi.fn().mockResolvedValue(null);
      render(<Card a={WORK} onRemove={onRemove} />);
      edit();
      fireEvent.click(screen.getByRole("button", { name: "Remove from Lydra" }));
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      await waitFor(() => expect(onRemove).toHaveBeenCalledWith("work", false));
    });

    it("shows the backend's reason when the removal fails", async () => {
      const onRemove = vi.fn().mockResolvedValue("A sync is running. Try again in a moment.");
      render(<Card a={WORK} onRemove={onRemove} />);
      edit();
      fireEvent.click(screen.getByRole("button", { name: "Remove from Lydra" }));
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      expect(await screen.findByText("A sync is running. Try again in a moment.")).toBeInTheDocument();
    });

    it("is not offered for the default account", () => {
      render(<Card a={{ ...WORK, removable: false }} />);
      edit();
      expect(screen.queryByRole("button", { name: "Remove from Lydra" })).toBeNull();
    });
  });

  it("says when the usage file is unreadable", () => {
    render(<Card a={{ ...HOME, state: "unreadable" }} />);
    expect(screen.getByText("Usage file unreadable · open this account once")).toBeInTheDocument();
  });

  it("Open calls back with the account id", () => {
    const onOpen = vi.fn();
    render(<Card a={WORK} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: "Open Work, 2 new" }));
    expect(onOpen).toHaveBeenCalledWith("work");
  });

  it("the opening state disables the button, and an error shows on its own line", () => {
    const { rerender } = render(<Card a={WORK} opening />);
    const busy = screen.getByRole("button", { name: "Opening Work" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveTextContent("Opening…");
    rerender(<Card a={WORK} openError="Claude did not quit in 30 s. Quit it to load new sessions." />);
    expect(screen.getByText("Claude did not quit in 30 s. Quit it to load new sessions.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Work, 2 new" })).toBeEnabled();
  });

  describe("frame editor", () => {
    const edit = () => {
      fireEvent.click(expandToggle());
      fireEvent.click(screen.getByRole("button", { name: "Edit label and color" }));
    };

    it("opens from the edit button with the current label and color", () => {
      render(<Card a={WORK} />);
      expect(screen.queryByLabelText("Label")).toBeNull();
      edit();
      expect(screen.getByLabelText("Label")).toHaveValue("WORK");
      expect(screen.getByRole("button", { name: "purple" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getAllByRole("button", { pressed: false })).toHaveLength(8);
    });

    it("blocks a label with a colon or comma, or over 16 characters", () => {
      render(<Card a={WORK} />);
      edit();
      const input = screen.getByLabelText("Label");
      for (const bad of ["a:b", "a,b", "x".repeat(17)]) {
        fireEvent.change(input, { target: { value: bad } });
        expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
        expect(screen.getByText("Up to 16 characters, no : or ,")).toBeInTheDocument();
      }
      fireEvent.change(input, { target: { value: "ok" } });
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    });

    it("counts an emoji as two units, like usage-band", () => {
      render(<Card a={WORK} />);
      edit();
      fireEvent.change(screen.getByLabelText("Label"), { target: { value: "🙂".repeat(8) } });
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
      fireEvent.change(screen.getByLabelText("Label"), { target: { value: "🙂".repeat(9) } });
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    });

    it("saves the label and color, then closes", async () => {
      const onSaveFrame = vi.fn().mockResolvedValue(null);
      render(<Card a={WORK} onSaveFrame={onSaveFrame} />);
      edit();
      fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Client" } });
      fireEvent.click(screen.getByRole("button", { name: "teal" }));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(onSaveFrame).toHaveBeenCalledWith("work", "#0d9488", "Client"));
      await waitFor(() => expect(screen.queryByLabelText("Label")).toBeNull());
    });

    it("keeps the editor open and shows the error when saving fails", async () => {
      const onSaveFrame = vi.fn().mockResolvedValue("Sign in to this account in Claude first.");
      render(<Card a={WORK} onSaveFrame={onSaveFrame} />);
      edit();
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(await screen.findByText("Sign in to this account in Claude first.")).toBeInTheDocument();
      expect(screen.getByLabelText("Label")).toBeInTheDocument();
      // Back out of the error state: the next edit saves again.
      fireEvent.change(screen.getByLabelText("Label"), { target: { value: "B" } });
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    });
  });

  it("warns on an unresolved card while another account runs", () => {
    render(<Card a={{ ...HOME, resolved: false }} otherRunning />);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it("hides the sign-in note when no other account runs", () => {
    render(<Card a={{ ...HOME, resolved: false }} />);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("hides the sign-in note on a resolved account", () => {
    render(<Card a={HOME} otherRunning />);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("shows no tasks line without tasks", () => {
    render(<Card a={WORK} />);
    expect(screen.queryByRole("button", { name: /Scheduled tasks/ })).toBeNull();
  });

  it("collapses the tasks and expands to name, state, schedule and last run", () => {
    const stale = { ...TASK, id: "t2", name: "Old job", stale: true };
    const once = { ...TASK, id: "t3", name: "One shot", enabled: false, cron: null, fireAt: 1_800_000_000_000 };
    render(<Card a={{ ...WORK, tasks: [TASK, stale, once] }} />);
    const line = screen.getByRole("button", { name: "Scheduled tasks (3)" });
    expect(line).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Daily report")).toBeNull();
    fireEvent.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    const item = screen.getByText("Daily report").closest("li")!;
    expect(within(item).getByText("On")).toBeInTheDocument();
    expect(within(item).getByText("0 9 * * *")).toBeInTheDocument();
    expect(within(item).getByText("Last run 2 d ago")).toBeInTheDocument();
    expect(within(screen.getByText("Old job").closest("li")!).getByText("Old account folder · never runs")).toBeInTheDocument();
    const o = screen.getByText("One shot").closest("li")!;
    expect(within(o).getByText("Off")).toBeInTheDocument();
    expect(within(o).getByText(/^Once /)).toBeInTheDocument();
    fireEvent.click(line);
    expect(screen.queryByText("Daily report")).toBeNull();
  });

  it("moving into a group that has other accounts asks first and moves only on Move", async () => {
    const onSetGroup = vi.fn().mockResolvedValue(null);
    const groups = [{ name: "Team", members: [{ id: "home", name: "Home" }, { id: "lab", name: "Lab" }] }];
    render(<Card a={WORK} groups={groups} canMove onSetGroup={onSetGroup} />);
    fireEvent.click(expandToggle());
    fireEvent.click(screen.getByRole("button", { name: "Move to" }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Move WORK to" })).getByRole("menuitemradio", { name: /Team/ }));
    expect(screen.getByText("Move WORK to Team? WORK, Home and Lab will share sessions.")).toBeInTheDocument();
    expect(onSetGroup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(onSetGroup).toHaveBeenCalledWith("work", "Team"));
  });
});
