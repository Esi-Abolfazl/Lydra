// The Needs You list: a grid with one Tab stop, and the lines under it for what is still read or cannot be.
import { useEffect, useState, type MouseEvent } from "react";
import { hostKey, hostLabel, machineLine, timeText } from "../hub";
import type { StatusPayload } from "../types";
import type { NeedsItem } from "../needsYou";
import type { HubData } from "../useHub";
import { ChevronRightIcon, NeedsYouIcon } from "./icons";
import { placeLabel } from "./Frame";
import { useRoving } from "./useRoving";
import { useRowSlides } from "./motion";
import { useSettled } from "./useSettled";
import { Empty, Failed } from "./Views";

/** The button a row carries. Approve and Dismiss are never one: the command must be in view. */
export interface RowAct {
  label: string;
  /** The same action under the details. */
  pin: string;
  busy?: boolean;
  run: () => void;
  /** Added to the button's name where several rows have the same label. */
  about?: string;
}

/** A row that moves up puts its button where another one was: a press on it is ignored for a moment. */
function RowButton({ act, at, onPress }: { act: RowAct; at: number; onPress: () => void }) {
  const settled = useSettled(String(at));
  return (
    <button type="button" className="btn" tabIndex={-1} aria-disabled={act.busy || undefined} data-busy={act.busy || undefined} aria-label={act.about && `${act.label}, ${act.about}`}
      onClick={(e: MouseEvent) => { e.stopPropagation(); if (settled(e)) onPress(); }}>{act.label}</button>
  );
}

/** An owner's action that failed. `said` is set where the details already announce it. */
export interface Failure {
  id: string;
  text: string;
  short: string;
  said: boolean;
}

interface ListProps {
  items: NeedsItem[];
  /** The items behind the "Show more" row, which stands where the first of them would. */
  folded: NeedsItem[];
  onUnfold: () => void;
  d: HubData;
  failures: Failure[];
  selected: string | null;
  actOf: (i: NeedsItem) => RowAct | null;
  onSelect: (id: string) => void;
  onShow: (id: string, focus: boolean) => void;
}

/** The second line: the place, then who asked. */
function subOf(i: NeedsItem, d: HubData): string {
  const j = d.jobs[hostKey(i.host)]?.find((x) => x.job.name === i.name);
  const who = i.type === "approval" ? j?.job.addedBy?.appName : i.type === "change" ? j?.change?.addedBy?.appName : undefined;
  return who ? `${placeLabel(i.place)} · ${who}` : placeLabel(i.place);
}

