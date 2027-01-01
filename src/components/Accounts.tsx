// The Accounts list: a grid of sync groups and account rows with one Tab stop, its toolbar menu and the sync line.
import choices from "../choices.json";
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { attentionFor } from "../attention";
import { firstGrapheme, fmtSpan, groupKey, OLD_READING_MS, shownName, textOn, updatedText } from "../format";
import { LINUX } from "../system";
import type { AccountStatus, StatusPayload } from "../types";
import GroupHeader from "./GroupHeader";
import { Meter, pctClass } from "./LimitRow";
import Menu from "./Menu";
import type { GroupInfo } from "./MoveTo";
import { GripIcon, MoreIcon, SyncIcon } from "./icons";
import {
  DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { VERTICAL_SCROLL, noMotion, settleDrop, sortCollision, verticalOnly } from "./sorting";
import { useRoving } from "./useRoving";
import { useRowSlides } from "./motion";

/** Display order: 5-hour, 7-day, then per-model rows (the data keeps Lydra Band's order). */
const RANK: Record<string, number> = { five_hour: 0, seven_day: 1 };
export const displayOrder = <T extends { kind: string }>(rows: T[]): T[] =>
  [...rows].sort((x, y) => (RANK[x.kind] ?? 2) - (RANK[y.kind] ?? 2));

/** One section per sync group in payload order, then the accounts that sync with none. Flat for one account or no group. */
export function sectionsOf(p: StatusPayload) {
  const inGroup = (g: string) => p.accounts.filter((a) => a.group != null && groupKey(a.group) === groupKey(g));
  const groups: GroupInfo[] = p.groups.map((g) => ({ name: g, environments: p.environmentGroups.includes(g), members: inGroup(g).map((a) => ({ id: a.id, name: shownName(a) })) }));
  const flat = p.accounts.length === 1 || groups.length === 0;
  const loose = p.accounts.filter((a) => a.group == null);
  const sections: { group?: GroupInfo; flat?: boolean; rows: AccountStatus[] }[] = flat
    ? [{ flat, rows: p.accounts }]
    : [...groups.map((group) => ({ group, rows: inGroup(group.name) })), ...(loose.length > 0 ? [{ rows: loose }] : [])];
  return { groups, sections, order: sections.flatMap((s) => s.rows.map((a) => a.id)) };
}

/** No-break spaces inside "2d 6h" and "9 d", and before " ·", so a wrapped status line never splits a time or orphans a separator. */
const keep = (t: string) => t.replace(/([dhm]) (?=\d)/g, "$1\u00a0").replace(/(\d) (?=[a-z])/g, "$1\u00a0").replace(/([dhm]|min) (?=ago\b)/g, "$1\u00a0").replace(/ ·/g, "\u00a0·");

const STATUS_CLASS = { unresolved: "hot", shared: "hot", out: "hot", nearly: "hot" } as const;

/** The account's one most urgent problem (attention.ts), else why there are no numbers. */
export function problemOf(a: AccountStatus): { cls: string; text: string } | null {
  const [top] = attentionFor(a);
  if (top) return { cls: STATUS_CLASS[top.kind], text: top.text };
  if (a.kind === "gemini") return null;
  if (a.kind === "antigravity") {
    if (a.state === "no_data") return { cls: "", text: "No quota data yet · sign in to agy, then Refresh" };
    return null;
  }
  if (a.state === "unreadable") return { cls: "hot", text: "Usage file unreadable · open this account once" };
  if (a.state === "no_data") return { cls: "", text: "No data yet · open this account once" };
  return null;
}

export const SIGN_IN_NOTE = LINUX
  ? "Click Open here, then sign in within 10 minutes. After that, the browser opens your default account."
  : "Quit your other Claude windows before you sign in. The sign-in can open in another account.";
/** The row's short form: its own Open needs the warning, the details say why. */
const SIGN_IN_ROW = LINUX ? SIGN_IN_NOTE : "Quit your other Claude windows first.";

export const SAME_LOGIN_NOTE = "One of the two has the wrong sign-in. Quit all Claude windows, open that account here, sign out in Claude, then sign in again.";
export const GEMINI_SIGN_IN_NOTE = "Click Open to launch Gemini CLI in Terminal and sign in with Google. Each account uses its own isolated GEMINI_CLI_HOME folder.";
export const GEMINI_SAME_LOGIN_NOTE = "One of the two has the wrong sign-in. Open that profile in Terminal and run /auth to switch Google accounts.";
export const ANTIGRAVITY_SIGN_IN_NOTE = "Click Open to launch agy in Terminal and sign in with Google, then click Refresh to load your 5-hour and weekly limits.";

/** On Linux the browser finds this account only for a while after its Open (`sign_in_route.rs`), whatever else runs. */
export const signInNote = (a: AccountStatus) => (a.kind ?? "claude") === "claude" && !a.resolved && (LINUX ? !a.isDefault : a.otherRunning);

export function Chip({ a }: { a: AccountStatus }) {
  return (
    <span className="chip" style={{ background: a.solid, color: textOn(a.solid) }} aria-hidden="true">
      {firstGrapheme(shownName(a))}
    </span>
  );
}

/** An account's Open: in its row, and pinned under its details. A busy button keeps the focus. */
export function OpenButton({ a, opening, off = false, onOpen, className = "", tabIndex, long }: { a: AccountStatus; opening: boolean; off?: boolean; onOpen: (id: string) => void; className?: string; tabIndex?: number; /** Pinned: it has room to say what the number counts. */ long?: boolean }) {
  const count = a.newCount > 999 ? "999+" : a.newCount;
  const name = shownName(a);
  return (
    <button type="button" className={`btn open-btn ${className}`} data-open-for={a.id} tabIndex={tabIndex} aria-disabled={opening || off || undefined} data-busy={opening || undefined}
      aria-label={opening ? `Opening ${name}` : a.newCount > 0 ? `Open ${name}, ${count} new` : `Open ${name}`}
      title={!long && a.newCount > 0 ? `${count} new session${a.newCount === 1 ? "" : "s"}` : undefined}
      onClick={(e) => { e.stopPropagation(); if (!opening && !off) onOpen(a.id); }}>
      {opening ? "Opening…" : long && a.newCount > 0 ? `Open · ${count} new` : "Open"}
      {!opening && !long && a.newCount > 0 && <em>{count}</em>}
    </button>
  );
}

export interface RowProps {
  a: AccountStatus;
  selected: boolean;
  nowMs: number;
  opening: boolean;
  /** The account is being removed: it cannot open. */
  leaving: boolean;
  openError?: string;
  /** Focus moved here: it becomes the selected account. */
  onSelect: (id: string) => void;
  /** A click or Return: the details are what the user wants. */
  onShow: (id: string, focus: boolean) => void;
  onOpen: (id: string) => void;
  /** While the order is edited: the grip in place of the chip. */
  sort?: ReturnType<typeof useSortable>;
  /** The order is edited, so the row neither opens nor shows its details. */
  ordering?: boolean;
}

export function AccountRow({ a, selected, nowMs, opening, leaving, openError, onSelect, onShow, onOpen, sort, ordering }: RowProps) {
  const sub = useId();
  const s = problemOf(a);
  const gemini = a.kind === "gemini";
  // An old reading shows its age on the row itself; a fresh one only in the details.
  const old = !gemini && a.at != null && nowMs - a.at > OLD_READING_MS;
  const week = a.limits.find((l) => l.kind === "seven_day");
  const minis = a.state === "ok" ? displayOrder(a.limits).filter((l) => l.kind in RANK) : [];
  const note = signInNote(a);
  const status = (
    <>
      {s ? (
        <span className={s.cls}>{keep(s.text)}</span>
      ) : gemini ? (
        <>
          <span>{a.email ?? a.plan ?? "Gemini CLI"}</span>
          {a.sessionCount != null && a.sessionCount > 0 && <span>{keep(`${a.sessionCount} ${a.sessionCount === 1 ? "session" : "sessions"}`)}</span>}
        </>
      ) : (
        <>
          {a.plan && <span>{a.plan}</span>}
          {!old && week?.leftMs != null && <span>{keep(`Week resets in ${fmtSpan(week.leftMs)}`)}</span>}
        </>
      )}
      {old && <span>{keep(updatedText(a.at!, nowMs))}</span>}
    </>
  );
  return (
    <div role="row" className={`acct${minis.length ? "" : " no-meters"}`} data-row={ordering ? undefined : true} data-row-id={a.id} data-slide={a.id} tabIndex={-1}
      aria-label={`${shownName(a)}${a.useNext ? ", use next" : ""}`} aria-describedby={minis.length ? `${sub} ${sub}m` : sub} aria-selected={selected} aria-current={selected || undefined}
      {...(ordering ? {} : {
        onFocus: (e: React.FocusEvent) => { if (e.target === e.currentTarget) onSelect(a.id); },
        onClick: () => onShow(a.id, false),
        onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); onShow(a.id, true); } },
      })}
      ref={sort?.setNodeRef} data-dragging={sort?.isDragging || undefined}
      style={sort && { transform: CSS.Translate.toString(sort.transform), transition: sort.transition, zIndex: sort.isDragging ? 2 : undefined }}>
      <div role="gridcell" className="acct-cell">
        {sort ? (
          <button type="button" className="grip" data-grip={a.id} title="Drag to reorder" {...sort.listeners} {...sort.attributes} aria-label={`Reorder ${shownName(a)}`}><GripIcon /></button>
        ) : (
          <Chip a={a} />
        )}
        <span className="acct-name">
          <span><bdi>{shownName(a)}</bdi></span>
          {a.useNext && <span className="tag use-next">Use next</span>}
        </span>
        {openError ? (
          // The status stays unseen under the one line, so the row keeps its height. The details have the full text.
          <span className="a-sub failed" id={sub}>
            <span className="was" aria-hidden="true">{status}</span>
            <span className="hot" role="alert">Could not open<span className="sr-only">: {openError}</span></span>
          </span>
        ) : (
          <span className="a-sub" id={sub}>{status}</span>
        )}
        {minis.length > 0 && (
          <>
            <span className="a-mini" aria-hidden="true">
              {minis.map((l) => (
                <span key={l.kind} className="m">
                  <span>{l.kind === "five_hour" ? "5h" : "7d"}</span>
                  <Meter row={l} thin />
                  <span className={`pct ${pctClass(l)}`}>{l.pct}%</span>
                </span>
              ))}
            </span>
            <span className="sr-only" id={`${sub}m`}>{minis.map((l) => `${l.label} ${l.pct}%`).join(", ")}</span>
          </>
        )}
      </div>
      <div role="gridcell" className="acct-open" style={ordering ? { visibility: "hidden" } : undefined}>
        <OpenButton a={a} opening={opening} off={leaving} onOpen={onOpen} tabIndex={-1} />
      </div>
      {note && (
        <div role="gridcell" className="acct-notes">
          <p className="dim">{SIGN_IN_ROW}</p>
        </div>
      )}
    </div>
  );
}

