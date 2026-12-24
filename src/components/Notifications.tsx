// Notifications: what App keeps about them, the filters above the list, and the list with one Tab stop.
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import * as api from "../api";
import { isolate, ranText } from "../format";
import { badgeText, dayText, exitText, failedChannels, hostKey, hostLabel, showOverrides, timeText } from "../hub";
import type { HubNote, Machine } from "../types";
import { unreadOf, type HubData } from "../useHub";
import { ErrorLine } from "./Accounts";
import { HostProblems, OfflineLines, hostsOf, type HostFilter } from "./HubViews";
import { BellIcon, CheckAllIcon, CheckIcon, CircleCheckIcon, CircleXIcon, MoreIcon, TriangleAlertIcon, XIcon } from "./icons";
import Menu from "./Menu";
import { useRoving } from "./useRoving";
import { useSettled } from "./useSettled";
import { Empty, Failed, Loading } from "./Views";

export type Segment = "all" | "unread" | "failed";
export interface NoteFilter {
  seg: Segment;
  text: string;
  source: string | null;
}
const NO_FILTER: NoteFilter = { seg: "all", text: "", source: null };

export interface Note {
  /** `hostKey/id`: stable across polls. */
  key: string;
  n: HubNote;
  m: Machine;
  unread: boolean;
  failed: boolean;
}

export const noteTitle = (n: HubNote) => showOverrides(n.run?.job || (n.title.trim() ? n.title : n.source));
/** lydrad takes changes only from a machine that answers with this app's API. */
const online = (m: Machine) => m.state === "online";
export const awayNote = (m: Machine) =>
  online(m) ? null : m.state === "offline" ? `${hostLabel(m.name)} is offline.` : `Lydra can't change notifications on ${hostLabel(m.name)} now.`;

/** Every machine's notifications, newest first. */
export function notesOf(d: HubData, marked: ReadonlySet<string>): Note[] {
  return (d.view?.machines ?? [])
    .flatMap((m) => {
      const k = hostKey(m.name);
      const unread = new Set(unreadOf(d, k));
      return (d.notes[k] ?? []).map((n) => {
        const key = `${k}/${n.id}`;
        return { key, n, m, unread: unread.has(n) && !marked.has(key), failed: !!n.run || n.level === "error" };
      });
    })
    .sort((a, b) => (a.n.ts < b.n.ts ? 1 : a.n.ts > b.n.ts ? -1 : 0));
}

/** The rows the filters leave. `held` stays in Unread although it was just read. */
export function filterNotes(notes: Note[], { seg, text, source }: NoteFilter, held: string | null): Note[] {
  const find = text.trim().toLowerCase();
  return notes.filter((x) =>
    (seg !== "unread" || x.unread || x.key === held) &&
    (seg !== "failed" || x.failed) &&
    (source === null || x.n.source === source) &&
    (!find || [noteTitle(x.n), x.n.title, x.n.message, x.n.source, x.n.details, x.n.run?.command, ...(x.n.run?.output.map((l) => l.text) ?? [])]
      .some((t) => t?.toLowerCase().includes(find))));
}

/** A failed action, shown in the strip under the list, or with its note's details. */
interface Problem {
  id: number;
  kind: "delete" | "mark" | "clear";
  key?: string;
  text: string;
  /** Its note's details were on screen when it failed: they announce it, else the strip does. */
  inDetails: boolean;
  /** Its note's details showed it since, so the strip does not announce it again. */
  seen?: boolean;
}

/** The same object when nothing goes, so React skips the render. */
const only = <T,>(o: Record<string, T>, keep: (key: string) => boolean): Record<string, T> =>
  Object.keys(o).every(keep) ? o : Object.fromEntries(Object.entries(o).filter(([k]) => keep(k)));

