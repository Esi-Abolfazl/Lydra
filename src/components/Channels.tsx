// The two lists of the Channels place (ADR 0004), Channels and Sources, grouped by the machine that owns them.
import { useRef, type ReactNode } from "react";
import { claimText, hostKey, hostLabel, namedLine, newerApi, timeText, versionText } from "../hub";
import { latest } from "../needsYou";
import type { ChannelState, HubSource, Machine } from "../types";
import { channelsOf, sourcesOf, type HubData } from "../useHub";
import { KIND_LABEL, LEVEL_TEXT, REACH_TEXT, errorText } from "./ChannelParts";
import { FilterChip, hostsOf, isHot, type HostFilter, type Notice } from "./HubViews";
import { ChevronRightIcon, CircleXIcon } from "./icons";
import { useRowSlides } from "./motion";
import { useRoving } from "./useRoving";
import { Callout, Loading } from "./Views";

export type ChanTab = "channels" | "sources";

export const channelRowId = (host: string | null, name: string) => `channel/${hostKey(host)}/${name}`;
export const sourceRowId = (host: string | null, source: string) => `source/${hostKey(host)}/${source}`;
export const parseRow = (id: string) => {
  const [, k, ...rest] = id.split("/");
  return { k, host: k === "." ? null : k, name: rest.join("/") };
};

/** A dotted id that wraps after a dot, and anywhere when one part is wider than the line. */
export const Dotted = ({ id }: { id: string }) => (
  <>{claimText(id).split(".").map((p, i, a) => <span key={i}>{p}{i < a.length - 1 && <>.<wbr /></>}</span>)}</>
);

export const NO_OWNER = "No machine with an owner token is online. Channels are set on each machine through its owner token.";

/** This machine's channels can be read and changed now. */
export const usable = (m: Machine) => m.state === "online" && !!m.owner;

interface Group {
  m: Machine;
  k: string;
  /** What was read is shown, dimmed. */
  away: boolean;
  /** Rows of this machine may show. */
  rows: boolean;
}

function groupsOf(d: HubData, filter: HostFilter): Group[] {
  return hostsOf(d, filter).map((m) => ({ m, k: hostKey(m.name), away: !usable(m), rows: m.state !== "online" || !!m.owner }));
}

const has = (text: string, q: string) => text.toLowerCase().includes(q.trim().toLowerCase());

/** Why this machine's rows are missing or old. A machine with what was read before says "offline" in its heading. */
function troubleText(m: Machine): string | null {
  const host = hostLabel(m.name);
  return m.state === "offline" ? `${host} is offline.`
    : m.state === "mismatch" ? `${versionText(m)} Its channels are read only.`
    : m.state === "online" || (m.name === null && m.state === "down") ? null
    : namedLine(m);
}

/** `troubleText` in a few words, for the heading of a machine without rows. */
const briefTrouble = (m: Machine) =>
  m.state === "pin" ? "certificate changed" : m.state === "refused" ? "token rejected" : m.state === "mismatch" ? (newerApi(m) ? "newer version" : "older version")
    : m.state === "down" ? "lydrad isn't running" : m.state === "offline" ? "offline" : "can't be read";

/** The trouble and the failed reads of a list with rows, for its footer: in the list they would move rows. */
export function channelNotices(d: HubData, filter: HostFilter, tab: ChanTab, onRetry: (host: string | null) => void): Notice[] {
  const [read, errors] = tab === "channels" ? [d.channels, d.channelErrors] : [d.sources, d.sourceErrors];
  return groupsOf(d, filter).flatMap(({ m, k }): Notice[] => {
    // A first check is not trouble yet.
    const text = m.state === "checking" || (m.state === "offline" && read[k]) ? null : troubleText(m);
    const error = m.state === "online" && m.owner ? errors[k] : undefined;
    return [
      ...(text ? [{ key: k, text, hot: isHot(m), host: m.state === "offline" ? undefined : m.name }] : []),
      ...(error ? [{ key: `read ${k}`, text: `${hostLabel(m.name)}: could not read ${tab}: ${error}`, hot: true, retry: () => onRetry(m.name) }] : []),
    ];
  });
}

/** `keep`: the open row stays while it is selected, whatever the filter says. */
export function channelRows(d: HubData, filter: HostFilter, q: string, keep?: string | null) {
  return groupsOf(d, filter).flatMap((g) => (g.rows ? channelsOf(d, g.k) ?? [] : [])
    .map((c) => ({ ...g, id: channelRowId(g.m.name, c.name), c, hit: has(c.name, q) }))
    .filter((r) => r.hit || r.id === keep));
}