function SortableRow(p: RowProps) {
  return <AccountRow {...p} sort={useSortable({ id: p.a.id, transition: noMotion() ? null : undefined })} />;
}

/** Drag by the grip, or Space, the arrow keys and Space again. A drag stays in its section: another group shares sessions. */
function Sortable({ rows, dragging, onOrder, children }: { rows: AccountStatus[]; dragging?: RefObject<boolean>; onOrder: (ids: string[]) => void; children: ReactNode }) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = rows.map((a) => a.id);
  // An account can leave while its row is dragged.
  const place = (id: UniqueIdentifier, at: UniqueIdentifier = id) => ids.includes(String(id)) ? `${shownName(rows[ids.indexOf(String(id))])} is at ${ids.indexOf(String(at)) + 1} of ${ids.length}.` : "";
  const say = ({ active, over }: Pick<DragEndEvent, "active" | "over">) => place(active.id, over?.id);
  // Later: the Escape that ends a drag reaches the window after this.
  const ended = () => setTimeout(() => { if (dragging) dragging.current = false; });
  return (
    <DndContext sensors={sensors} collisionDetection={sortCollision} modifiers={[verticalOnly]} autoScroll={VERTICAL_SCROLL}
      accessibility={{ container: document.body, announcements: { onDragStart: say, onDragOver: say, onDragEnd: say, onDragCancel: ({ active }) => place(active.id) } }}
      onDragStart={() => { if (dragging) dragging.current = true; }} onDragCancel={ended}
      onDragEnd={({ active, over, activatorEvent }) => {
        ended();
        settleDrop((activatorEvent.target as Element).closest(".acct"));
        if (over && over.id !== active.id && ids.includes(String(active.id))) onOrder(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))));
      }}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>{children}</SortableContext>
    </DndContext>
  );
}