interface Options {
  d: HubData;
  host: HostFilter;
  selected: string | null;
  /** The note whose details are on screen. */
  open: string | null;
  /** Notifications is the place shown: leaving it drops the errors. */
  onPlace: boolean;
  /** Counts clicks and key presses (App). */
  acts: RefObject<number>;
  onDropped: (key: string, ids: string[]) => void;
  refresh: () => void;
  say: (text: string) => void;
}

/** Lives in App, so a filter or a running delete outlasts a visit elsewhere. */
export function useNotes({ d, host, selected, open, onPlace, acts, onDropped, refresh, say }: Options) {
  const [filter, setFilterState] = useState(NO_FILTER);
  /** Read here, before the next poll says so. */
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [held, setHeld] = useState<string | null>(null);
  const [marking, setMarking] = useState(false);
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  /** Newest first. */
  const [problems, setProblems] = useState<Problem[]>([]);
  const [readErrors, setReadErrors] = useState<Record<string, string>>({});
  /** The open "Delete read…" question: the notes it covers, fixed when it opened. */
  const [asking, setAsking] = useState<ReadonlySet<string> | null>(null);
  const [clearing, setClearing] = useState(false);
  const problemId = useRef(0);
  const openNow = useRef(open);
  openNow.current = open;

  const all = notesOf(d, marked);
  const hosts = hostsOf(d, host);
  const covered = all.filter((x) => host === undefined || x.m.name === host);
  const shown = filterNotes(covered, filter, held === selected ? held : null);
  const setFilter = (next: Partial<NoteFilter>) => {
    setHeld(null);
    setFilterState((f) => ({ ...f, ...next }));
  };
  const clearFilter = () => setFilter(NO_FILTER);
  const fail = (key: string, text: string | null) =>
    setReadErrors(({ [key]: _old, ...rest }) => (text === null ? rest : { ...rest, [key]: text }));
  const drop = (gone: (p: Problem) => boolean) => setProblems((list) => (list.some(gone) ? list.filter((p) => !gone(p)) : list));
  const report = (kind: Problem["kind"], text: string, key?: string) => {
    const p = { id: ++problemId.current, kind, key, text, inDetails: !!key && openNow.current === key };
    setProblems((list) => [p, ...list.filter((x) => x.kind !== kind || x.key !== key)]);
  };

  // What is about a note that left goes with it: its mark, its errors.
  useEffect(() => {
    const here = new Set(all.map((x) => x.key));
    setMarked((s) => ([...s].every((k) => here.has(k)) ? s : new Set([...s].filter((k) => here.has(k)))));
    setReadErrors((o) => only(o, (k) => here.has(k)));
    drop((p) => !!p.key && !here.has(p.key));
  }, [d.notes]);
  const anyUnread = covered.some((x) => x.unread);
  useEffect(() => {
    if (!anyUnread) drop((p) => p.kind === "mark");
  }, [anyUnread, problems]);
  useEffect(() => {
    if (onPlace) return;
    setProblems([]);
    setReadErrors({});
  }, [onPlace]);
  useEffect(() => {
    if (problems.some((p) => !p.seen && p.key && p.key === open)) setProblems((list) => list.map((p) => (p.key === open ? { ...p, seen: true } : p)));
  }, [open, problems]);
  useLayoutEffect(() => setAsking(null), [host]);

  const markRead = async (x: Note) => {
    if (!x.unread) return;
    setHeld(x.key);
    setMarked((s) => new Set(s).add(x.key));
    fail(x.key, null);
    try {
      await api.hubMarkNoteRead(x.m.name, x.n.id);
    } catch (e) {
      setMarked((s) => new Set([...s].filter((k) => k !== x.key)));
      fail(x.key, `Could not mark as read: ${e}`);
    }
    refresh();
  };

  const markAll = async () => {
    // What is held now: a notification that arrives during the calls stays unread.
    const targets = hosts.flatMap((m) => {
      const list = d.notes[hostKey(m.name)] ?? [];
      const keys = covered.filter((x) => x.m === m && x.unread).map((x) => x.key);
      return keys.length ? [{ m, id: list[list.length - 1].id, keys }] : [];
    });
    setMarking(true);
    drop((p) => p.kind === "mark");
    const failed: string[] = [];
    for (const { m, id, keys } of targets) {
      try {
        await api.hubMarkRead(m.name, id);
        setMarked((s) => new Set([...s, ...keys]));
      } catch (e) {
        failed.push(targets.length > 1 ? `${hostLabel(m.name)}: ${e}` : String(e));
      }
    }
    setMarking(false);
    if (failed.length) report("mark", `Could not mark as read: ${failed.join(" ")}`);
    else say("All marked as read.");
    refresh();
  };

  /** True once it is gone. A failure keeps it. */
  const remove = async (x: Note) => {
    if (deleting.has(x.key)) return false;
    const named = `“${isolate(noteTitle(x.n))}”`;
    const away = awayNote(x.m);
    if (away) {
      report("delete", `${away.slice(0, -1)}, so ${named} stays.`, x.key);
      return false;
    }
    setDeleting((s) => new Set(s).add(x.key));
    drop((p) => p.kind === "delete" && p.key === x.key);
    let gone = false;
    try {
      await api.hubDeleteNotes(x.m.name, [x.n.id]);
      onDropped(hostKey(x.m.name), [x.n.id]);
      gone = true;
    } catch (e) {
      report("delete", `Could not delete ${named}: ${e}`, x.key);
    }
    setDeleting((s) => new Set([...s].filter((k) => k !== x.key)));
    refresh();
    return gone;
  };

  const read = covered.filter((x) => !x.unread);
  const doable = covered.filter((x) => online(x.m) && (asking ? asking.has(x.key) : !x.unread));
  const names = hosts.filter((m) => doable.some((x) => x.m === m)).map((m) => hostLabel(m.name));
  const skipped = hosts.filter((m) => !online(m) && read.some((x) => x.m === m));
  const askClear = () => {
    drop((p) => p.kind === "clear");
    setAsking(new Set(doable.map((x) => x.key)));
  };

  /** True when the user did nothing while it ran. */
  const clearRead = async () => {
    const start = acts.current;
    setClearing(true);
    let done = 0;
    const failed: string[] = [];
    for (const m of hosts) {
      const ids = doable.filter((x) => x.m === m).map((x) => x.n.id);
      try {
        // lydrad takes at most 2000 IDs a call.
        for (let i = 0; i < ids.length; i += 2000) {
          const part = ids.slice(i, i + 2000);
          await api.hubDeleteNotes(m.name, part);
          onDropped(hostKey(m.name), part);
          done += part.length;
        }
      } catch (e) {
        failed.push(`${hostLabel(m.name)}: ${e}`);
      }
    }
    setClearing(false);
    setAsking(null);
    if (failed.length) report("clear", `Deleted ${done} of ${doable.length}. ${failed.join(" ")}`);
    else say(done === 1 ? "1 notification deleted." : `${done} notifications deleted.`);
    refresh();
    return acts.current === start;
  };

  return {
    all, hosts, covered, shown, filter, setFilter, clearFilter,
    markRead, markAll, marking, remove, deleting, problems, readErrors,
    dismiss: (id: number) => drop((p) => p.id === id),
    asking: asking !== null, askClear, closeClear: () => setAsking(null), clearRead, clearing,
    clear: { count: doable.length, names, skipped, hidden: doable.some((x) => !shown.some((y) => y.key === x.key)) },
  };
}
export type Notes = ReturnType<typeof useNotes>;

