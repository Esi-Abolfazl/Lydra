import { useId, useRef, useState } from "react";
import { useDirty } from "./Discard";
import { groupKey } from "../format";
import { MoreIcon } from "./icons";
import type { GroupInfo } from "./MoveTo";
import NoteTip from "./NoteTip";

interface Props {
  /** The h2's id: it labels the section. */
  id: string;
  group: GroupInfo;
  /** Every group name in use. */
  names: string[];
  /** Sync is on for this OS. */
  syncEnabled: boolean;
  onEnvironments: (on: boolean) => void;
  /** Resolves to an error line, or null. */
  onRename: (to: string) => Promise<string | null>;
}

/** A sync group's heading on the Accounts tab, and its options: one row each in a panel under it. */
export default function GroupHeader({ id, group, names, syncEnabled, onEnvironments, onRename }: Props) {
  const { name, members, environments } = group;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const uid = useId();

  const root = useDirty<HTMLDivElement>(open && draft.trim() !== name);
  const active = members.length > 1;
  const to = draft.trim();
  const same = names.find((n) => n !== name && groupKey(n) === groupKey(to));
  const problem = error ?? (same ? `${same} already exists.` : null);
  const off = busy || to === "" || to === name || same != null;

  const toggle = () => {
    setOpen(!open);
    if (open) btn.current?.focus();
    setDraft(name);
    setError(null);
  };
  const save = async () => {
    if (off) return;
    setBusy(true);
    const err = await onRename(to);
    setBusy(false);
    setError(err);
  };

  return (
    // The options button is this form's Cancel, so Escape asks before it drops a typed name.
    <div ref={root} style={{ display: "contents" }}>
      <div className="group-line">
        <h2 className="group-h" id={id}>
          {name}
          <span className={`group-meta${active ? "" : " warn-text"}`}>
            {active ? ` · ${members.length} accounts share sessions${environments ? " and environments" : ""}` : " · add 1 more account to sync"}
          </span>
        </h2>
        <button ref={btn} type="button" className="icon-btn" data-cancel={open ? "form" : undefined} data-group-options={name} aria-label={`${name} options`} title="Group options" aria-expanded={open} aria-controls={open ? `${uid}-panel` : undefined} disabled={busy} onClick={toggle}>
          <MoreIcon />
        </button>
      </div>
      {open && (
        <div className="group-panel" id={`${uid}-panel`} role="group" aria-label={`${name} options`}>
          <div className="group-opt">
            <div className="text">
              <span className="opt-label">
                <label htmlFor={`${uid}-env`}>Sync environments</label>
                <NoteTip label="About environment variables">
                  Environment variables don't sync. They can hold passwords or tokens, so Lydra never reads them. Set them in each account's Claude window.
                </NoteTip>
              </span>
              <span className="hint" id={`${uid}-env-hint`}>
                {!syncEnabled ? "Sync is off on this system." : active ? "An account gets changes when its Claude window is closed." : "Add 1 more account to sync."}
              </span>
            </div>
            <input id={`${uid}-env`} type="checkbox" role="switch" aria-describedby={`${uid}-env-hint`} disabled={!syncEnabled || !active} checked={environments ?? false} onChange={(e) => onEnvironments(e.target.checked)} />
          </div>
          <form className="group-opt" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label htmlFor={`${uid}-name`}>Name</label>
            <input id={`${uid}-name`} type="text" className="mm-input" aria-invalid={problem != null} aria-describedby={problem ? `${uid}-problem` : undefined}
              maxLength={32} readOnly={busy} value={draft} onChange={(e) => { setDraft(e.target.value); setError(null); }} />
            <button type="submit" className="btn" disabled={off}>{busy ? "Renaming…" : "Rename"}</button>
            {problem && <p className="hot-text" id={`${uid}-problem`} role="alert">{problem}</p>}
          </form>
        </div>
      )}
    </div>
  );
}
