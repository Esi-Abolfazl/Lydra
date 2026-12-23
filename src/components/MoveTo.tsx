import { useEffect, useRef, useState } from "react";
import { groupKey, joinNames, shownName } from "../format";
import type { AccountStatus } from "../types";
import { CheckIcon, ChevronDownIcon, PlusIcon } from "./icons";
import Menu from "./Menu";

/** One sync group and the names of its accounts. */
export interface GroupInfo {
  name: string;
  members: { id: string; name: string }[];
  /** The group shares saved environments too. */
  environments?: boolean;
}

interface Props {
  a: AccountStatus;
  groups: GroupInfo[];
  /** Puts the account in a sync group (null: none). Resolves to an error line, or null. */
  onSetGroup: (id: string, group: string | null) => Promise<string | null>;
}

const DEFAULT_HINT = "Enter creates · Esc goes back";

/** "In {Group}" or "Not synced", and a Move to menu: any group, a new one, or none. Moving into a group that has other accounts asks first. */
export default function MoveTo({ a, groups, onSetGroup }: Props) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<GroupInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const confirmBtn = useRef<HTMLButtonElement>(null);
  const newGroupBtn = useRef<HTMLButtonElement>(null);
  const refocusNewGroup = useRef(false);

  const current = (g: GroupInfo) => a.group != null && groupKey(a.group) === groupKey(g.name);
  const me = shownName(a);
  const others = (g: GroupInfo) => g.members.filter((m) => m.id !== a.id);

  const close = (refocus: boolean) => {
    setOpen(false);
    setNaming(false);
    setDraft("");
    setCreateError(null);
    if (refocus) btn.current?.focus();
  };

  useEffect(() => {
    if (open && !naming && refocusNewGroup.current) {
      refocusNewGroup.current = false;
      newGroupBtn.current?.focus({ preventScroll: true });
    }
  }, [naming]);
  // Refocus after commit: Move to is disabled while a confirm shows, so focusing it in the handler is a no-op.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirm) confirmBtn.current?.focus();
    else if (wasConfirming.current) btn.current?.focus();
    wasConfirming.current = confirm != null;
  }, [confirm]);

  const apply = async (g: string | null): Promise<string | null> => {
    setBusy(true);
    const err = await onSetGroup(a.id, g);
    setBusy(false);
    return err;
  };

  const moveTo = async (g: GroupInfo | null) => {
    setError(null);
    setConfirm(null);
    if (g && others(g).length > 0) {
      close(false);
      setConfirm(g);
      return;
    }
    close(false);
    const err = await apply(g ? g.name : null);
    if (err) setError(err);
  };

  const doConfirm = async () => {
    if (!confirm) return;
    const err = await apply(confirm.name);
    if (err) setError(err);
    else setConfirm(null);
  };

  const name = draft.trim();
  const same = groups.find((g) => groupKey(g.name) === groupKey(name));
  const hint = createError ?? (same ? (current(same) ? `${me} is already in ${same.name}.` : `${same.name} already exists.`) : DEFAULT_HINT);
  const createOff = busy || name === "" || (same != null && current(same));
  const create = async () => {
    if (createOff) return;
    if (same) {
      await moveTo(same);
      return;
    }
    setCreateError(null);
    const err = await apply(name);
    if (err) setCreateError(err);
    else close(false);
  };

  // Escape in the new group step goes back to the groups.
  const leaveNaming = () => {
    if (!naming) return false;
    refocusNewGroup.current = true;
    setNaming(false);
    setDraft("");
    setCreateError(null);
    return true;
  };

  const row = (key: string, label: string, onPick: () => void, g?: GroupInfo) => {
    const here = g ? current(g) : a.group == null;
    return (
      <button key={key} type="button" className="mm-item" role="menuitemradio" aria-checked={here} aria-disabled={here || undefined} onClick={here ? undefined : onPick}>
        <span className="mm-mark">{here && <CheckIcon />}</span>
        <span className="mm-label">{label}</span>
        <span className="mm-count">{g ? `${g.members.length} ${g.members.length === 1 ? "account" : "accounts"}` : ""}</span>
      </button>
    );
  };

  return (
    <div className="move">
      <div className="move-line">
        <span className="dim">{a.group ? `In ${a.group}` : "Not synced"}</span>
        <button ref={btn} type="button" className="btn" data-move-for={a.id} aria-haspopup="menu" aria-expanded={open} disabled={busy || confirm != null}
          onClick={() => (open ? close(false) : setOpen(true))}>
          Move to
          <ChevronDownIcon />
        </button>
      </div>
      {open && (
          <Menu anchor={btn} onClose={close} onEscape={leaveNaming} className="move-menu" label={`Move ${me} to`}>
            {row("none", "Not synced", () => void moveTo(null))}
            <div className="mm-sep" role="separator" />
            {groups.map((g) => row(g.name, g.name, () => void moveTo(g), g))}
            <div className="mm-sep" role="separator" />
            {naming ? (
              <>
                <div className="mm-new">
                  <input type="text" className="mm-input" aria-label="New group name" placeholder="Group name" maxLength={32} autoFocus value={draft}
                    onChange={(e) => { setDraft(e.target.value); setCreateError(null); }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void create(); } }} />
                  <button type="button" className="btn primary" disabled={createOff} onClick={() => void create()}>
                    {same && !current(same) ? `Move to ${same.name}` : "Create"}
                  </button>
                </div>
                <p className={`mm-hint${createError ? " hot-text" : ""}`}>{hint}</p>
              </>
            ) : (
              <button ref={newGroupBtn} type="button" className="mm-item" role="menuitem" onClick={() => setNaming(true)}>
                <span className="mm-mark"><PlusIcon /></span>
                <span className="mm-label">New group…</span>
                <span className="mm-count" />
              </button>
            )}
          </Menu>
        )}
      {confirm && (
        <div className="move-confirm">
          <p>{`Move ${me} to ${confirm.name}? ${joinNames([me, ...others(confirm).map((m) => m.name)])} will share sessions${confirm.environments ? " and environments" : ""}.`}</p>
          <div className="acts end">
            <button type="button" className="quiet" data-cancel="confirm" disabled={busy} onClick={() => { setConfirm(null); setError(null); }}>Cancel</button>
            <button ref={confirmBtn} type="button" className="btn primary" disabled={busy} onClick={() => void doConfirm()}>{busy ? "Moving…" : "Move"}</button>
          </div>
        </div>
      )}
      {error && <p className="hot-text">{error}</p>}
    </div>
  );
}