/** The toolbar's "Mark all read" and ⋯ with the machine filter and "Delete read…". */
export function NotesTools({ box, wide, machines, host, onHost }: { box: Notes; wide: boolean; machines: Machine[]; host: HostFilter; onHost: (h: HostFilter) => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const off = box.marking || !box.covered.some((x) => x.unread);
  const label = box.marking ? "Marking…" : "Mark all read";
  const item = (text: string, act: () => void, checked?: boolean, disabled = false): ReactNode => (
    <button key={text} type="button" className="mm-item" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} aria-disabled={disabled || undefined}
      onClick={() => { if (disabled) return; close(true); act(); }}>
      <span className="mm-mark">{checked && <CheckIcon />}</span>
      <span className="mm-label">{text}</span>
      <span />
    </button>
  );
  return (
    <>
      <button type="button" className={wide ? "btn" : "icon-btn"} aria-label={wide ? undefined : label} title={wide ? undefined : label} aria-disabled={off || undefined}
        onClick={() => { if (!off) void box.markAll(); }}>
        {wide ? label : <CheckAllIcon />}
      </button>
      <button ref={btn} type="button" className="icon-btn" data-notes-menu aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreIcon />
      </button>
      {open && (
        <Menu anchor={btn} onClose={close} label="More actions" className="more-menu notes-menu">
          {machines.length > 1 && (
            <>
              {item("All machines", () => onHost(undefined), host === undefined)}
              {machines.map((m) => item(hostLabel(m.name), () => onHost(m.name), host === m.name))}
              <div className="mm-sep" role="separator" />
            </>
          )}
          {item("Delete read…", box.askClear, undefined, !box.clear.count || box.clearing)}
        </Menu>
      )}
    </>
  );
}