/** A source that differs from the defaults, or a job's settings with no job. */
export const changedSource = (s: HubSource) => Object.keys(s.exceptions).length > 0 || s.orphan;

export function sourceRows(d: HubData, filter: HostFilter, q: string, keep?: string | null) {
  return groupsOf(d, filter).flatMap((g) => {
    const list = (g.rows ? sourcesOf(d, g.k) ?? [] : []).filter((s) => has(s.source, q) || sourceRowId(g.m.name, s.source) === keep);
    return [...list.filter(changedSource), ...list.filter((s) => !changedSource(s))].map((s) => ({ ...g, id: sourceRowId(g.m.name, s.source), s, hit: has(s.source, q) }));
  });
}

/** The control that was pressed leaves: the filter field takes the focus. */
const toFilter = () => document.querySelector<HTMLElement>(".list-filter")?.focus();

interface TopProps {
  d: HubData;
  filter: HostFilter;
  tab: ChanTab;
  onTab: (t: ChanTab) => void;
  q: string;
  onQ: (q: string) => void;
  onHost: (h: HostFilter) => void;
}

/** The two views with their counts, the filter field and the machine chip. They stay above the scrolled list. */
export function ChanTop({ d, filter, tab, onTab, q, onQ, onHost }: TopProps) {
  const groups = groupsOf(d, filter).filter((g) => g.rows);
  const count = (of: Record<string, unknown[]>) => {
    const read = groups.filter((g) => of[g.k]);
    return read.length ? read.reduce((n, g) => n + of[g.k].length, 0) : null;
  };
  const seg = (t: ChanTab, label: string, n: number | null) => (
    <button type="button" data-row aria-pressed={tab === t} onClick={() => { if (tab !== t) onTab(t); }}>{label}{n !== null && <span className="dim"> {n}</span>}</button>
  );
  const segments = useRoving<HTMLDivElement>(true);
  return (
    <div className="list-top">
      <div className="segments" role="group" aria-label="View" ref={segments.ref} onFocus={segments.onFocus} onKeyDown={segments.onKeyDown}>
        {seg("channels", "Channels", count(d.channels))}
        {seg("sources", "Sources", count(d.sources))}
      </div>
      <input type="search" className="note-filter list-filter" aria-label={`Filter ${tab}`} placeholder={`Filter ${tab}`} value={q} onChange={(e) => onQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !q) return;
          e.preventDefault();
          onQ("");
        }} />
      {filter !== undefined && <div className="chips"><FilterChip text={hostLabel(filter)} onRemove={() => { onHost(undefined); toFilter(); }} /></div>}
    </div>
  );
}

interface ListProps {
  d: HubData;
  filter: HostFilter;
  q: string;
  selected: string | null;
  onSelect: (id: string) => void;
  onShow: (id: string, focus: boolean) => void;
  onRetry: (host: string | null) => void;
  onOpenMachine: (host: string | null) => void;
  onQ: (q: string) => void;
}

