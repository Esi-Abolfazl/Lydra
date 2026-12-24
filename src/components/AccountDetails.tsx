// The selected account beside the list: limits, facts, label and color, remove, and the pinned Open.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isolate, shownName, updatedText } from "../format";
import { cronText } from "../hub";
import type { AccountStatus, Task } from "../types";
import { Chip, displayOrder, OpenButton, problemOf, SIGN_IN_NOTE, signInNote } from "./Accounts";
import FrameEditor from "./FrameEditor";
import LimitRow from "./LimitRow";
import MoveTo, { type GroupInfo } from "./MoveTo";
import { Pane } from "./TwoPane";
import { nudge } from "./motion";
import { ChevronRightIcon } from "./icons";
import { holdsFocus, useMounted } from "./Views";

/** The details side of the toolbar line: color chip, name and plan. */
export function AccountHead({ a }: { a: AccountStatus }) {
  return (
    <>
      <Chip a={a} />
      <h2 id="pane-title" className="ellipsis" title={shownName(a)}>{shownName(a)}</h2>
      {a.plan && <span className="dim nowrap">{a.plan}</span>}
    </>
  );
}

interface Props {
  a: AccountStatus;
  nowMs: number;
  opening: boolean;
  openError?: string;
  /** One column: the list and its alerts are hidden. */
  alone?: boolean;
  /** Another account has a Claude window open. */
  otherRunning: boolean;
  /** Live Claude Code sessions on this account; 0 when none or not read. */
  sessions: number;
  onSessions: () => void;
  onOpen: (id: string) => void;
  onSaveFrame: (id: string, color: string, label: string) => Promise<string | null>;
  /** Removes the account from Lydra, and its folder to the Trash when asked. Resolves to an error line, or null. */
  onRemove: (id: string, trashFolder: boolean) => Promise<string | null>;
  /** Every sync group with its members, sorted. */
  groups: GroupInfo[];
  /** More than one account exists: Move to has somewhere to go. */
  canMove: boolean;
  /** Puts the account in a sync group (null: none). Resolves to an error line, or null. */
  onSetGroup: (id: string, group: string | null) => Promise<string | null>;
  /** Set while this account is being removed: whether its folder goes to the Trash. */
  removing?: boolean;
  /** This account is moving to another group. */
  moving?: boolean;
  /** An error that ended after these details left the screen. */
  onStray?: (text: string) => void;
  /** A form, menu or confirm opened: in one column the details must show. */
  onEngaged?: () => void;
  /** The label and color form opened or closed. */
  onEditing?: (on: boolean) => void;
}

interface RemoveProps {
  a: AccountStatus;
  /** Another action on this account is running. */
  off: boolean;
  asking: boolean;
  setAsking: (on: boolean) => void;
  removing?: boolean;
  onRemove: Props["onRemove"];
  onStray?: Props["onStray"];
}

/** The remove step, behind a confirm. The Claude folder stays on disk unless the owner also asks for the Trash. */
function RemoveBlock({ a, off, asking, setAsking, removing, onRemove, onStray }: RemoveProps) {
  const [running, setRunning] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const keepBtn = useRef<HTMLButtonElement>(null);
  const removeBtn = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  const refocus = useRef(false);
  const mounted = useMounted();
  const busy = running || removing != null;
  const trash = removing ?? ticked;
  const shown = asking || removing != null;

  // Opening the confirm unmounts "Remove from Lydra", closing it unmounts Keep: focus follows the swap.
  useEffect(() => {
    if (asking) {
      keepBtn.current?.focus();
      keepBtn.current?.scrollIntoView?.({ block: "nearest" });
    } else if (wasAsking.current) {
      if (refocus.current) removeBtn.current?.focus();
      // Also when another question closed this one.
      refocus.current = false;
      setTicked(false);
    }
    wasAsking.current = asking;
  }, [asking]);

  const back = () => {
    refocus.current = holdsFocus(root.current);
    setAsking(false);
  };
  const remove = async () => {
    if (busy || off) return;
    setRunning(true);
    setError(null);
    const err = await onRemove(a.id, trash && a.canTrashFolder && !a.running);
    if (!mounted.current) {
      if (err) onStray?.(err);
      return;
    }
    setRunning(false);
    setError(err);
    if (err) back();
  };

  return (
    <div ref={root} className="remove">
      {shown ? (
        <>
          <p>{`Remove ${isolate(shownName(a))} from Lydra?`}</p>
          {a.canTrashFolder && (
            <>
              <label className="check-row">
                <input type="checkbox" checked={trash} disabled={busy || a.running} onChange={(e) => setTicked(e.target.checked)} />
                <span>Also move its folder to the Trash</span>
              </label>
              <p className="dim">
                {a.running
                  ? `Quit ${isolate(shownName(a))}'s Claude window to also move its folder to the Trash.`
                  : trash
                  ? "Its sign-in, sessions and settings go to the Trash. Close its Claude window first."
                  : "Its Claude folder stays on disk, so you can add it back."}
              </p>
            </>
          )}
          <div className="acts end">
            <button ref={keepBtn} type="button" className="btn" data-cancel="confirm" aria-disabled={busy || undefined} onClick={() => { if (!busy) back(); }}>Keep</button>
            <button type="button" className="btn danger" aria-disabled={busy || off || undefined} onClick={() => void remove()}>{busy ? "Removing…" : "Remove"}</button>
          </div>
        </>
      ) : (
        <button ref={removeBtn} type="button" className="btn danger remove-btn" aria-disabled={off || undefined} onClick={() => { if (!off) setAsking(true); }}>Remove from Lydra…</button>
      )}
      {error && <p className="hot-text" role="alert">{error}</p>}
    </div>
  );
}