function ClearBar({ box }: { box: Notes }) {
  const settled = useSettled("asking");
  const { count, names, skipped, hidden } = box.clear;
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  const back = () => document.querySelector<HTMLElement>("[data-notes-menu]")?.focus();
  // Everything it covered left: there is nothing to ask.
  useLayoutEffect(() => {
    if (count || box.clearing) return;
    if (bar.current?.contains(document.activeElement)) back();
    box.closeClear();
  }, [count, box.clearing]);
  return (
    <div className="clear-bar" ref={bar} role="group" aria-labelledby={id}>
      <p id={id}>
        Delete {count} read {count === 1 ? "notification" : "notifications"} on {names.join(" and ")}? This can't be undone.
        {hidden && " This includes ones the filter hides."}
        {skipped.map((m) => ` ${hostLabel(m.name)} ${m.state === "offline" ? "is offline" : "can't be changed now"}. Its notifications stay.`)}
      </p>
      <div className="acts end">
        <button type="button" className="btn" data-cancel="confirm" autoFocus disabled={box.clearing} onClick={() => { back(); box.closeClear(); }}>Cancel</button>
        <button type="button" className="btn danger" aria-disabled={box.clearing || !count || undefined}
          onClick={(e: MouseEvent) => { if (!box.clearing && count && settled(e)) void box.clearRead().then((idle) => { if (idle) back(); }); }}>
          {box.clearing ? "Deleting…" : `Delete ${count}`}
        </button>
      </div>
    </div>
  );
}

const SEGMENTS: [Segment, string][] = [["all", "All"], ["unread", "Unread"], ["failed", "Failed"]];