/** One block per machine: its heading (not for this Mac), why something is missing, and its rows. */
function MachineGroups({ p, hit, read, errors, what, children }: {
  /** The machines with a row on screen. */
  hit: Set<string>;
  p: ListProps;
  read: Record<string, unknown[]>;
  errors: Record<string, string>;
  what: ChanTab;
  children: (g: Group) => ReactNode;
}) {
  const { d, filter, onRetry, onOpenMachine } = p;
  if (!d.view) return d.error ? <p className="error" role="alert">Could not read the background hub: {d.error}</p> : <Loading label={`Loading ${what}`} />;
  return (
    <>
      {groupsOf(d, filter).map((g) => {
        const { m, k } = g;
        const host = hostLabel(m.name);
        const seen = d.seen[k];
        const kept = !!read[k];
        const offline = m.state === "offline";
        // With rows on screen the footer says what is wrong (channelNotices). A first check stays here.
        const quiet = hit.size > 0 && m.state !== "checking";
        // This Mac's stopped hub has its own box above the list.
        const trouble = quiet || (offline && kept) ? null : troubleText(m);
        const line = m.state === "online" && !m.owner ? (
          <>
            <p className="empty">Lydra has no owner token for {host}, so its channels can't be shown.</p>
            <button type="button" className="btn" data-row-id={`open/${k}`} onClick={() => onOpenMachine(m.name)}>Open machine</button>
          </>
        ) : trouble && <p className="empty">{trouble}</p>;
        const error = !quiet && m.state === "online" && m.owner ? errors[k] : undefined;
        // A filter drops the machines it leaves nothing of.
        if (p.q.trim() && !hit.has(k)) return null;
        // The footer's notice does not stand by the heading, so a bare one says why itself.
        const bare = quiet && !hit.has(k);
        const ok = m.state === "online" && !!m.owner;
        const why = offline && kept ? `offline${seen ? `, last read ${timeText(new Date(seen).toISOString())}` : ""}`
          : bare && m.state !== "online" ? briefTrouble(m) : bare && ok && !kept && errors[k] ? "not read" : null;
        return (
          <section key={k} className="chan-group" aria-label={host}>
            {m.name !== null && <h2 className="group-h" data-slide={k}>{m.name}{why && ` · ${why}`}</h2>}
            {line}
            {error && <Callout hot acts={<button type="button" className="btn" onClick={() => onRetry(m.name)}>Try again</button>}>Could not read {what}: {error}</Callout>}
            {m.state === "online" && m.owner && !kept && !errors[k] && <Loading label={`Loading ${what}`} />}
            {bare && ok && read[k]?.length === 0 && <p className="empty">No {what}.</p>}
            {g.rows && children(g)}
          </section>
        );
      })}
    </>
  );
}

function NoMatch({ what, q, onQ }: { what: string; q: string; onQ: (q: string) => void }) {
  return (
    <>
      <p className="empty">No {what.replace(/s$/, "")} matches “{q.trim()}”.</p>
      <button type="button" className="btn" onClick={() => { onQ(""); toFilter(); }}>Clear filter</button>
    </>
  );
}

function Row({ id, p, away, children }: { id: string; p: ListProps; away: boolean; children: ReactNode }) {
  const on = p.selected === id;
  return (
    <li className="chan-li" data-slide={id}>
      <button type="button" className={`lrow chan${away ? " away" : ""}`} data-row data-row-id={id} tabIndex={-1} aria-current={on || undefined}
        onFocus={() => p.onSelect(id)} onClick={(e) => p.onShow(id, e.detail === 0)}>
        <span className="lrow-main">{children}</span>
        <span className="need-go" aria-hidden="true"><ChevronRightIcon /></span>
      </button>
    </li>
  );
}

function ChannelTexts({ c }: { c: ChannelState }) {
  const r = latest(c);
  const also = [c.default === "none" && REACH_TEXT.none, c.level !== "all" && LEVEL_TEXT[c.level]].filter(Boolean).join(" · ");
  return (
    <>
      <span className="job-top"><b>{claimText(c.name)}</b><span className="job-next">{KIND_LABEL[c.kind]}</span></span>
      {r && !r.ok
        ? <span className="lrow-sub hot-text chan-bad"><CircleXIcon /><span>{errorText(r.error, c.kind)}, {timeText(r.at)}</span></span>
        : <span className="lrow-sub">{r ? `Delivered ${timeText(r.at)}` : "No delivery yet"}</span>}
      {also && <span className="lrow-sub">{also}</span>}
    </>
  );
}

export function ChannelList(p: ListProps & { onAdd: () => void }) {
  const roving = useRoving<HTMLDivElement>();
  const rows = channelRows(p.d, p.filter, p.q, p.selected);
  const groups = groupsOf(p.d, p.filter).filter((g) => g.rows);
  const read = !!p.d.view && groups.every((g) => p.d.channels[g.k] || (g.away && g.m.state !== "checking"));
  useRowSlides(roving.ref, rows.map((r) => r.id).join("\n"), read, `${p.filter}/${p.q}`);
  const total = groups.reduce((n, g) => n + (p.d.channels[g.k]?.length ?? 0), 0);
  return (
    <div ref={roving.ref} className="chan-list" onFocus={roving.onFocus} onKeyDown={roving.onKeyDown}>
      <MachineGroups p={p} hit={new Set(rows.map((r) => r.k))} read={p.d.channels} errors={p.d.channelErrors} what="channels">
        {(g) => (
          <ul className="note-list" role="list" aria-label={`Channels on ${g.m.name ?? "this Mac"}`}>
            {rows.filter((r) => r.k === g.k).map((r) => <Row key={r.id} id={r.id} p={p} away={r.away}><ChannelTexts c={r.c} /></Row>)}
          </ul>
        )}
      </MachineGroups>
      {read && groups.length > 0 && total === 0 && (
        <>
          <p className="empty">No channels. Notifications are kept in history only.</p>
          <button type="button" className="btn" onClick={p.onAdd}>Add channel</button>
        </>
      )}
      {total > 0 && !rows.some((r) => r.hit) && <NoMatch what="channel" q={p.q} onQ={p.onQ} />}
    </div>
  );
}

