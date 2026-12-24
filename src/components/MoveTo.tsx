import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { groupKey, isolate, joinNames, shownName } from "../format";
import type { AccountStatus } from "../types";
import { CheckIcon, PlusIcon } from "./icons";
import Menu from "./Menu";
import { holdsFocus, useMounted } from "./Views";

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
  /** A move of this account is running. */
  moving?: boolean;
  /** Another action on this account is running. */
  off?: boolean;
  /** An error that ended after this fact left the screen. */
  onStray?: (text: string) => void;
  /** `engaged`: a menu or confirm is open. `confirm`: the question shows. `naming`: the new group step, with its own main button. */
  onLayer?: (layer: { engaged: boolean; confirm: boolean; naming: boolean }) => void;
  /** Another question opened: this one closes. */
  dropQuestion?: boolean;
}

const DEFAULT_HINT = `Press ${/Mac/.test(navigator.userAgent) ? "Return" : "Enter"} to create it.`;

/** The "Sync group" fact: the group or "Not synced", and a Move to menu: any group, a new one, or none. Moving into a group that has other accounts asks first. */
export default function MoveTo({ a, groups, onSetGroup, moving = false, off = false, onStray, onLayer, dropQuestion = false }: Props) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  // The group's name only: its members are read on each render.
  const [confirm, setConfirm] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  const newGroupBtn = useRef<HTMLButtonElement>(null);
  const refocusNewGroup = useRef(false);
  const mounted = useMounted();
  /** The new group step is on screen, so it can show its own error. */
  const step = useRef(false);
  step.current = open && naming;

  const busy = applying || moving;
  const current = (g: GroupInfo) => a.group != null && groupKey(a.group) === groupKey(g.name);
  const me = shownName(a);
  const others = (g: GroupInfo) => g.members.filter((m) => m.id !== a.id);
  const target = confirm == null ? undefined : groups.find((g) => groupKey(g.name) === groupKey(confirm));

  const close = (refocus: boolean) => {
    setOpen(false);
    setNaming(false);
    setDraft("");
    setCreateError(null);
    if (refocus) btn.current?.focus();
  };

  useEffect(() => onLayer?.({ engaged: open || confirm != null, confirm: confirm != null, naming }), [open, naming, confirm]);
  useEffect(() => {
    if (!dropQuestion) return;
    // The other question has the focus now.
    refocus.current = false;
    setConfirm(null);
    setError(null);
  }, [dropQuestion]);
  useEffect(() => {
    if (open && !naming && refocusNewGroup.current) {
      refocusNewGroup.current = false;
      newGroupBtn.current?.focus({ preventScroll: true });
    }
  }, [naming]);
  // The confirm starts on Cancel. When it closes, "Move to…" takes the focus back unless the user went elsewhere.
  const wasConfirming = useRef(false);
  const refocus = useRef(false);
  useEffect(() => {
    if (confirm) cancelBtn.current?.focus();
    else if (wasConfirming.current && refocus.current) btn.current?.focus();
    wasConfirming.current = confirm != null;
  }, [confirm]);
  const dismiss = () => {
    refocus.current = holdsFocus(root.current);
    setConfirm(null);
  };
  // A layout effect: the confirm has just left the page, and App would hand its lost focus to the page title.
  useLayoutEffect(() => {
    if (confirm == null || target || busy) return;
    if (holdsFocus(root.current)) btn.current?.focus();
    refocus.current = false;
    setConfirm(null);
    setError(`${isolate(confirm)} no longer exists.`);
  }, [confirm, target, busy]);

  const apply = async (g: string | null): Promise<string | null> => {
    setApplying(true);
    const err = await onSetGroup(a.id, g);
    setApplying(false);
    return err;
  };
  const fail = (err: string) => (mounted.current ? setError(err) : onStray?.(err));

  const moveTo = async (g: GroupInfo | null) => {
    setError(null);
    setConfirm(null);
    if (g && others(g).length > 0) {
      close(false);
      setConfirm(g.name);
      return;
    }
    close(true);
    const err = await apply(g ? g.name : null);
    if (err) fail(err);
  };

  const doConfirm = async () => {
    if (!target || busy) return;
    setError(null);
    const err = await apply(target.name);
    if (err) fail(err);
    else dismiss();
  };
  const cancel = () => {
    if (busy) return;
    dismiss();
    setError(null);
  };

  const name = draft.trim();
  const same = groups.find((g) => groupKey(g.name) === groupKey(name));
  const hint = createError ?? (same ? (current(same) ? `${me} is already in ${same.name}.` : `${same.name} already exists.`) : DEFAULT_HINT);
  const createOff = name === "" || (same != null && current(same));
  const create = async () => {
    if (createOff || busy) return;
    if (same) {
      await moveTo(same);
      return;
    }
    setCreateError(null);
    const err = await apply(name);
    if (!err) close(false);
    else if (mounted.current && step.current) setCreateError(err);
    else fail(err);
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
        <span className="mm-label"><bdi>{label}</bdi></span>
        <span className="mm-count">{g ? `${g.members.length} ${g.members.length === 1 ? "account" : "accounts"}` : ""}</span>
      </button>
    );
  };

  return (
    <div ref={root} className="move">
      <div className="fact">
        <span className="nowrap">Sync group</span>
        <span className="fact-value">
          <span><bdi>{a.group ?? "Not synced"}</bdi></span>
          <button ref={btn} type="button" className="btn fact-btn" data-move-for={a.id} aria-haspopup="menu" aria-expanded={open} aria-disabled={busy || off || confirm != null || undefined} data-busy={(busy && confirm == null) || undefined}
            onClick={() => { if (!busy && !off && confirm == null) open ? close(false) : setOpen(true); }}>
            {/* The confirm says "Moving…" itself. */}
            {busy && confirm == null ? <span className="as-move">Moving…</span> : "Move to…"}
          </button>
        </span>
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
                  <input type="text" className="mm-input" aria-label="New group name" placeholder="Group name" maxLength={32} autoFocus readOnly={busy} value={draft}
                    onChange={(e) => { setDraft(e.target.value); setCreateError(null); }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void create(); } }} />
                  <button type="button" className="btn primary" disabled={createOff} aria-disabled={busy || undefined} onClick={() => void create()}>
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
      {confirm != null && target && (
        <div className="move-confirm">
          <p>{`Move ${isolate(me)} to ${isolate(target.name)}? ${joinNames([me, ...others(target).map((m) => m.name)].map(isolate))} will share sessions${target.environments ? " and environments" : ""}.`}</p>
          <div className="acts end">
            <button ref={cancelBtn} type="button" className="btn" data-cancel="confirm" aria-disabled={busy || undefined} onClick={cancel}>Cancel</button>
            <button type="button" className="btn primary" aria-disabled={busy || undefined} data-busy={busy || undefined} onClick={() => void doConfirm()}>{busy ? "Moving…" : "Move"}</button>
          </div>
        </div>
      )}
      {error && <p className="hot-text" role="alert">{error}</p>}
    </div>
  );
}