interface ListProps {
  p: StatusPayload;
  selected: string | null;
  opening: ReadonlySet<string>;
  /** Accounts that are being removed, by ID. */
  removing?: Record<string, boolean>;
  openErrors: Record<string, string>;
  onSelect: RowProps["onSelect"];
  onShow: RowProps["onShow"];
  onOpen: RowProps["onOpen"];
  /** "Edit order" is on. */
  ordering?: boolean;
  /** A row is held. */
  dragging?: RefObject<boolean>;
  /** A new order: every account, first to last. */
  onReorder: (ids: string[]) => void;
  onEnvironments: (group: string, on: boolean) => Promise<string | null>;
  onRename: (from: string, to: string) => Promise<string | null>;
  onStray?: (group: string, act: "rename" | "environments", text: string) => void;
}

export function AccountList({ p, selected, opening, removing = {}, openErrors, onSelect, onShow, onOpen, ordering = false, dragging, onReorder, onEnvironments, onRename, onStray }: ListProps) {
  const roving = useRoving<HTMLDivElement>();
  const uid = useId();
  const { groups, sections, order } = sectionsOf(p);
  const keys = sections.map((s) => [s.group?.name ?? "", ...s.rows.map((a) => a.id)].join("\n")).join("\n\n");
  useRowSlides(roving.ref, keys, !ordering); // a drop plays its own
  // The group's header sticks over the list: a focused row scrolls in below it, however tall it is.
  const clearHeader = (e: React.FocusEvent<HTMLElement>) => {
    roving.onFocus(e);
    const row = e.target as HTMLElement;
    const head = row.matches('.acct[role="row"]') ? row.parentElement?.querySelector<HTMLElement>(".group-line") : null;
    if (!head) return;
    row.style.scrollMarginTop = `${head.offsetHeight + 2}px`;
    // WebKit focuses the row when its Open is pressed: a scroll then would move the button before the release.
    if (row.matches(":focus-visible")) row.scrollIntoView?.({ block: "nearest" });
  };
  const rowsOf = (rows: AccountStatus[]) => {
    const sorts = ordering && rows.length > 1;
    const Row = sorts ? SortableRow : AccountRow;
    const list = rows.map((a) => (
      <Row key={a.id} a={a} selected={selected === a.id} nowMs={p.nowMs} opening={opening.has(a.id)} leaving={a.id in removing} openError={openErrors[a.id]}
        onSelect={onSelect} onShow={onShow} onOpen={onOpen} ordering={ordering} />
    ));
    if (!sorts) return list;
    const ids = new Set(rows.map((a) => a.id));
    return <Sortable rows={rows} dragging={dragging} onOrder={(moved) => { const next = [...moved]; onReorder(order.map((id) => (ids.has(id) ? next.shift()! : id))); }}>{list}</Sortable>;
  };
  return (
    <>
      {p.syncEnabled && p.accounts.length > 1 && groups.length === 0 && <p className="dim list-note">
        {ordering && <span className="over">Drag an account by its handle to change the order.</span>}
        <span style={ordering ? { visibility: "hidden" } : undefined}>Accounts don't share sessions. To sync two, select one and choose Move to…</span>
      </p>}
      <div role="grid" className="acct-grid" aria-label="Accounts" ref={roving.ref} data-ordering={ordering || undefined} onFocus={ordering ? undefined : clearHeader} onKeyDown={ordering ? undefined : roving.onGridKeyDown}>
        {sections.map((sec, i) => (
          <div key={sec.group ? `g:${sec.group.name}` : `none-${!!sec.flat}`} role="rowgroup" aria-labelledby={sec.flat ? undefined : `${uid}-${i}`}>
            {sec.group ? (
              <GroupHeader id={`${uid}-${i}`} group={sec.group} names={p.groups} ordering={ordering} syncEnabled={p.syncEnabled} onStray={onStray && ((act, text) => onStray(sec.group!.name, act, text))}
                onEnvironments={(on) => onEnvironments(sec.group!.name, on)} onRename={(to) => onRename(sec.group!.name, to)} />
            ) : (
              !sec.flat && (
                <div role="row" className="group-line" data-slide="not-synced">
                  <div role="gridcell"><h2 className="group-h" id={`${uid}-${i}`}>{choices.words.notSynced}</h2></div>
                </div>
              )
            )}
            {rowsOf(sec.rows)}
          </div>
        ))}
      </div>
    </>
  );
}