/** What stays above the scrolled list. */
export function NotesTop({ box, host, onHost }: { box: Notes; host: HostFilter; onHost: (h: HostFilter) => void }) {
  const base = filterNotes(box.covered, { ...box.filter, seg: "all", text: "" }, null);
  const counts: Record<Segment, number> = { all: base.length, unread: base.filter((x) => x.unread).length, failed: base.filter((x) => x.failed).length };
  const chip = (text: string, clear: () => void) => (
    <button type="button" className="btn filter-chip" aria-label={`Remove filter ${text}`} title="Remove filter" onClick={() => { focusFilter(); clear(); }}>
      <span dir="auto">{text}</span>
      <XIcon />
    </button>
  );
  return (
    <div className="list-top">
      {box.asking && <ClearBar box={box} />}
      <div className="segments" role="group" aria-label="Show">
        {SEGMENTS.map(([id, text]) => (
          <button key={id} type="button" aria-pressed={box.filter.seg === id}
            // In one column the second click of a double click on Delete lands here.
            onClick={(e) => { if (e.detail <= 1) box.setFilter({ seg: id }); }}>
            {text} {id !== "all" && counts[id] > 0 && <span className="dim">{badgeText(counts[id])}</span>}
          </button>
        ))}
      </div>
      <input type="search" className="note-filter" aria-label="Filter by text or source" placeholder="Filter by text or source" value={box.filter.text}
        onChange={(e) => box.setFilter({ text: e.target.value })}
        onKeyDown={(e) => { if (e.key === "Escape" && box.filter.text) { e.preventDefault(); box.setFilter({ text: "" }); } }} />
      {(host !== undefined || box.filter.source !== null) && (
        <div className="chips">
          {host !== undefined && chip(hostLabel(host), () => onHost(undefined))}
          {box.filter.source !== null && chip(box.filter.source, () => box.setFilter({ source: null }))}
        </div>
      )}
    </div>
  );
}

const focusFilter = () => document.querySelector<HTMLElement>(".note-filter")?.focus();

/** The newest failure not dismissed, under the list and outside its scroll, so no row moves. The open note's own stays with its details. */
export function NotesStrip({ box, open }: { box: Notes; open: string | null }) {
  const shown = box.problems.filter((x) => !x.key || x.key !== open);
  const p = shown[0];
  const dismiss = () => {
    // Pressed by key, the last one returns to the row it was about.
    if (shown.length === 1 && p.key && document.activeElement?.closest(".footer")) document.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(`note/${p.key}`)}"]`)?.focus();
    box.dismiss(p.id);
  };
  return p ? <ErrorLine id={p.id} text={p.text} quiet={p.inDetails || p.seen} onDismiss={dismiss} /> : null;
}

/** A failed read of the machine list, in the words Needs You uses. */
export function HubReadError({ d, onRetry }: { d: HubData; onRetry: () => void }) {
  if (!d.error) return null;
  const kept = d.view ? `${/[.!?]$/.test(d.error) ? "" : "."} Showing what was read before.` : "";
  return <Failed retry={onRetry}>Could not read the background hub: {d.error}{kept}</Failed>;
}

export function levelOf({ n, failed }: Note) {
  if (failed) return { Icon: CircleXIcon, cls: "hot", label: "Failed" };
  if (n.level === "warning") return { Icon: TriangleAlertIcon, cls: "warn", label: "Warning" };
  if (n.level === "success") return { Icon: CircleCheckIcon, cls: "ok", label: "Success" };
  // Also a level from a newer hub.
  return { Icon: BellIcon, cls: "", label: "Message" };
}

function Row({ x, on, onShow, onBlur }: { x: Note; on: boolean; onShow: (key: string, focus: boolean) => void; onBlur: () => void }) {
  const { n, m } = x;
  const lost = failedChannels(n);
  const { Icon, cls, label } = levelOf(x);
  return (
    <li className="note-li">
      <button type="button" className={`lrow note-row${x.unread ? " unread-row" : ""}`} data-row data-row-id={`note/${x.key}`} aria-current={on || undefined}
        onBlur={onBlur} onClick={(e) => onShow(x.key, e.detail === 0)}>
        <span className="note-dot">{x.unread && <span className="dot unread" role="img" aria-label="Unread" />}</span>
        <span className={`note-ico ${cls}`} role="img" aria-label={label}><Icon /></span>
        <span className="lrow-main">
          <span className="note-top">
            <b className="clamp" dir="auto">{noteTitle(n)}</b>
            <span className="note-time">{timeText(n.ts, new Date(n.ts))}</span>
          </span>
          {n.run ? (
            <span className="lrow-sub">
              <span className="hot-text">Failed, {exitText(n.run.exit, true)}</span> · ran {ranText(n.run.ranSecs)}{m.name && ` · ${m.name}`}
            </span>
          ) : (
            <>
              {n.message && <span className="lrow-sub clamp" dir="auto">{showOverrides(n.message)}</span>}
              <span className="lrow-sub">
                {x.failed && <span className="hot-text">Failed · </span>}
                <span className="mono" dir="auto">{n.source}</span>{m.name && ` · ${m.name}`}
              </span>
            </>
          )}
          {lost.length > 0 && <span className="lrow-sub warn-text">Not delivered to {lost.join(", ")}</span>}
        </span>
      </button>
    </li>
  );
}

