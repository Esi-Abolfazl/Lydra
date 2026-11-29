import { useState } from "react";
import { updatedText } from "../format";
import type { AccountStatus, Task } from "../types";
import FrameEditor from "./FrameEditor";
import LimitRow from "./LimitRow";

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
            <button type="button" className="quiet" onClick={() => setAsking(false)}>Keep</button>
            <button type="button" className="btn" disabled={busy} onClick={remove}>Remove</button>
          </div>
        </>
      ) : (
        <button type="button" className="quiet" onClick={() => setAsking(true)}>Remove from Lydra</button>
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

export default function AccountCard({ a, nowMs, opening, openError, otherRunning, onOpen, onSaveFrame, onRemove }: Props) {
  const [editing, setEditing] = useState(false);
  const openName = opening ? `Opening ${a.name}` : a.newCount > 0 ? `Open ${a.name}, ${a.newCount} new` : `Open ${a.name}`;

  return (
    <section className="tile" role="group" aria-label={`${a.name} account`}>
      <div className="strip" data-testid="strip" style={{ background: a.solid }} />
      <div className="head">
        <span className="chip" style={{ background: a.color }} aria-hidden="true">
          {Array.from(a.name)[0] ?? ""}
        </span>
        <span className="name">{a.label === "" ? a.name : a.label}</span>
        <button
          type="button"
          className="quiet"
          aria-label={`Edit ${a.name} label and color`}
          onClick={() => setEditing((e) => !e)}
        >
          ✎
        </button>
        {a.plan && <span className="plan">{a.plan}</span>}
        {a.useNext && <span className="plan use-next">Use next</span>}
        <button
          type="button"
          className="btn"
          aria-label={openName}
          disabled={opening}
          style={{ marginLeft: "auto" }}
          onClick={() => onOpen(a.id)}
        >
          {opening ? "Opening…" : "Open"}
          {!opening && a.newCount > 0 && (
            <span className="badge" style={{ background: a.color }}>{a.newCount}</span>
          )}
        </button>
      </div>
      {editing && (
        <>
          <FrameEditor a={a} onSave={(c, l) => onSaveFrame(a.id, c, l)} onDone={() => setEditing(false)} />
          {a.removable && <RemoveBlock a={a} onRemove={onRemove} />}
        </>
      )}
      {openError && <p className="open-error">{openError}</p>}
      {!a.resolved && otherRunning && (
        <p className="note signin-note">Quit your other Claude windows before you sign in. The sign-in can open in another account.</p>
      )}
      {a.at != null && <p className="updated">{updatedText(a.at, nowMs)}</p>}
      {a.state === "ok" ? (
        <div className="limits">
          {displayOrder(a.limits).map((l) => (
            <LimitRow key={l.kind} row={l} split={l.kind === "seven_day" ? a.split : null} />
          ))}
        </div>
      ) : (
        <p className="empty">
          {!a.resolved
            ? "Sign in to this account in Claude"
            : a.state === "unreadable"
              ? "Usage file unreadable · open this account once"
              : "No data yet · open this account once"}
        </p>
      )}
      {a.tasks.length > 0 && <TaskList tasks={a.tasks} nowMs={nowMs} />}
    </section>
  );
}
