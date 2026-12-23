// The simple Needs You place: the items, each opening its own place. Its full screen comes later.
import { hostLabel, machineLine, timeText } from "../hub";
import type { StatusPayload } from "../types";
import type { NeedsItem } from "../needsYou";
import type { HubData } from "../useHub";
import { ChevronRightIcon, NeedsYouIcon } from "./icons";
import { placeLabel } from "./Frame";
import { useRoving } from "./useRoving";
import { Empty, Failed, Loading } from "./Views";

export default function NeedsYou({ items, d, status, statusError, onOpen, onRetry }: { items: NeedsItem[]; d: HubData; status: StatusPayload | null; statusError: string | null; onOpen: (i: NeedsItem) => void; onRetry: () => void }) {
  const roving = useRoving<HTMLUListElement>();
  const machines = d.view?.machines ?? [];
  const offline = machines
    .filter((m) => m.state === "offline")
    .map((m) => {
      const at = d.seen[m.name ?? "."];
      return `${hostLabel(m.name)} is offline, ${at ? `last read ${timeText(new Date(at).toISOString())}` : "not read since Lydra started"}.`;
    });
  // What answered but cannot be checked. A stopped hub on this Mac is usually an item of its own.
  const unchecked = machines
    .filter((m) => m.state === "error" || (m.state === "down" && !items.some((i) => i.type === "hub")))
    .map((m) => `${hostLabel(m.name)} could not be checked: ${machineLine(m).text}`);
  const unread = [...offline, ...unchecked];
  // A live machine whose first jobs or channels read has not come back.
  const pending = machines.filter((m) => {
    const k = m.name ?? ".";
    if (m.state !== "online" && m.state !== "mismatch") return false;
    return (!d.jobs[k] && !d.jobErrors[k]) || (m.state === "online" && !!m.owner && !d.channels[k] && !d.channelErrors[k]);
  });
  const errors = [
    ...(statusError ? [statusError] : []),
    ...(d.error ? [`Could not read the background hub: ${d.error}`] : []),
    ...machines
      .filter((m) => m.state === "online" || m.state === "mismatch")
      .flatMap((m) => {
        const k = m.name ?? ".";
        return [
          ...(d.jobErrors[k] ? [`Could not read jobs on ${hostLabel(m.name)}: ${d.jobErrors[k]}`] : []),
          ...(d.channelErrors[k] ? [`Could not read channels on ${hostLabel(m.name)}: ${d.channelErrors[k]}`] : []),
        ];
      }),
  ];
  const reading = (!status && !statusError) || (!d.view && !d.error) || pending.length > 0;
  return (
    <>
      {errors.map((e) => <Failed key={e} retry={onRetry}>{e}</Failed>)}
      {items.length > 0 && (
        <ul className="a-list" aria-label="Needs You" {...roving}>
          {items.map((i) => (
            <li key={i.id} className="a-item">
              <button type="button" className="lrow" data-row data-row-id={`needs/${i.id}`} onClick={() => onOpen(i)}>
                <span className="lrow-ico att"><NeedsYouIcon /></span>
                <span className="lrow-main">
                  <b>{i.text}</b>
                  <span className="lrow-sub">{placeLabel(i.place)}</span>
                </span>
                <ChevronRightIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      {reading ? <Loading label={`Checking ${pending.map((m) => hostLabel(m.name)).join(", ") || "this Mac"}`} rows={2} rowHeight={53} /> : items.length === 0 && errors.length === 0 ? (
        <Empty title="Nothing needs you">
          <p className="dim">{unread.length ? unread.join(" ") : "Failed jobs, approvals and sign-ins show up here."}</p>
        </Empty>
      ) : (
        unread.map((o) => <p key={o} className="empty">{o}</p>)
      )}
    </>
  );
}