interface ListProps {
  box: Notes;
  d: HubData;
  host: HostFilter;
  selected: string | null;
  onSelect: (key: string) => void;
  onShow: (key: string, focus: boolean) => void;
  /** ⌘⌫ on a row. */
  onDelete: (x: Note, repeat: boolean) => void;
  onHost: (h: HostFilter) => void;
  onRetry: () => void;
  onOpenMachines: () => void;
}

/**
 * Rows out of view have an estimated height (content-visibility). The real one comes two frames after a row
 * comes into view, and a scroll that corrects for it can bring more rows in, so `f` runs three times.
 */
const whenSized = (f: () => void, times = 3) =>
  requestAnimationFrame(() => requestAnimationFrame(() => {
    f();
    if (times > 1) whenSized(f, times - 1);
  }));

/** Keeps what the user reads in place when rows arrive above it. WebKit has no scroll anchoring of its own. */
function useAnchor(list: React.RefObject<HTMLElement | null>) {
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const scroller = () => list.current?.closest<HTMLElement>(".list-scroll");
  const topOf = (el: Element, box: Element) => el.getBoundingClientRect().top - box.getBoundingClientRect().top;
  const note = () => {
    const box = scroller();
    if (!box) return;
    // At the top the newest rows are what is read.
    const first = box.scrollTop > 0 ? Array.from(list.current!.querySelectorAll("[data-row]")).find((r) => r.getBoundingClientRect().bottom > box.getBoundingClientRect().top) : undefined;
    anchor.current = first ? { id: first.getAttribute("data-row-id")!, top: topOf(first, box) } : null;
  };
  /** Where the list starts in the scrolled content, and its rows: only a change of either moves what is read. */
  const laid = useRef("");
  useLayoutEffect(() => {
    const box = scroller();
    const was = anchor.current;
    const now = box ? `${Math.round(topOf(list.current!, box) + box.scrollTop)}${Array.from(list.current!.querySelectorAll("[data-row]"), (r) => r.getAttribute("data-row-id")).join(" ")}` : "";
    // Else a scroll that a focus move just made would be undone.
    const row = now !== laid.current && was && box && list.current!.querySelector(`[data-row-id="${CSS.escape(was.id)}"]`);
    laid.current = now;
    // In one column a hidden list has no positions.
    if (row && box!.clientHeight) {
      const hold = () => {
        // A row that left has no place to hold.
        if (row.isConnected) box!.scrollTop += topOf(row, box!) - was!.top;
        return box!.scrollTop;
      };
      // Again when the new rows have their real height, unless something else scrolled since.
      let at = hold();
      whenSized(() => {
        if (box!.scrollTop === at) at = hold();
      });
    }
    note();
  });
  useEffect(() => {
    const box = scroller();
    box?.addEventListener("scroll", note, { passive: true });
    return () => box?.removeEventListener("scroll", note);
  });
}