const schedule = (t: Task) =>
  t.cron ? cronText(t.cron) : (t.fireAt != null ? `Once ${new Date(t.fireAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : "No schedule");

/** The closed row's value: a single task's name and time, else the count. */
const summary = (tasks: Task[]) => {
  if (tasks.length !== 1) return `${tasks.length} tasks`;
  const [t] = tasks;
  // Mid-sentence here: no capital, except a day's name.
  return !t.stale && (t.cron || t.fireAt != null) ? `${t.name}, ${schedule(t).replace(/^(Every|Weekdays|Once)/, (w) => w.toLowerCase())}` : t.name;
};

/** The "Scheduled tasks" fact. Read only: Lydra never changes a task. */
function TaskList({ tasks, nowMs }: { tasks: Task[]; nowMs: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="tasks">
      <button type="button" className="fact" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>Scheduled tasks</span>
        <span className="fact-value">
          {/* Open, the list below has the name and time. */}
          <span><bdi>{open && tasks.length === 1 ? "1 task" : summary(tasks)}</bdi></span>
          <span className="chev" aria-hidden="true"><ChevronRightIcon /></span>
        </span>
      </button>
      {open && (
        <ul>
          {tasks.map((t, i) => (
            <li key={`${t.kind}:${t.id}:${t.stale}:${i}`}>
              <span className="task-name">{t.name}</span>
              {t.stale ? (
                <span>Old account folder · never runs</span>
              ) : (
                <>
                  <span>{t.enabled ? "On" : "Off"}</span>
                  <span>{schedule(t)}</span>
                  {t.lastRunAt && !Number.isNaN(Date.parse(t.lastRunAt)) && (
                    <span>{updatedText(Date.parse(t.lastRunAt), nowMs).replace(/^Updated/, "Last run")}</span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function AccountDetails({ a, nowMs, opening, openError, alone, otherRunning, sessions, onSessions, onOpen, onSaveFrame, onRemove, groups, canMove, onSetGroup, removing, moving, onStray, onEngaged, onEditing }: Props) {
  const [editing, setEditing] = useState(false);
  const [askRemove, setAskRemove] = useState(false);
  const [move, setMove] = useState({ engaged: false, confirm: false, naming: false });
  const editBtn = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing) editBtn.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  // A layout effect, so the Back button comes with the form.
  useLayoutEffect(() => {
    onEditing?.(editing);
    return () => onEditing?.(false);
  }, [editing]);
  const engaged = editing || askRemove || move.engaged;
  useEffect(() => {
    if (engaged) onEngaged?.();
  }, [engaged]);

  const openErr = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (alone && openError) openErr.current?.scrollIntoView?.({ block: "nearest" });
  }, [openError]);

  const s = problemOf(a);
  const note = signInNote(a, otherRunning);
  const busy = removing != null || moving === true;
  const named = (text: string) => onStray?.(`${shownName(a)}: ${text}`);

  if (editing) return <FrameEditor a={a} onSave={(c, l) => onSaveFrame(a.id, c, l)} onDone={() => { setEditing(false); nudge(-1, ".pane-details"); }} onStray={named} />;

  return (
    // While naming the bar keeps its height, so the Move to menu's button does not move.
    <Pane action={!askRemove && removing == null && !move.confirm && <OpenButton a={a} opening={opening} onOpen={onOpen} className={`primary${move.naming ? " unseen" : ""}`} />}>
      <div className="details">
        {/* The row's copy is the alert, except in one column, where the row is hidden. */}
        {openError && <p ref={openErr} className="open-error" role={alone ? "alert" : undefined}>{openError}</p>}
        {!a.resolved && (
          <div>
            <p className="hot-text">{s!.text}</p>
            {note && <p className="dim">{SIGN_IN_NOTE}</p>}
          </div>
        )}
        {a.state === "ok" ? (
          <section aria-label="Limits">
            <h3>Limits</h3>
            <div className="box">
              {displayOrder(a.limits).map((l) => (
                <LimitRow key={l.kind} row={l} split={l.kind === "seven_day" ? a.split : null} />
              ))}
            </div>
          </section>
        ) : (
          a.resolved && <p className={s?.cls === "hot" ? "hot-text" : "dim"}>{s?.text}</p>
        )}
        {(a.at != null || (a.state === "ok" && a.source === "history")) && (
          <div className="dim read-at">
            {a.state === "ok" && a.source === "history" && <p>From Claude's usage history · no reset times</p>}
            {a.at != null && <p>{updatedText(a.at, nowMs)}</p>}
          </div>
        )}
        <div className="box facts">
          {sessions > 0 && (
            <button type="button" className="fact" onClick={onSessions}>
              <span>Running now</span>
              <span className="fact-value">
                <span>{sessions === 1 ? "1 session" : `${sessions} sessions`}</span>
                <span className="chev" aria-hidden="true"><ChevronRightIcon /></span>
              </span>
            </button>
          )}
          {a.tasks.length > 0 && <TaskList tasks={a.tasks} nowMs={nowMs} />}
          {canMove && (
            <MoveTo a={a} groups={groups} onSetGroup={onSetGroup} moving={moving} off={removing != null} onStray={named}
              dropQuestion={askRemove} onLayer={(layer) => { setMove(layer); if (layer.confirm) setAskRemove(false); }} />
          )}
          <div className="fact">
            <span>Label and color</span>
            <button ref={editBtn} type="button" className="btn fact-btn" aria-label="Edit label and color" aria-disabled={busy || undefined} onClick={() => { if (!busy) { setEditing(true); nudge(1, ".pane-form"); } }}>Edit</button>
          </div>
        </div>
        {a.removable && <RemoveBlock a={a} off={moving === true} asking={askRemove} setAsking={setAskRemove} removing={removing} onRemove={onRemove} onStray={named} />}
      </div>
    </Pane>
  );
}
