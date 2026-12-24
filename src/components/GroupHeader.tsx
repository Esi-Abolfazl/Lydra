import { useId, useRef, useState } from "react";
import { DiscardDialog, useDirty } from "./Discard";
import { groupKey } from "../format";
import { MoreIcon } from "./icons";
import Menu from "./Menu";
import type { GroupInfo } from "./MoveTo";
import { useMounted } from "./Views";
import NoteTip from "./NoteTip";

interface Props {
  /** The h2's id: it labels the section. */
  id: string;
  group: GroupInfo;
  /** Every group name in use. */
  names: string[];
  /** Sync is on for this OS. */
  syncEnabled: boolean;
  /** Resolves to an error line, or null. */
  onEnvironments: (on: boolean) => Promise<string | null>;
  /** Resolves to an error line, or null. */
  onRename: (to: string) => Promise<string | null>;
  /** An error that ended after the popover closed. */
  onStray?: (act: "rename" | "environments", text: string) => void;
}

/** A sync group's heading row in the account grid, and its options in a popover from ⋯. */
export default function GroupHeader({ id, group, names, syncEnabled, onEnvironments, onRename, onStray }: Props) {
  const mounted = useMounted();
  const { name, members, environments } = group;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const uid = useId();

  const typed = open && draft.trim() !== name;
  const root = useDirty<HTMLDivElement>(typed);
  const active = members.length > 1;
  const to = draft.trim();
  const same = names.find((n) => n !== name && groupKey(n) === groupKey(to));
  const problem = error ?? (same ? `${same} already exists.` : null);
  const off = busy || to === "" || to === name || same != null;

  const reset = () => {
    setDraft(name);
    setError(null);
    setSwitchError(null);
  };
  const shut = () => {
    setLeaving(false);
    setOpen(false);
    reset();
    btn.current?.focus();
  };
  // A typed name asks before it is dropped. A rename that runs keeps the popover open.
  const close = () => {
    if (!busy) typed ? setLeaving(true) : shut();
  };
  const shown = useRef(open);
  shown.current = open;
  const report = (act: "rename" | "environments", err: string | null, show: (e: string | null) => void) => {
    if (mounted.current && shown.current) show(err);
    else if (err) onStray?.(act, `${name}: ${err}`);
  };
  const save = async () => {
    if (off) return;
    setBusy(true);
    const err = await onRename(to);
    if (mounted.current) setBusy(false);
    report("rename", err, setError);
  };

  return (
    <div role="row" className="group-line" data-slide={`g:${name}`}>
      <div role="gridcell">
        <h2 className="group-h" id={id}>
          <b><bdi>{name}</bdi></b>{" "}
          <span className={`group-meta${active ? "" : " warn-text"}`}>
            {active ? `${members.length} accounts share sessions${environments ? " and environments" : ""}` : "add 1 more account to sync"}
          </span>
        </h2>
      </div>
      <div role="gridcell">
        <button ref={btn} type="button" className="icon-btn" data-row tabIndex={-1} data-group-options={name} aria-label={`${name} options`} title="Group options" aria-haspopup="dialog" aria-expanded={open} aria-disabled={busy || undefined}
          onClick={() => { if (busy) return; reset(); setOpen(!open); }}>
          <MoreIcon />
        </button>
      </div>
      {open && (
        <Menu dialog anchor={btn} onClose={close} className="group-pop" label={`${name} options`} initial='[role="switch"]:not(:disabled), input[type="text"]'>
          <div ref={root}>
            <div className="group-opt">
              <div className="text">
                <span className="opt-label">
                  <label htmlFor={`${uid}-env`}>Sync environments</label>
                  <NoteTip label="About environment variables">
                    Environment variables don't sync. They can hold passwords or tokens, so Lydra never reads them. Set them in each account's Claude window.
                  </NoteTip>
                </span>
                <span className="hint dim" id={`${uid}-env-hint`}>
                  {!syncEnabled ? "Sync is off on this system." : active ? "An account gets changes when its Claude window is closed." : "Add 1 more account to sync."}
                </span>
              </div>
              <input id={`${uid}-env`} type="checkbox" role="switch" aria-describedby={`${uid}-env-hint`} disabled={!syncEnabled || !active} checked={environments ?? false}
                onChange={(e) => { setSwitchError(null); void onEnvironments(e.target.checked).then((err) => report("environments", err, setSwitchError)); }} />
              {switchError && <p className="hot-text" role="alert">{switchError}</p>}
            </div>
            <form className="group-opt" onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <label htmlFor={`${uid}-name`}>Name</label>
              <input id={`${uid}-name`} type="text" className="mm-input" aria-invalid={problem != null} aria-describedby={problem ? `${uid}-problem` : undefined}
                maxLength={32} readOnly={busy} value={draft} onChange={(e) => { setDraft(e.target.value); setError(null); }} />
              <button type="submit" className="btn" disabled={!busy && off} aria-disabled={busy || undefined} data-busy={busy || undefined}>{busy ? "Renaming…" : "Rename"}</button>
              {problem && <p className="hot-text" id={`${uid}-problem`} role="alert">{problem}</p>}
            </form>
          </div>
        </Menu>
      )}
      {leaving && <DiscardDialog onKeep={() => setLeaving(false)} onDiscard={shut} />}
    </div>
  );
}
