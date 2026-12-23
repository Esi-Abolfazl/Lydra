import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { groupKey, joinNames, shownName } from "../format";
import type { AccountStatus } from "../types";
import { CheckIcon, ChevronDownIcon, PlusIcon } from "./icons";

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

const MENU_W = 200;
const GAP = 4;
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
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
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

  // A fixed popover: the open row clips its children (overflow hidden), so it is placed from the button's rect.
  const place = () => {
    const b = btn.current?.getBoundingClientRect();
    if (!b) return;
    const h = menu.current?.offsetHeight ?? 0;
    const left = Math.max(GAP, Math.min(b.right - MENU_W, window.innerWidth - MENU_W - GAP));
    const below = b.bottom + GAP;
    const want = below + h > window.innerHeight && b.top - GAP - h >= 0 ? b.top - GAP - h : below;
    const top = Math.max(GAP, Math.min(want, window.innerHeight - h - GAP));
    setPos({ left, top });
  };
  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("resize", place);
    // A scroll elsewhere moves the button away from the menu: close instead of chasing it.
    const scroll = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) close(false);
    };
    window.addEventListener("scroll", scroll, true);
    const ro = new ResizeObserver(place);
    if (menu.current) ro.observe(menu.current);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
      ro.disconnect();
    };
  }, [open, naming]);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) close(false);
    };
    const blur = () => close(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("blur", blur);
    };
  }, [open]);

  const items = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button.mm-item") ?? []);
  useEffect(() => {
    if (open && !naming) items()[0]?.focus({ preventScroll: true });
  }, [open]);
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

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (naming) {
        refocusNewGroup.current = true;
        setNaming(false);
        setDraft("");
        setCreateError(null);
      } else close(true);
      return;
    }
    if (e.key === "Tab") {
      // Focus goes back to Move to first, so the browser's Tab continues from the row, not from the page end.
      btn.current?.focus();
      close(false);
      return;
    }
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === "ArrowDown" ? (at + 1) % list.length : e.key === "ArrowUp" ? (at - 1 + list.length) % list.length : e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    list[to]?.focus({ preventScroll: true });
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
      {open &&
        createPortal(
          <div ref={menu} className="move-menu" role="menu" aria-label={`Move ${me} to`} style={{ left: pos?.left ?? 0, top: pos?.top ?? 0 }} onKeyDown={onMenuKey}>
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
          </div>,
          document.body,
        )}
      {confirm && (
        <div className="move-confirm">
          <p>{`Move ${me} to ${confirm.name}? ${joinNames([me, ...others(confirm).map((m) => m.name)])} will share sessions${confirm.environments ? " and environments" : ""}.`}</p>
          <div className="acts end">
            <button type="button" className="quiet" disabled={busy} onClick={() => { setConfirm(null); setError(null); }}>Cancel</button>
            <button ref={confirmBtn} type="button" className="btn primary" disabled={busy} onClick={() => void doConfirm()}>{busy ? "Moving…" : "Move"}</button>
          </div>
        </div>
      )}
      {error && <p className="hot-text">{error}</p>}
    </div>
  );
}
