// One notification: its head with Mark as read and Delete, what it says, where it went, and the pinned action.
import { useState } from "react";
import * as api from "../api";
import { ranText } from "../format";
import { claimText, exitText, hostKey, hostLabel, showOverrides, timeText } from "../hub";
import type { ChannelSummary, HubNote, Machine } from "../types";
import type { HubData } from "../useHub";
import { REACH_TEXT, lcFirst, outcomeText, skipReason } from "./ChannelParts";
import { CmdText } from "./CmdText";
import { Claims, Command, Fact, OutputBox, PlaceLink } from "./Facts";
import { CheckIcon, TrashIcon } from "./icons";
import { CLAIMS_NOTE, cap, hasClaims, whoName } from "./JobDecision";
import { awayNote, levelOf, noteTitle, type Note, type Notes } from "./Notifications";
import { Pane } from "./TwoPane";

/** A title past this can be cut in the head's two lines, so the details repeat it. */
const LONG_TITLE = 48;

export function NoteHead({ x, box, onDelete, as: Title = "h2" }: { x: Note; box: Notes; onDelete: (x: Note) => void; as?: "h1" | "h2" }) {
  const { Icon, cls, label } = levelOf(x);
  const away = awayNote(x.m);
  const busy = box.deleting.has(x.key);
  return (
    <>
      {Icon && <span className={`note-ico ${cls}`} role="img" aria-label={label}><Icon /></span>}
      <Title id="pane-title" className="need-head" dir="auto">{noteTitle(x.n)}</Title>
      <span className="sp-grow" />
      <button type="button" className="icon-btn" aria-label="Mark as read" title={x.unread ? "Mark as read" : "Read"} aria-disabled={!x.unread || undefined}
        onClick={() => void box.markRead(x)}><CheckIcon /></button>
      <button type="button" className="icon-btn delete-btn" aria-label={busy ? "Deleting…" : "Delete"} title={away ?? "Delete (⌘⌫)"} aria-disabled={busy || !!away || undefined}
        onClick={() => { if (!busy && !away) onDelete(x); }}><TrashIcon /></button>
    </>
  );
}

/** Where it went, one row per channel: the outcome and why the channel was picked or skipped. */
function DeliveredTo({ n, m, chans, mine, onChangeWhere }: { n: HubNote; m: Machine; chans: ChannelSummary[] | null; /** This Mac's, for the kinds of what it relayed. */ mine?: ChannelSummary[]; onChangeWhere: (rule: string, host: string | null) => void }) {
  // A notification from another machine: what this Mac's channels did, then that machine's own channels.
  const sets = [...(n.relayed ? [{ by: n.relayed, chans: null, where: hostLabel(null) }] : []), { by: n, chans, where: n.relayed ? hostLabel(m.name) : null }];
  const rows = sets.flatMap(({ by, chans, where }) =>
    Object.entries(by.delivered).filter(([k]) => k !== "fallback").map(([k, v]) => {
      const c = chans?.find((x) => x.name === k);
      const kind = (where === hostLabel(null) ? mine : chans)?.find((x) => x.name === k)?.kind;
      const why = v.startsWith("skipped:level") ? skipReason(v) : by.routed?.[k] === "on" ? "on for this source" : by.routed?.[k] === "default" ? (c ? lcFirst(REACH_TEXT[c.default]) : "default") : null;
      return { id: `${where}/${k}`, name: chans && !c ? `${k} (removed)` : k, v, kind, why, where };
    }).concat(by.delivered.fallback ? [by.delivered.fallback].map((fb) => ({ id: `${where}/fallback`, name: fb.slice(0, fb.indexOf(":")), v: fb.slice(fb.indexOf(":") + 1), kind: chans?.find((x) => x.name === fb.slice(0, fb.indexOf(":")))?.kind, why: "used because every other channel failed", where })) : []));
  const rule = n.relayed?.rule ?? n.rule ?? n.source;
  return (
    <section aria-label="Delivered to">
      <h3>Delivered to</h3>
      {rows.length === 0 ? <p className="dim">History only. No channel got it.</p> : (
        <div className="box facts">
          {rows.map((r) => (
            <Fact key={r.id} name={r.name}>
              <span className={r.v.startsWith("error:") ? "hot-text" : ""}>{outcomeText(r.v, r.kind)}</span>
              {r.why && ` · ${r.why}`}
              {r.where && ` · from ${r.where === "This Mac" ? "this Mac" : r.where}`}
            </Fact>
          ))}
        </div>
      )}
      {(n.relayed || (m.owner && m.state === "online")) && (
        <PlaceLink onClick={() => onChangeWhere(rule, n.relayed ? null : m.name)}>Change where {rule} sends</PlaceLink>
      )}
    </section>
  );
}

