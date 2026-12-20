import { useId, useState } from "react";
import { attentionFor } from "../attention";
import { fmtSpan, OLD_READING_MS, updatedText } from "../format";
import type { AccountStatus, Task } from "../types";
import FrameEditor from "./FrameEditor";
import LimitRow, { Meter, pctClass } from "./LimitRow";

/** Display order: 5-hour, 7-day, then per-model rows (the data keeps usage-band's order). */
const RANK: Record<string, number> = { five_hour: 0, seven_day: 1 };
export const displayOrder = <T extends { kind: string }>(rows: T[]): T[] =>
  [...rows].sort((x, y) => (RANK[x.kind] ?? 2) - (RANK[y.kind] ?? 2));

interface Props {
  a: AccountStatus;
  nowMs: number;
  opening: boolean;
  openError?: string;
  /** Another account has a Claude window open. */
  otherRunning: boolean;
  onOpen: (id: string) => void;
  onSaveFrame: (id: string, color: string, label: string) => Promise<string | null>;
  /** Removes the account from Lydra. Resolves to an error line, or null. */
  onRemove: (id: string) => Promise<string | null>;
  /** Every group name in use, sorted. */
  groups: string[];
  /** Puts the account in a sync group (null: none). Resolves to an error line, or null. */
  onSetGroup: (id: string, group: string | null) => Promise<string | null>;
}

const NEW_GROUP = "\u0000new";

/** Which sync group the account is in. Moving into a group that has other accounts asks first: their sessions get copied. */
function GroupBlock({ a, groups, onSetGroup }: { a: AccountStatus; groups: string[]; onSetGroup: Props["onSetGroup"] }) {
  const id = useId();
  const [naming, setNaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = (g: string) => g.trim().toLowerCase();
  const known = (g: string) => groups.find((x) => key(x) === key(g));

  const apply = async (g: string | null) => {
    setBusy(true);
    const err = await onSetGroup(a.id, g);
    setBusy(false);
    setError(err);
    if (!err) {
      setPending(null);
      setNaming(false);
      setDraft("");
    }
  };

  // Only an existing group has accounts whose sessions would be copied.
  const into = (g: string) => {
    const name = g.trim();
    if (name === "" || (a.group != null && key(a.group) === key(name))) return;
    setError(null);
    if (known(name)) setPending(known(name)!);
    else void apply(name);
  };

  const pick = (v: string) => {
    setError(null);
    setPending(null);
    if (v === NEW_GROUP) setNaming(true);
    else if (v === "") void apply(null);
    else into(v);
  };

  return (
    <div className="group-edit">
      <div className="group-row">
        <label htmlFor={id}>Sync group</label>
        <select id={id} value={naming ? NEW_GROUP : a.group ? (known(a.group) ?? "") : ""} disabled={busy} onChange={(e) => pick(e.target.value)}>
          <option value="">Not synced</option>
          {groups.map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
          <option value={NEW_GROUP}>New group…</option>
        </select>
      </div>
      {naming && (
        <div className="editor">
          <input
            type="text"
            aria-label="New group name"
            placeholder="Group name"
            maxLength={32}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && into(draft)}
          />
          <div className="actions">
            <button type="button" className="quiet" onClick={() => { setNaming(false); setDraft(""); }}>Cancel</button>
            <button type="button" className="btn" disabled={busy || draft.trim() === ""} onClick={() => into(draft)}>Save</button>
          </div>
        </div>
      )}
      {pending != null && (
        <div className="editor">
          <p className="note">{`Its sessions will be copied to the other accounts in ${pending}.`}</p>
          <div className="actions">
            <button type="button" className="quiet" onClick={() => { setPending(null); setNaming(false); setDraft(""); }}>Cancel</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void apply(pending)}>Move</button>
          </div>
        </div>
      )}
      {error && <p className="note">{error}</p>}
    </div>
  );
}

/** The remove step, behind a confirm. Only the Lydra entry goes; the Claude data folder stays on disk. */
function RemoveBlock({ a, onRemove }: { a: AccountStatus; onRemove: Props["onRemove"] }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    const err = await onRemove(a.id);
    setBusy(false);
    setError(err);
    if (err) setAsking(false);
  };

  return (
    <div className="remove">
      {asking ? (
        <>
          <p className="note">{`Remove ${a.name} from Lydra? Its Claude data folder stays on disk.`}</p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => setAsking(false)}>Keep</button>
            <button type="button" className="btn danger" disabled={busy} onClick={remove}>Remove</button>
          </div>
        </>
      ) : (
        <button type="button" className="btn danger" onClick={() => setAsking(true)}>Remove from Lydra</button>
      )}
      {error && <p className="note">{error}</p>}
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
export default function AccountCard({ a, nowMs, opening, openError, otherRunning, onOpen, onSaveFrame, onRemove, groups, onSetGroup }: Props) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const detailId = useId();
  const openName = opening ? `Opening ${a.name}` : a.newCount > 0 ? `Open ${a.name}, ${a.newCount} new` : `Open ${a.name}`;

  const s = status(a);
  // An old reading shows its age on the row itself; a fresh one only in the details.
  const old = a.at != null && nowMs - a.at > OLD_READING_MS;
  const week = a.limits.find((l) => l.kind === "seven_day");
  const minis = a.state === "ok" ? displayOrder(a.limits).filter((l) => l.kind in RANK) : [];

  return (
    <li className="a-item" data-open={open || undefined}>
      <div role="group" aria-label={`${a.name} account`}>
        <div className="rowhead">
          <button type="button" className="row-toggle" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((o) => !o)}>
            <span className="chip" style={{ background: a.color }} aria-hidden="true">
              {Array.from(a.name)[0] ?? ""}
            </span>
            <span className="a-id">
              <span className="a-name">
                <span className="ellipsis">{a.label === "" ? a.name : a.label}</span>
                {a.group && <span className="tag off">{a.group}</span>}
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
            <span className="a-mini" aria-hidden="true">
              {minis.map((l) => (
                <span key={l.kind} className="m">
                  <span>{l.kind === "five_hour" ? "5h" : "7d"}</span>
                  <Meter row={l} thin />
                  <span className={`pct ${pctClass(l)}`}>{l.pct}%</span>
                </span>
              ))}
            </span>
          </button>
          <button type="button" className="btn" aria-label={openName} disabled={opening} onClick={() => onOpen(a.id)}>
            {opening ? "Opening…" : "Open"}
            {!opening && a.newCount > 0 && (
              <span className="badge" style={{ background: a.color }}>{a.newCount}</span>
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
              <GroupBlock a={a} groups={groups} onSetGroup={onSetGroup} />
              {editing ? (
                <FrameEditor a={a} onSave={(c, l) => onSaveFrame(a.id, c, l)} onDone={() => setEditing(false)} />
              ) : (
                <div className="detail-actions">
                  <button type="button" className="btn" onClick={() => setEditing(true)}>Edit label and color</button>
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
