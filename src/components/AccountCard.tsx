import { useEffect, useId, useRef, useState } from "react";
import { attentionFor } from "../attention";
import { firstGrapheme, fmtSpan, OLD_READING_MS, shownName, textOn, updatedText } from "../format";
import type { AccountStatus, Task } from "../types";
import FrameEditor from "./FrameEditor";
import LimitRow, { Meter, pctClass } from "./LimitRow";
import MoveTo, { type GroupInfo } from "./MoveTo";
import { ChevronRightIcon } from "./icons";

/** Display order: 5-hour, 7-day, then per-model rows (the data keeps usage-band's order). */
const RANK: Record<string, number> = { five_hour: 0, seven_day: 1 };
export const displayOrder = <T extends { kind: string }>(rows: T[]): T[] =>
  [...rows].sort((x, y) => (RANK[x.kind] ?? 2) - (RANK[y.kind] ?? 2));

export interface Props {
  a: AccountStatus;
  /** The row is expanded. App owns it, so a card that moves to another section stays open. */
  open: boolean;
  onToggle: (id: string) => void;
  nowMs: number;
  opening: boolean;
  openError?: string;
  /** Another account has a Claude window open. */
  otherRunning: boolean;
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
}

/** The remove step, behind a confirm. The Claude folder stays on disk unless the owner also asks for the Trash. */
function RemoveBlock({ a, onRemove }: { a: AccountStatus; onRemove: Props["onRemove"] }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trash, setTrash] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keepBtn = useRef<HTMLButtonElement>(null);
  const removeBtn = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  // Opening the confirm unmounts "Remove from Lydra", closing it unmounts Keep: focus follows the swap.
  useEffect(() => {
    if (asking) keepBtn.current?.focus();
    else if (wasAsking.current) removeBtn.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  const remove = async () => {
    setBusy(true);
    const err = await onRemove(a.id, trash && a.canTrashFolder && !a.running);
    setBusy(false);
    setError(err);
    if (err) {
      setAsking(false);
      setTrash(false);
    }
  };

  return (
    <div className={`remove${asking ? " asking" : ""}`}>
      {asking ? (
        <>
          <p className="ask">{`Remove ${shownName(a)} from Lydra?`}</p>
          {a.canTrashFolder && (
            <>
              <label className="check-row">
                <input type="checkbox" checked={trash} disabled={busy || a.running} onChange={(e) => setTrash(e.target.checked)} />
                <span>Also move its folder to the Trash</span>
              </label>
              <p className="dim">
                {a.running
                  ? `Quit ${shownName(a)}'s Claude window to also move its folder to the Trash.`
                  : trash
                  ? "Its sign-in, sessions and settings go to the Trash. Close its Claude window first."
                  : "Its Claude folder stays on disk, so you can add it back."}
              </p>
            </>
          )}
          <div className="actions">
            <button ref={keepBtn} type="button" className="btn" data-cancel="confirm" onClick={() => { setAsking(false); setTrash(false); }}>Keep</button>
            <button type="button" className="btn danger" disabled={busy} onClick={remove}>Remove</button>
          </div>
        </>
      ) : (
        <button ref={removeBtn} type="button" className="btn danger" onClick={() => setAsking(true)}>Remove from Lydra</button>
      )}
      {error && <p className="hot-text">{error}</p>}
    </div>
  );
}

const schedule = (t: Task) =>
  t.cron ?? (t.fireAt != null ? `Once ${new Date(t.fireAt).toLocaleString()}` : "No schedule");

/** Collapsed "Scheduled tasks (N)" line. Read only: Lydra never changes a task. */
function TaskList({ tasks, nowMs }: { tasks: Task[]; nowMs: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="tasks">
      <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {`Scheduled tasks (${tasks.length})`}
        <span className="chev" aria-hidden="true"><ChevronRightIcon /></span>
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

/** No-break spaces inside "2d 6h" and "9 d", and before " ·", so a wrapped status line never splits a time or orphans a separator. */
const keep = (t: string) => t.replace(/([dhm]) (?=\d)/g, "$1\u00a0").replace(/(\d) (?=[a-z])/g, "$1\u00a0").replace(/([dhm]|min) (?=ago\b)/g, "$1\u00a0").replace(/ ·/g, "\u00a0·");

const STATUS_CLASS = { unresolved: "warn", out: "hot", nearly: "hot" } as const;

/** The row's one status line: the account's most urgent problem (attention.ts), else why there are no numbers. */
function status(a: AccountStatus): { cls: string; text: string } | null {
  const [top] = attentionFor(a);
  if (top) return { cls: STATUS_CLASS[top.kind], text: top.text };
  if (a.state === "unreadable") return { cls: "warn", text: "Usage file unreadable · open this account once" };
  if (a.state === "no_data") return { cls: "", text: "No data yet · open this account once" };
  return null;
}

/** One account: a compact row (name, status, 5-hour and 7-day mini meters, Open) that expands in place to its details. */
export default function AccountCard({ a, open, onToggle, nowMs, opening, openError, otherRunning, onOpen, onSaveFrame, onRemove, groups, canMove, onSetGroup }: Props) {
  const [editing, setEditing] = useState(false);
  const detailId = useId();
  const openName = opening ? `Opening ${a.name}` : a.newCount > 0 ? `Open ${a.name}, ${a.newCount} new` : `Open ${a.name}`;

  const shown = shownName(a);
  const s = status(a);
  // An old reading shows its age on the row itself; a fresh one only in the details.
  const old = a.at != null && nowMs - a.at > OLD_READING_MS;
  const week = a.limits.find((l) => l.kind === "seven_day");
  const minis = a.state === "ok" ? displayOrder(a.limits).filter((l) => l.kind in RANK) : [];

  return (
    <li className="a-item" data-open={open || undefined}>
      <div role="group" aria-label={`${a.name} account`}>
        <div className="rowhead">
          <button type="button" className={`row-toggle${minis.length > 0 ? " has-mini" : ""}`} data-row-id={a.id} aria-expanded={open} aria-controls={detailId} onClick={() => onToggle(a.id)}>
            <span className="chip" style={{ background: a.color, color: textOn(a.color) }} aria-hidden="true">
              {firstGrapheme(shown)}
            </span>
            <span className="a-id">
              <span className="a-name">
                <span className="a-title">{shown}</span>
                {a.useNext && <span className="use-next">Use next</span>}
              </span>
              <span className="a-sub">
                {s ? (
                  <span className={s.cls}>{keep(s.text)}</span>
                ) : (
                  <>
                    {a.plan && <span>{a.plan}</span>}
                    {!old && week?.leftMs != null && <span>{keep(`Week resets in ${fmtSpan(week.leftMs)}`)}</span>}
                  </>
                )}
                {old && <span>{keep(updatedText(a.at!, nowMs))}</span>}
              </span>
            </span>
            {minis.length > 0 && (
              <span className="a-mini" aria-hidden="true">
                {minis.map((l) => (
                  <span key={l.kind} className="m">
                    <span>{l.kind === "five_hour" ? "5h" : "7d"}</span>
                    <Meter row={l} thin />
                    <span className={`pct ${pctClass(l)}`}>{l.pct}%</span>
                  </span>
                ))}
              </span>
            )}
          </button>
          <button type="button" className="btn" aria-label={openName} disabled={opening} onClick={() => onOpen(a.id)}>
            {opening ? "Opening…" : "Open"}
            {!opening && a.newCount > 0 && (
              <span className="badge" style={{ background: a.color, color: textOn(a.color) }}>{a.newCount}</span>
            )}
          </button>
        </div>
        {(openError || (!a.resolved && otherRunning)) && (
          <div className="row-notes">
            {openError && <p className="open-error">{openError}</p>}
            {!a.resolved && otherRunning && (
              <p className="note">Quit your other Claude windows before you sign in. The sign-in can open in another account.</p>
            )}
          </div>
        )}
        {/* Collapsed details stay rendered for the height transition; inert keeps them out of focus and assistive tech. */}
        <div className="a-detail" id={detailId} inert={!open}>
          <div>
            <div className="a-detail-in">
              {canMove && <MoveTo a={a} groups={groups} onSetGroup={onSetGroup} />}
              {a.state === "ok" && (
                <div className="limits">
                  {displayOrder(a.limits).map((l) => (
                    <LimitRow key={l.kind} row={l} split={l.kind === "seven_day" ? a.split : null} />
                  ))}
                </div>
              )}
              {a.state === "ok" && a.source === "history" && <p className="dim">From Claude's usage history · no reset times</p>}
              {a.tasks.length > 0 && <TaskList tasks={a.tasks} nowMs={nowMs} />}
              {a.at != null && !old && <p className="dim">{updatedText(a.at, nowMs)}</p>}
              {editing ? (
                <FrameEditor a={a} onSave={(c, l) => onSaveFrame(a.id, c, l)} onDone={() => setEditing(false)} />
              ) : (
                <div className="detail-actions">
                  <button type="button" className="btn edit-btn" onClick={() => setEditing(true)}>Edit label and color</button>
                  {a.removable && <RemoveBlock a={a} onRemove={onRemove} />}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}