export function NeedsList({ items, folded, onUnfold, d, failures, selected, actOf, onSelect, onShow }: ListProps) {
  const roving = useRoving<HTMLDivElement>();
  const shown = items.filter((i) => !folded.includes(i));
  // Opening or closing the fold is another view: nothing animates.
  useRowSlides(roving.ref, shown.map((i) => i.id).join("\n"), !!d.view && pendingReads(d).length === 0, String(folded.length > 0));
  if (!items.length) return null;
  return (
    <div role="grid" className="needs-grid" aria-label="Needs You" ref={roving.ref} onFocus={roving.onFocus} onKeyDown={roving.onGridKeyDown}>
      {items.flatMap((i) => {
        if (i === folded[0]) return [
          <div key="more" role="row" className="lrow need need-more" data-row data-slide="more" tabIndex={-1} onClick={onUnfold}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onUnfold(); } }}>
            <span role="gridcell" className="need-cell">
              <span className="lrow-ico" aria-hidden="true"><NeedsYouIcon /></span>
              Show {folded.length} more failed job{folded.length === 1 ? "" : "s"}
            </span>
          </div>,
        ];
        if (folded.includes(i)) return [];
        const at = shown.indexOf(i);
        const act = actOf(i);
        const on = selected === i.id;
        const failure = failures.find((f) => f.id === i.id);
        return (
          <div key={i.id} role="row" className="lrow need" data-row data-row-id={`needs/${i.id}`} data-slide={i.id} tabIndex={-1}
            aria-selected={on} aria-current={on || undefined}
            onFocus={(e) => e.target === e.currentTarget && onSelect(i.id)}
            onClick={() => onShow(i.id, false)}
            onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); onShow(i.id, true); } }}>
            <span role="gridcell" className="need-cell">
              <span className="lrow-ico att"><NeedsYouIcon /></span>
              <span className="lrow-main">
                <b>{i.text}</b>
                <span className="lrow-sub">
                  {failure ? <span className="hot-text" role={failure.said ? undefined : "alert"}>{failure.short}{!failure.said && <span className="sr-only">. {failure.text}</span>}</span> : subOf(i, d)}
                </span>
              </span>
            </span>
            {act ? (
              <span role="gridcell">
                <RowButton act={act} at={at} onPress={() => { onSelect(i.id); if (!act.busy) act.run(); }} />
              </span>
            ) : (
              <span className="need-go" aria-hidden="true"><ChevronRightIcon /></span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** "Checking This Mac, nas…", and after 3 s who is waited for. */
function Checking({ names }: { names: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, []);
  return <p className="empty" role="status">{slow ? `Still waiting for ${names}.` : `Checking ${names}…`}</p>;
}

interface StatesProps {
  items: NeedsItem[];
  d: HubData;
  status: StatusPayload | null;
  statusError: string | null;
  failures: Failure[];
  onRetry: () => void;
}

/** Live machines whose first jobs or channels read has not come back. */
export const pendingReads = (d: HubData) => (d.view?.machines ?? []).filter((m) => {
  const k = hostKey(m.name);
  if (m.state === "checking") return true;
  if (m.state !== "online" && m.state !== "mismatch") return false;
  return (!d.jobs[k] && !d.jobErrors[k]) || (m.state === "online" && !!m.owner && !d.channels[k] && !d.channelErrors[k]);
});

/** What stands under the list, or alone when there is none. A failure without a row has its text here. */
export function NeedsStates({ items, d, status, statusError, failures, onRetry }: StatesProps) {
  const machines = d.view?.machines ?? [];
  const offline = machines
    .filter((m) => m.state === "offline")
    .map((m) => {
      const at = d.seen[hostKey(m.name)];
      return `${hostLabel(m.name)} is offline${at ? `, last read ${timeText(new Date(at).toISOString())}.` : ". Not read since Lydra started."}`;
    });
  // What answered but cannot be checked. A stopped hub on this Mac is usually an item of its own.
  const unchecked = machines
    .filter((m) => m.state === "error" || (m.state === "down" && !items.some((i) => i.type === "hub")))
    .map((m) =>
      m.name === null && d.view?.daemon === "starting"
        ? "Starting the background hub… After an update this can take a minute."
        : `${hostLabel(m.name)} could not be checked: ${machineLine(m).text}`);
  const unread = [...offline, ...unchecked];
  const pending = pendingReads(d);
  const errors = [
    ...(statusError ? [statusError] : []),
    ...(d.error ? [`Could not read the background hub: ${d.error}`] : []),
    ...(d.view?.hostsError ? [`Could not read the saved machines: ${d.view.hostsError}`] : []),
    ...machines
      .filter((m) => m.state === "online" || m.state === "mismatch")
      .flatMap((m) => {
        const k = hostKey(m.name);
        return [
          ...(d.jobErrors[k] ? [`Could not read jobs on ${hostLabel(m.name)}: ${d.jobErrors[k]}`] : []),
          ...(d.channelErrors[k] ? [`Could not read channels on ${hostLabel(m.name)}: ${d.channelErrors[k]}`] : []),
        ];
      }),
  ];
  const reading = (!status && !statusError) || (!d.view && !d.error) || pending.length > 0;
  const names = pending.map((m) => hostLabel(m.name)).join(", ") || "This Mac";
  return (
    <>
      {failures.filter((f) => !items.some((i) => i.id === f.id)).map((f) => <p key={f.id} className="error" role={f.said ? undefined : "alert"}>{f.text}</p>)}
      {errors.map((e) => <Failed key={e} retry={onRetry}>{e}</Failed>)}
      {reading && items.length === 0 && (
        <ul className="a-list" role="list" aria-busy="true" aria-label="Loading">
          {[0, 1].map((i) => <li key={i} className="a-item skeleton" />)}
        </ul>
      )}
      {reading ? <Checking names={names} /> : items.length === 0 && errors.length === 0 ? (
        <Empty title="Nothing needs you">
          <p className="dim">{unread.length ? unread.join(" ") : "Failed jobs, approvals and sign-ins show up here."}</p>
        </Empty>
      ) : (
        unread.map((o) => <p key={o} className="empty">{o}</p>)
      )}
    </>
  );
}