interface Props {
  x: Note;
  d: HubData;
  onJob: (host: string | null, name: string) => void;
  /** Null when no waiting item matches the approval notice. */
  onReview: (() => void) | null;
  onChangeWhere: (rule: string, host: string | null) => void;
  /** This note's failed delete and mark as read. `quiet`: read out already. */
  fails: { text: string; quiet: boolean }[];
}

export default function NoteDetails({ x, d, onJob, onReview, onChangeWhere, fails }: Props) {
  const { n, m, key } = x;
  const [finderError, setFinderError] = useState<string | null>(null);
  const k = hostKey(m.name);
  const job = n.run ? n.run.job || (n.source.startsWith("job.") ? n.source.slice(4) : "") : "";
  const jobs = d.jobs[k];
  const found = !!job && !!jobs?.some((j) => j.job.name === job);
  const approval = n.source === "lydrad" && /waiting for approval$/.test(n.title);
  // A path on another machine means nothing here.
  const path = m.name === null && n.open_path;
  const primary = (label: string, run: () => void) => <button type="button" className="btn primary" onClick={run}>{label}</button>;
  const pinText = (text: string) => <p className="dim pin-text" role="status">{text}</p>;
  const readable = m.state === "online" || m.state === "mismatch";
  const action = found ? primary("Show job", () => onJob(m.name, job))
    : job && jobs ? pinText("This job no longer exists.")
    : approval ? (onReview ? primary("Review", onReview) : !readable ? pinText(awayNote(m)!) : jobs ? pinText("This request is no longer waiting.") : null)
    : path ? primary("Show in Finder", () => { setFinderError(null); void api.hubOpenPath(path).catch((e) => setFinderError(`Could not show in Finder: ${e}`)); })
    : null;
  const away = awayNote(m);
  const title = noteTitle(n);
  return (
    <Pane arm={key} action={action} note={(fails.length > 0 || finderError) && (
      <>
        {fails.map((f) => <p key={f.text} className="hot-text" role={f.quiet ? undefined : "alert"}>{f.text}</p>)}
        {finderError && <p className="hot-text" role="alert">{finderError}</p>}
      </>
    )}>
      <div className="details">
        {title.length > LONG_TITLE && <p className="note-full" dir="auto">{title}</p>}
        {n.run ? (
          <p className="hot-text">Failed {timeText(n.ts)}, {exitText(n.run.exit, true)}, ran {ranText(n.run.ranSecs)}</p>
        ) : (
          <p className="dim">{timeText(n.ts)} · <span className="mono" dir="auto">{n.source}</span></p>
        )}
        {away && <p className="dim">{away}</p>}
        {n.message && <p className="note-text" dir="auto">{showOverrides(n.message)}</p>}
        {n.details && <div className="note-text note-details" dir="auto">{showOverrides(n.details)}</div>}
        {n.run && (
          <>
            <section aria-label="Output">
              <h3>Output</h3>
              {n.run.output.length === 0 ? <p className="dim">The run printed nothing.</p> : <OutputBox lines={n.run.output} />}
            </section>
            <Command text={claimText(n.run.command)} />
          </>
        )}
        {n.open_path && (
          <section aria-label="Path">
            <h3>Path</h3>
            <div className="box"><p className="mono cmd"><CmdText text={claimText(n.open_path)} /></p></div>
          </section>
        )}
        <DeliveredTo n={n} m={m} chans={d.channels[k] ?? null} mine={d.channels["."]} onChangeWhere={onChangeWhere} />
        <section aria-label="Details">
          <h3>Details</h3>
          <div className="box facts">
            <Fact name="Source" mono><CmdText text={claimText(n.source)} /></Fact>
            <Fact name="Sent">{timeText(n.ts)}</Fact>
            <Fact name="Machine">{hostLabel(m.name)}</Fact>
            {n.addedBy && <Fact name="Added by">{cap(whoName(n.addedBy, "agent"))}</Fact>}
            <Claims o={n.addedBy} />
          </div>
        </section>
        {hasClaims(n.addedBy) && <p className="dim small">{CLAIMS_NOTE}</p>}
      </div>
    </Pane>
  );
}
