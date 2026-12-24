// The Accounts list: a grid of sync groups and account rows with one Tab stop, its toolbar menu and the sync line.
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { attentionFor } from "../attention";
import { firstGrapheme, fmtSpan, groupKey, OLD_READING_MS, shownName, textOn, updatedText } from "../format";
import type { AccountStatus, StatusPayload } from "../types";
import GroupHeader from "./GroupHeader";
import { Meter, pctClass } from "./LimitRow";
import Menu from "./Menu";
import type { GroupInfo } from "./MoveTo";
import { MoreIcon, SyncIcon } from "./icons";
import { useRoving } from "./useRoving";
import { useRowSlides } from "./motion";

/** Display order: 5-hour, 7-day, then per-model rows (the data keeps usage-band's order). */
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

const STATUS_CLASS = { unresolved: "hot", out: "hot", nearly: "hot" } as const;

/** The account's one most urgent problem (attention.ts), else why there are no numbers. */
export function problemOf(a: AccountStatus): { cls: string; text: string } | null {
  const [top] = attentionFor(a);
  if (top) return { cls: STATUS_CLASS[top.kind], text: top.text };
  if (a.state === "unreadable") return { cls: "hot", text: "Usage file unreadable · open this account once" };
  if (a.state === "no_data") return { cls: "", text: "No data yet · open this account once" };
  return null;
}

export const SIGN_IN_NOTE = "Quit your other Claude windows before you sign in. The sign-in can open in another account.";

/** Another account has a Claude window open. */
export const othersRunning = (all: AccountStatus[], id: string) => all.some((o) => o.id !== id && o.running);
export const signInNote = (a: AccountStatus, otherRunning: boolean) => !a.resolved && otherRunning;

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
  /** Another account has a Claude window open. */
  otherRunning: boolean;
  /** Focus moved here: it becomes the selected account. */
  onSelect: (id: string) => void;
  /** A click or Return: the details are what the user wants. */
  onShow: (id: string, focus: boolean) => void;
  onOpen: (id: string) => void;
}

export function AccountRow({ a, selected, nowMs, opening, leaving, openError, otherRunning, onSelect, onShow, onOpen }: RowProps) {
  const sub = useId();
  const s = problemOf(a);
  // An old reading shows its age on the row itself; a fresh one only in the details.
  const old = a.at != null && nowMs - a.at > OLD_READING_MS;
  const week = a.limits.find((l) => l.kind === "seven_day");
  const minis = a.state === "ok" ? displayOrder(a.limits).filter((l) => l.kind in RANK) : [];
  const note = signInNote(a, otherRunning);
  const status = (
    <>
      {s ? (
        <span className={s.cls}>{keep(s.text)}</span>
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
    <div role="row" className={`acct${minis.length ? "" : " no-meters"}`} data-row data-row-id={a.id} data-slide={a.id} tabIndex={-1}
      aria-label={`${shownName(a)}${a.useNext ? ", use next" : ""}`} aria-describedby={minis.length ? `${sub} ${sub}m` : sub} aria-selected={selected} aria-current={selected || undefined}
      onFocus={(e) => e.target === e.currentTarget && onSelect(a.id)}
      onClick={() => onShow(a.id, false)}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); onShow(a.id, true); } }}>
      <div role="gridcell" className="acct-cell">
        <Chip a={a} />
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
      <div role="gridcell" className="acct-open">
        <OpenButton a={a} opening={opening} off={leaving} onOpen={onOpen} tabIndex={-1} />
      </div>
      {note && (
        <div role="gridcell" className="acct-notes">
          <p className="dim">{SIGN_IN_NOTE}</p>
        </div>
      )}
    </div>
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
  onEnvironments: (group: string, on: boolean) => Promise<string | null>;
  onRename: (from: string, to: string) => Promise<string | null>;
  onStray?: (group: string, act: "rename" | "environments", text: string) => void;
}

export function AccountList({ p, selected, opening, removing = {}, openErrors, onSelect, onShow, onOpen, onEnvironments, onRename, onStray }: ListProps) {
  const roving = useRoving<HTMLDivElement>();
  const uid = useId();
  const { groups, sections } = sectionsOf(p);
  useRowSlides(roving.ref, sections.map((s) => [s.group?.name ?? "", ...s.rows.map((a) => a.id)].join("\n")).join("\n\n"));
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
  return (
    <>
      {p.accounts.length > 1 && groups.length === 0 && <p className="dim list-note">Accounts don't share sessions. To sync two, select one and choose Move to…</p>}
      <div role="grid" className="acct-grid" aria-label="Accounts" ref={roving.ref} onFocus={clearHeader} onKeyDown={roving.onGridKeyDown}>
        {sections.map((sec, i) => (
          <div key={sec.group ? `g:${sec.group.name}` : `none-${!!sec.flat}`} role="rowgroup" aria-labelledby={sec.flat ? undefined : `${uid}-${i}`}>
            {sec.group ? (
              <GroupHeader id={`${uid}-${i}`} group={sec.group} names={p.groups} syncEnabled={p.syncEnabled} onStray={onStray && ((act, text) => onStray(sec.group!.name, act, text))}
                onEnvironments={(on) => onEnvironments(sec.group!.name, on)} onRename={(to) => onRename(sec.group!.name, to)} />
            ) : (
              !sec.flat && (
                <div role="row" className="group-line" data-slide="not-synced">
                  <div role="gridcell"><h2 className="group-h" id={`${uid}-${i}`}>Not synced</h2></div>
                </div>
              )
            )}
            {sec.rows.map((a) => (
              <AccountRow key={a.id} a={a} selected={selected === a.id} nowMs={p.nowMs} opening={opening.has(a.id)} leaving={a.id in removing} openError={openErrors[a.id]}
                otherRunning={othersRunning(p.accounts, a.id)} onSelect={onSelect} onShow={onShow} onOpen={onOpen} />
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

/** The toolbar's ⋯. `onRestartAll` is macOS only, like the button in Settings. */
export function AccountsMenu({ onRefresh, onRestartAll, restarting }: { onRefresh: () => void; onRestartAll?: () => void; restarting: boolean }) {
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