/** The toolbar's ⋯. `onRestartAll` is macOS only, like the button in Settings. */
export function AccountsMenu({ onRefresh, onRestartAll, restarting, ordering, onOrder }: { onRefresh: () => void; onRestartAll?: () => void; restarting: boolean; ordering: boolean; /** Absent when no account has another to change places with. */ onOrder?: () => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const item = (label: string, act: () => void, off = false): ReactNode => (
    <button type="button" className="mm-item" role="menuitem" aria-disabled={off || undefined} onClick={() => { if (off) return; close(true); act(); }}>
      <span />
      <span className="mm-label">{label}</span>
      <span />
    </button>
  );
  return (
    <>
      <button ref={btn} type="button" className="icon-btn" aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreIcon />
      </button>
      {open && (
        <Menu anchor={btn} onClose={close} label="More actions" className="more-menu">
          {onOrder && item(ordering ? "Done editing order" : "Edit order", onOrder)}
          {item("Refresh", onRefresh)}
          {onRestartAll && item(restarting ? "Restarting…" : "Restart all Claude windows…", onRestartAll, restarting)}
        </Menu>
      )}
    </>
  );
}

interface Notice {
  id: number;
  text: string;
  quiet?: boolean;
}

/** An action error on a footer line of its own, with Dismiss. `quiet`: already announced where it happened. */
export function ErrorLine({ id, text, onDismiss, quiet }: Notice & { onDismiss: () => void }) {
  // The message takes its room from the list, so the focused row can end up under it.
  useLayoutEffect(() => {
    document.activeElement?.closest("[data-row]")?.scrollIntoView({ block: "nearest" });
  }, [id]);
  return (
    <div className="footer">
      <span key={id} className="line bad full" role={quiet ? undefined : "alert"}>{text}</span>
      <button type="button" className="quiet nowrap" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}

interface SyncProps {
  p: StatusPayload | null;
  /** The newest action error not yet dismissed. It takes the line first; the others and the sync state wait. */
  stray?: Notice;
  onDismiss?: () => void;
  /** A Sync now that failed. */
  error: string | null;
  /** A status read that failed after an earlier one worked. It takes the line: the rows on screen may be old. */
  readError?: string | null;
  /** "Home removed.": shown in place of the sync state. */
  plain?: string | null;
  onSync: () => void;
  onRetry?: () => void;
}

/** The line under the list: sync, or an error. A failure shows its start; "Show" opens the whole reason. An action error shows whole. */
export function SyncLine({ p, stray, onDismiss, error, readError, plain, onSync, onRetry }: SyncProps) {
  const [full, setFull] = useState(false);
  const bad = stray != null || readError != null || error != null || (p?.sync != null && !p.sync.ok);
  // A plain line stands in for the sync line, never for a failure.
  const line = stray?.text ?? readError ?? error ?? (bad ? null : plain) ?? p?.syncLine ?? "";
  const short = bad && !stray ? line.split(/ · |: /)[0] : line;
  return (
    <div className="footer">
      <span key={stray?.id} className={`line${bad ? " bad" : ""}${stray || (full && short !== line) ? " full" : ""}`} role={(stray && !stray.quiet) || readError ? "alert" : undefined}>{full ? line : short}</span>
      {stray && <button type="button" className="quiet nowrap" onClick={onDismiss}>Dismiss</button>}
      {short !== line && (
        <button type="button" className="quiet nowrap" aria-expanded={full} onClick={() => setFull(!full)}>{full ? "Hide" : "Show"}</button>
      )}
      {readError ? (
        <button type="button" className="quiet nowrap" onClick={onRetry}>Try again</button>
      ) : (
        p?.syncActive && (
          <button type="button" className="quiet nowrap" aria-disabled={p.syncing || undefined} onClick={() => { if (!p.syncing) onSync(); }}>
            <SyncIcon />
            Sync now
          </button>
        )
      )}
    </div>
  );
}
