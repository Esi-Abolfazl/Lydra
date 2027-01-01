// The selected account beside the list: limits, facts, label and color, remove, and the pinned Open.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isolate, shownName, updatedText } from "../format";
import { cronText, dateText } from "../hub";
import type { AccountStatus, Task } from "../types";
import { ANTIGRAVITY_SIGN_IN_NOTE, Chip, displayOrder, GEMINI_SAME_LOGIN_NOTE, GEMINI_SIGN_IN_NOTE, OpenButton, problemOf, SAME_LOGIN_NOTE, SIGN_IN_NOTE, signInNote } from "./Accounts";
import FrameEditor from "./FrameEditor";
import LimitRow from "./LimitRow";
import MoveTo, { type GroupInfo } from "./MoveTo";
import { Pane } from "./TwoPane";
import { nudge } from "./motion";
import { ChevronRightIcon } from "./icons";
import { holdsFocus, useMounted } from "./Views";

/** The details side of the toolbar line: color chip, name and plan. */
export function AccountHead({ a, as: Title = "h2" }: { a: AccountStatus; as?: "h1" | "h2" }) {
  return (
    <>
      <Chip a={a} />
      <Title id="pane-title" className="need-head">{shownName(a)}</Title>
      {a.plan && <span className="dim nowrap">{a.plan}</span>}
      {a.useNext && <span className="tag use-next">Use next</span>}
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
  /** Live Claude Code sessions on this account; 0 when none or not read. */
  sessions: number;
  onSessions: () => void;
  onOpen: (id: string) => void;
  onSaveFrame: (id: string, color: string, label: string) => Promise<string | null>;
  /** Removes the account from Lydra, and its folder to the Trash when asked. Resolves to an error line, or null. */
  onRemove: (id: string, trashFolder: boolean) => Promise<string | null>;
  /** Every sync group with its members, sorted. */
  groups: GroupInfo[];
  /** Sync works here and another account exists, or the account can still leave its group. */
  canMove: boolean;
  /** Puts the account in a sync group (null: none). Resolves to an error line, or null. */
  onSetGroup: (id: string, group: string | null) => Promise<string | null>;
  /** Set while this account is being removed: whether its folder goes to the Trash. */
  removing?: boolean;
  /** This account is moving to another group. */
  moving?: boolean;
  /** An error that ended after these details left the screen, and the action it came from. */
  onStray?: (act: "label" | "move" | "remove", text: string) => void;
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
  onStray?: (text: string) => void;
}

/**
 * Removing, as every place does it: the button last in the details, the question in the pane's note and its answers in the
 * pinned bar. The Claude folder stays on disk unless the owner also asks for the Trash.
 */
function useRemove({ a, off, asking, setAsking, removing, onRemove, onStray }: RemoveProps) {
  const [running, setRunning] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const mounted = useMounted();
  const busy = running || removing != null;
  const trash = removing ?? ticked;
  const shown = asking || removing != null;
  const name = isolate(shownName(a));

  // What closed the question gets the focus back, unless the owner is somewhere else.
  useEffect(() => {
    if (asking) return;
    if (refocus.current) opener.current?.focus();
    refocus.current = false;
    setTicked(false);
  }, [asking]);

  const back = () => {
    refocus.current = holdsFocus(opener.current?.closest(".pane-details") ?? null);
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

  // Only a folder Lydra made and Claude's own can be added back.
  const toolName = a.kind === "gemini" ? "Gemini CLI" : a.kind === "antigravity" ? "Antigravity" : "Claude";
  const stays = `Its ${toolName} folder stays on disk${a.canTrashFolder || a.isDefault ? ", so you can add it back" : ""}.`;
  return {
    shown,
    button: (
      <section className="apart" aria-label="Remove">
        <button ref={opener} type="button" className="btn danger" aria-disabled={off || shown || undefined} onClick={(e) => { if (e.detail <= 1 && !off) setAsking(true); }}>Remove account…</button>
      </section>
    ),
    note: (shown || error) && (
      <>
        {shown && (
          <div role="group" aria-label="Remove account">
            <p>{`Remove ${name} from Lydra?`}</p>
            {a.canTrashFolder && (
              <label className="check-row">
                <input type="checkbox" checked={trash} disabled={busy || a.running} onChange={(e) => setTicked(e.target.checked)} />
                <span>Also move its folder to the Trash</span>
              </label>
            )}
            <p className="dim">{a.canTrashFolder && trash && !a.running ? "Its sign-in, sessions and settings go to the Trash." : stays}</p>
            {a.canTrashFolder && a.running && <p className="dim">{`Quit ${name}'s Claude window to also move its folder to the Trash.`}</p>}
          </div>
        )}
        {error && <p className="hot-text" role="alert">{error}</p>}
      </>
    ),
    actions: (
      <>
        <button key="cancel" type="button" className="btn aside" data-cancel="confirm" autoFocus aria-disabled={busy || undefined} onClick={() => { if (!busy) back(); }}>Cancel</button>
        <button key="remove" type="button" className="btn danger" aria-disabled={busy || off || undefined} data-busy={busy || undefined} onClick={(e) => { if (e.detail <= 1) void remove(); }}>{busy ? "Removing…" : "Remove account"}</button>
      </>
    ),
  };
}

const schedule = (t: Task) =>
  t.cron ? cronText(t.cron) : (t.fireAt != null ? `Once ${dateText(new Date(t.fireAt))} ${new Date(t.fireAt).toTimeString().slice(0, 5)}` : "No schedule");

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
        <ul role="list" aria-label="Scheduled tasks">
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

export default function AccountDetails({ a, nowMs, opening, openError, alone, sessions, onSessions, onOpen, onSaveFrame, onRemove, groups, canMove, onSetGroup, removing, moving, onStray, onEngaged, onEditing }: Props) {
  const gemini = a.kind === "gemini";
  const antigravity = a.kind === "antigravity";
  const [editing, setEditing] = useState(false);
  const [askRemove, setAskRemove] = useState(false);
  const [move, setMove] = useState({ engaged: false, confirm: false, naming: false });
  const [copied, setCopied] = useState(false);
  const terminalCmd = gemini && a.dataDir
    ? `GEMINI_CLI_HOME='${a.dataDir.replace(/'/g, "'\\''")}' gemini`
    : antigravity
      ? (a.isDefault || !a.dataDir ? "agy" : `HOME='${a.dataDir.replace(/'/g, "'\\''")}' AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy`)
      : null;
  const copyCmd = async () => {
    if (!terminalCmd) return;
    try {
      await navigator.clipboard.writeText(terminalCmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable; command is still visible below.
    }
  };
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
  const note = signInNote(a);
  const busy = removing != null || moving === true;
  const named = (act: "label" | "move" | "remove") => (text: string) => onStray?.(act, `${shownName(a)}: ${text}`);
  const remove = useRemove({ a, off: moving === true, asking: askRemove, setAsking: setAskRemove, removing, onRemove, onStray: named("remove") });
  const asking = remove.shown;

  if (editing) return <FrameEditor a={a} onSave={(c, l) => onSaveFrame(a.id, c, l)} onDone={() => { setEditing(false); nudge(-1, ".pane-details"); }} onStray={named("label")} />;

  return (
    // While naming the bar keeps its height, so the Move to menu's button does not move.
    // Only the question's buttons are guarded: Open answers at once.
    <Pane arm={asking ? "remove" : undefined} note={remove.note} action={asking ? remove.actions : !move.confirm && <OpenButton a={a} opening={opening} onOpen={onOpen} long className={`primary${move.naming ? " unseen" : ""}`} />}>
      <div className="details">
        {/* The row's copy is the alert, except in one column, where the row is hidden. */}
        {openError && <p ref={openErr} className="open-error" role={alone ? "alert" : undefined}>{openError}</p>}
        {(!a.resolved || a.sameLogin) && (
          <div>
            <p className="hot-text">{s!.text}</p>
            {a.sameLogin && <p className="dim">{gemini ? GEMINI_SAME_LOGIN_NOTE : SAME_LOGIN_NOTE}</p>}
            {!a.resolved && gemini && <p className="dim">{GEMINI_SIGN_IN_NOTE}</p>}
            {!a.resolved && antigravity && <p className="dim">{ANTIGRAVITY_SIGN_IN_NOTE}</p>}
            {note && <p className="dim">{SIGN_IN_NOTE}</p>}
          </div>
        )}
        {!gemini && (a.state === "ok" ? (
          <section aria-label="Limits">
            <h3>Limits</h3>
            <div className="box">
              {displayOrder(a.limits).map((l) => (
                <LimitRow key={l.kind} row={l} split={l.kind === "seven_day" ? a.split : null} />
              ))}
            </div>
          </section>
        ) : (
          a.resolved && !a.sameLogin && <p className={s?.cls === "hot" ? "hot-text" : "dim"}>{s?.text}</p>
        ))}
        {!gemini && (a.at != null || (a.state === "ok" && (a.source === "history" || a.source === "antigravity-cli"))) && (
          <div className="dim read-at">
            {a.state === "ok" && a.source === "history" && <p>From Claude's usage history · no reset times</p>}
            {a.state === "ok" && a.source === "antigravity-cli" && <p>From agy usage · refreshes automatically</p>}
            {a.at != null && <p>{updatedText(a.at, nowMs)}</p>}
          </div>
        )}
        <div className="box facts">
          {(gemini || antigravity) && (
            <>
              <div className="fact">
                <span>Tool</span>
                <span className="fact-value">{antigravity ? "Antigravity" : "Gemini CLI"}</span>
              </div>
              {gemini && a.email && (
                <div className="fact">
                  <span>Google account</span>
                  <span className="fact-value">{a.email}</span>
                </div>
              )}
              <div className="fact">
                <span>Sessions</span>
                <span className="fact-value">{a.sessionCount ? `${a.sessionCount} ${a.sessionCount === 1 ? "session" : "sessions"}` : "None yet"}</span>
              </div>
              {a.dataDir && (
                <div className="fact">
                  <span>Profile folder</span>
                  <span className="fact-value mono">{antigravity && a.isDefault ? "Default (~/.gemini)" : a.dataDir}</span>
                </div>
              )}
              {terminalCmd && (
                <div className="fact">
                  <span>Terminal command</span>
                  <button type="button" className="btn fact-btn" onClick={() => void copyCmd()}>{copied ? "Copied" : "Copy command"}</button>
                </div>
              )}
            </>
          )}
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
            <MoveTo a={a} groups={groups} onSetGroup={onSetGroup} moving={moving} off={removing != null} onStray={named("move")}
              dropQuestion={askRemove} onLayer={(layer) => { setMove(layer); if (layer.confirm) setAskRemove(false); }} />
          )}
          {/* The label belongs to the login, so an edit here would change the other account too. */}
          {!a.sameLogin && (
            <div className="fact">
              <span>Label and color</span>
              <button ref={editBtn} type="button" className="btn fact-btn" aria-label="Edit label and color" aria-disabled={busy || undefined} onClick={() => { if (!busy) { setEditing(true); nudge(1, ".pane-form"); } }}>Edit</button>
            </div>
          )}
        </div>
        {terminalCmd && <pre className="log mono" tabIndex={0} role="region" aria-label={antigravity ? "Antigravity command" : "Gemini CLI command"}>{terminalCmd}</pre>}
        {remove.button}
      </div>
    </Pane>
  );
}