const andList = (n: string[]) => n.map(claimText).join(" and ");

/** How a source differs from the defaults, in a few words. */
function sourceLine(s: HubSource): string {
  if (s.channels.length > 0 && s.channels.every((c) => !c.sends)) return "History only";
  const names = Object.keys(s.exceptions);
  const off = names.filter((n) => s.exceptions[n] === "off");
  const on = names.filter((n) => s.exceptions[n] === "on");
  if (names.length > 2) return `${!on.length ? "Off" : !off.length ? "On" : "Changed"} for ${names.length} channels`;
  return [off.length && `Off for ${andList(off)}`, on.length && `On for ${andList(on)}`].filter(Boolean).join(" · ");
}

function SourceTexts({ s, m }: { s: HubSource; m: Machine }) {
  const from = s.source.split("@")[1];
  const noJob = s.source.startsWith("job.") && !from && !s.job;
  const line = sourceLine(s);
  return (
    <>
      <span className="job-top"><b className="mono"><Dotted id={s.source} /></b>{noJob && <span className="job-next tag off">No job</span>}</span>
      {line && <span className="lrow-sub">{line}</span>}
      {from && <span className="lrow-sub">From {from}, sent by {m.name ?? "this Mac"}</span>}
    </>
  );
}

export function SourceList(p: ListProps) {
  const roving = useRoving<HTMLDivElement>();
  const rows = sourceRows(p.d, p.filter, p.q, p.selected);
  // The selected row stays in the part it was in when picked: a switch that changes it does not move it away.
  const pinned = useRef<{ id: string; changed: boolean } | null>(null);
  const sel = rows.find((r) => r.id === p.selected);
  if (pinned.current?.id !== p.selected) pinned.current = sel ? { id: sel.id, changed: changedSource(sel.s) } : null;
  const inChanged = (r: (typeof rows)[number]) => (pinned.current?.id === r.id ? pinned.current.changed : changedSource(r.s));
  const groups = groupsOf(p.d, p.filter).filter((g) => g.rows);
  const total = groups.reduce((n, g) => n + (p.d.sources[g.k]?.length ?? 0), 0);
  // A source that changes parts moves too, so the part is in the key.
  useRowSlides(roving.ref, rows.map((r) => `${r.id} ${inChanged(r)}`).join("\n"), !!p.d.view && groups.every((g) => p.d.sources[g.k] || (g.away && g.m.state !== "checking")), `${p.filter}/${p.q}`);
  const list = (part: typeof rows, name: string) => (
    <ul className="note-list" role="list" aria-label={name}>
      {part.map((r) => <Row key={r.id} id={r.id} p={p} away={r.away}><SourceTexts s={r.s} m={r.m} /></Row>)}
    </ul>
  );
  return (
    <div ref={roving.ref} className="chan-list" onFocus={roving.onFocus} onKeyDown={roving.onKeyDown}>
      <MachineGroups p={p} hit={new Set(rows.map((r) => r.k))} read={p.d.sources} errors={p.d.sourceErrors} what="sources">
        {(g) => {
          const mine = rows.filter((r) => r.k === g.k);
          const rest = mine.filter((r) => !inChanged(r));
          return (
            <>
              {list(mine.filter(inChanged), `Sources on ${g.m.name ?? "this Mac"}`)}
              {rest.length > 0 && <h3 className="group-h" data-slide={`rest ${g.k}`}>Following the defaults ({rest.length})</h3>}
              {list(rest, `Sources following the defaults on ${g.m.name ?? "this Mac"}`)}
            </>
          );
        }}
      </MachineGroups>
      {total > 0 && !rows.some((r) => r.hit) && <NoMatch what="source" q={p.q} onQ={p.onQ} />}
    </div>
  );
}
