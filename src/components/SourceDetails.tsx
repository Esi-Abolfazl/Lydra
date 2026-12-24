// One source: where it goes, one switch per channel that saves at once.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { claimText, hostKey } from "../hub";
import type { HubSource } from "../types";
import { opKey, sourceOf, type HubData } from "../useHub";
import { blockText } from "./ChannelDetails";
import { LEVEL_TEXT } from "./ChannelParts";
import { Dotted } from "./Channels";
import { PlaceLink } from "./Facts";
import { Pane } from "./TwoPane";
import { holdsFocus, Loading, useMounted, useShown } from "./Views";

export interface SourceProps {
  d: HubData;
  host: string | null;
  source: string;
  onJob: (host: string | null, name: string) => void;
  onNotes: (host: string | null, source: string) => void;
  onAdd: (host: string | null) => void;
  onEngaged: () => void;
  /** Its settings were removed and nothing lists it any more. */
  onGone: () => void;
  say: (text: string) => void;
}

type Channel = HubSource["channels"][number];

export default function SourceDetails({ d, host, source, onJob, onNotes, onAdd, onEngaged, onGone, say }: SourceProps) {
  const k = hostKey(host);
  const m = d.view?.machines.find((x) => x.name === host);
  const s = sourceOf(d, k, source);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mounted = useMounted();
  const onScreen = useShown();
  const root = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  const offline = !m || !!blockText(m);
  // A source the list does not hold is read by name.
  useEffect(() => {
    if (offline) return;
    void d.io.readSources(host, source);
    return () => d.io.dropKey(host, source);
  }, [host, source, offline]);
  const removed = useRef(false);
  useEffect(() => {
    if (removed.current && !s && d.sources[k]) onGone();
  });
  useLayoutEffect(() => {
    if (asking) asked.current = true;
    else if (asked.current && holdsFocus(root.current)) {
      asked.current = false;
      (root.current?.querySelector<HTMLElement>("[data-opener]") ?? root.current?.querySelector<HTMLElement>(".pane-scroll"))?.focus();
    }
  });
  if (!m) return null;
  if (!s) return (
    <Pane arm="">
      {d.sourceErrors[k]
        ? <><p className="error" role="alert">Could not read sources: {d.sourceErrors[k]}</p><button type="button" className="btn" onClick={() => void d.io.readSources(host, source)}>Try again</button></>
        : <Loading label="Loading sources" />}
    </Pane>
  );

  const [local, from] = source.split("@");
  const job = local.startsWith("job.") ? local.slice(4) : null;
  // A relayed job lives on the machine that sent the notification.
  const jobHost = from ?? host;
  const hasJob = !!job && !!d.jobs[hostKey(jobHost)]?.some((j) => j.job.name === job);
  // A removal that fails part way can leave a source that is no longer an orphan to the hub: its buttons stay.
  const orphan = s.orphan || asking || busy;

  const flip = (c: Channel) => {
    void d.io.setSource(host, source, c.name, c.sends ? "off" : "on", onScreen).catch(() => {});
  };
  const clear = async () => {
    setBusy(true);
    setErr(null);
    try {
      // Stored exceptions can be inactive (a default changed), so every channel is reset, not only the active ones.
      for (const c of s.channels) await d.io.setSource(host, source, c.name, "default", onScreen);
      say(`Settings for ${claimText(source)} removed.`);
      // Asked for by name no longer: a source that had only these settings leaves the list.
      d.io.dropKey(host, source);
      if (mounted.current) {
        removed.current = true;
        setAsking(false);
      }
      await d.io.readSources(host);
    } catch (e) {
      if (mounted.current) setErr(String(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const action = !orphan ? undefined : asking ? (
    <>
      <button key="cancel" type="button" className="btn aside" data-cancel="confirm" autoFocus disabled={busy} onClick={(e) => { if (e.detail <= 1) setAsking(false); }}>Cancel</button>
      <button key="remove" type="button" className="btn danger" disabled={offline} aria-disabled={busy || undefined} data-busy={busy || undefined} onClick={() => { if (!busy) void clear(); }}>{busy ? "Removing…" : "Remove settings"}</button>
    </>
  ) : (
    <button key="ask" type="button" className="btn danger" data-opener="clear" disabled={offline} onClick={(e) => { if (e.detail <= 1) { onEngaged(); setAsking(true); } }}>Remove settings…</button>
  );

  return (
    <div ref={root} className="pane-form">
      <Pane arm={`${k}/${source}/${asking}/${orphan}/${offline}`} action={action} note={(asking || err) && (
        <>
          {asking && <p>Remove the channel settings for <Dotted id={source} />? The job is gone, so nothing uses them.</p>}
          {err && <p className="hot-text" role="alert">{err}</p>}
        </>
      )}>
        <div className="details">
          {/* The toolbar cuts a long id at two lines. */}
          {source.length > 48 && <p className="note-full mono"><Dotted id={source} /></p>}
          {from && <p className="dim">From {from}, sent by {host ?? "this Mac"}</p>}
          {offline && <p className="warn-text">{blockText(m)}</p>}
          {orphan ? <p>No job with this name</p> : (
            <>
              <section aria-label="Links">
                {hasJob && <PlaceLink onClick={() => onJob(jobHost, job!)}>Show job</PlaceLink>}
                <PlaceLink onClick={() => onNotes(jobHost, local)}>Show notifications</PlaceLink>
              </section>
              {job && !from && !s.job && <p className="dim">No job with this name</p>}
              {s.channels.length === 0 ? (
                <section>
                  <p className="empty">No channels yet.</p>
                  <button type="button" className="btn" disabled={offline} onClick={() => onAdd(host)}>Add channel</button>
                </section>
              ) : (
                <section aria-label="Sends to">
                  <h3>Sends to</h3>
                  <div className="box facts">
                    {s.channels.map((c) => {
                      const op = d.ops[opKey("src", host, source, c.name)];
                      const ex = s.exceptions[c.name];
                      return (
                        <div key={c.name} className="switch-fact">
                          <label className="fact">
                            <span className="lrow-main">
                              <b>{claimText(c.name)}</b>
                              <span className="lrow-sub">{ex ? `${ex === "on" ? "On" : "Off"} for this source` : "Follows the channel's default"}{c.level !== "all" && ` · ${LEVEL_TEXT[c.level]}`}</span>
                            </span>
                            <input type="checkbox" role="switch" aria-label={`Send ${claimText(source)} to ${claimText(c.name)}`} checked={c.sends} disabled={offline} aria-disabled={op?.busy || undefined}
                              // The second click of a double click would take the first one back. React calls this even after preventDefault.
                              onChange={(e) => { if (!op?.busy && (e.nativeEvent as MouseEvent).detail <= 1) flip(c); }} />
                          </label>
                          {op?.error && <p className="result bad" role="alert">Could not change {claimText(c.name)}: {op.error}</p>}
                        </div>
                      );
                    })}
                  </div>
                  {/* Under the switches: it comes and goes with a press, and must move none of them. */}
                  {s.channels.every((c) => !c.sends) && <p className="warn-text">Sends to no channel. Kept in history only.</p>}
                </section>
              )}
            </>
          )}
        </div>
      </Pane>
    </div>
  );
}