export function NotesList({ box, d, host, selected, onSelect, onShow, onDelete, onHost, onRetry, onOpenMachines }: ListProps) {
  const roving = useRoving<HTMLUListElement>();
  useAnchor(roving.ref);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancel = () => clearTimeout(timer.current);
  const latest = useRef(box);
  latest.current = box;
  /** The row focused when the window lost focus: its return is not a move, so it does not scroll. */
  const left = useRef<Element | null>(null);
  useEffect(() => {
    const leave = () => (left.current = document.activeElement);
    window.addEventListener("blur", leave);
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      cancel();
      window.removeEventListener("blur", leave);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
    };
  }, []);
  const byKey = (key: string) => latest.current.all.find((x) => x.key === key);
  const keyOf = (el: Element | null) => el?.getAttribute("data-row-id")?.slice("note/".length);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const row = e.target as HTMLElement;
    if (e.key === "Backspace" && e.metaKey) {
      const x = byKey(keyOf(row) ?? "");
      if (!x) return;
      e.preventDefault();
      cancel();
      return onDelete(x, e.repeat);
    }
    roving.onKeyDown(e);
    const key = keyOf(document.activeElement);
    if (document.activeElement === row || !key) return;
    onSelect(key);
    // In one column the details are not on screen, so nothing is read there.
    if (window.innerWidth < 680) return;
    cancel();
    timer.current = setTimeout(() => {
      const x = byKey(key);
      if (x && document.visibilityState !== "hidden") void latest.current.markRead(x);
    }, 1000);
  };
  const show = (key: string, focus: boolean) => {
    cancel();
    onShow(key, focus);
    const x = byKey(key);
    if (x) void box.markRead(x);
  };

  const live = box.hosts.filter((m) => m.state === "online" || m.state === "mismatch");
  const errors = live.flatMap((m) => {
    const e = d.noteErrors[hostKey(m.name)];
    return e ? [`Could not read notifications${d.view!.machines.length > 1 ? ` on ${hostLabel(m.name)}` : ""}: ${e}`] : [];
  });
  const loading = box.covered.length === 0 && (d.view ? live.some((m) => !d.notes[hostKey(m.name)] && !d.noteErrors[hostKey(m.name)]) : !d.error);
  const { seg, text, source } = box.filter;
  const find = text.trim() || source;
  let day = "";
  return (
    <>
      <HostProblems d={d} filter={host} onOpenMachines={onOpenMachines} />
      <HubReadError d={d} onRetry={onRetry} />
      {errors.map((e) => <Failed key={e} retry={onRetry}>{e}</Failed>)}
      <OfflineLines d={d} filter={host} />
      {loading && <Loading label="Loading notifications" rows={6} rowHeight={72} />}
      {!loading && box.shown.length === 0 && (box.covered.length > 0 ? (
        <Empty title={find ? `Nothing matches “${find}”.` : seg === "unread" ? "No unread notifications" : "No failed notifications"}>
          <button type="button" className="btn" onClick={() => { focusFilter(); box.clearFilter(); }}>Clear filter</button>
        </Empty>
      ) : errors.length === 0 && host !== undefined && box.all.length > 0 && !!d.notes[hostKey(host)] && (
        <Empty title={`No notifications on ${hostLabel(host)}`}>
          <button type="button" className="btn" onClick={() => onHost(undefined)}>Show all machines</button>
        </Empty>
      ))}
      {box.shown.length > 0 && (
        <ul className="note-list" aria-label="Notifications" ref={roving.ref} onKeyDown={onKeyDown}
          onFocus={(e) => {
            roving.onFocus(e);
            const back = left.current === e.target;
            left.current = null;
            // A focus move, by key or script, ends with the row in view. A pressed row is under the pointer already.
            if (back || e.target.matches(":active")) return;
            const row = e.target;
            const show = () => {
              if (document.activeElement === row) row.scrollIntoView?.({ block: "nearest" });
            };
            show();
            // A far jump lands short until the rows on the way have their real height.
            whenSized(show);
          }}>
          {box.shown.flatMap((x) => {
            const at = dayText(x.n.ts);
            const head = at === day ? [] : [<li key={`day/${at}`} className="day"><h2 className="group-h">{at}</h2></li>];
            day = at;
            return [...head, <Row key={x.key} x={x} on={selected === x.key} onShow={show} onBlur={cancel} />];
          })}
        </ul>
      )}
    </>
  );
}
