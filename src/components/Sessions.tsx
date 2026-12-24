// The Claude Code sessions running on this Mac, and Stop with its question inside the row.
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import * as api from "../api";
import { ageText, shownName } from "../format";
import { showOverrides } from "../hub";
import type { AccountStatus, LiveSession } from "../types";
import type { HubData } from "../useHub";
import { PlaceLink } from "./Facts";
import { useRoving } from "./useRoving";
import { useSettled } from "./useSettled";
import { useRowSlides } from "./motion";
import { Empty, Failed, Loading } from "./Views";

const keyOf = (s: LiveSession) => `${s.pid}/${s.start}`;
const titleOf = (s: LiveSession) => showOverrides(s.title ?? "Untitled");
const endedText = (title: string) => `“${title}” already ended.`;
const STILL = "Still running. It got the stop signal.";

/** The same set when the key is not in it, so React skips the render. */
const without = (set: ReadonlySet<string>, key: string) => (set.has(key) ? new Set([...set].filter((k) => k !== key)) : set);

/** Lives in App, so a stop that runs or failed outlasts a visit elsewhere. */
export function useStops(d: HubData, shown: boolean, refresh: () => void, say: (text: string) => void) {
  const [asking, setAsking] = useState<string | null>(null);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  /** Sessions that outlived their stop signal by 30 s. */
  const [still, setStill] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** A question or a stop whose session left has no row to say so in. */
  const [ended, setEnded] = useState<string | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>[]>());
  const settle = (key: string) => {
    timers.current.get(key)?.forEach(clearTimeout);
    timers.current.delete(key);
    setStopping((x) => without(x, key));
    setStill((x) => without(x, key));
  };
  useEffect(() => () => timers.current.forEach((t) => t.forEach(clearTimeout)), []);
  const list = Array.isArray(d.sessions) ? d.sessions : null;
  /** Of the sessions asked to stop, for after they left. */
  const titles = useRef(new Map<string, string>());
  /** The title the question was asked for, for after its session left. */
  const asked = useRef("");
  useEffect(() => {
    if (!list) return;
    const here = new Set(list.map(keyOf));
    new Set([...timers.current.keys(), ...stopping, ...still]).forEach((k) => {
      if (here.has(k)) return;
      settle(k);
      if (titles.current.has(k)) say(`“${titles.current.get(k)}” ended.`);
      titles.current.delete(k);
    });
    if (!asking || here.has(asking)) return;
    setAsking(null);
    setEnded(endedText(asked.current));
    say(endedText(asked.current));
  }, [asking, list]);
  useEffect(() => {
    if (!shown) setEnded(null);
  }, [shown]);
  const ask = (key: string | null) => {
    setEnded(null);
    const s = list?.find((x) => keyOf(x) === key);
    if (s) asked.current = titleOf(s);
    setAsking(key);
  };
  const stop = async (s: LiveSession) => {
    const key = keyOf(s);
    if (stopping.has(key)) return;
    ask(null);
    settle(key);
    setErrors(({ [key]: _old, ...rest }) => rest);
    setStopping((x) => new Set(x).add(key));
    try {
      await api.hubStopSession(s.pid, s.start);
      titles.current.set(key, titleOf(s));
      say(`Stop signal sent to ${titleOf(s)}.`);
      // The signal is only a request: the session stays "Stopping…" until a read no longer lists it.
      const giveUp = () => {
        settle(key);
        setStill((x) => new Set(x).add(key));
        say(`“${titleOf(s)}” is still running. It got the stop signal.`);
      };
      timers.current.set(key, [setTimeout(refresh, 1500), setTimeout(refresh, 5000), setTimeout(refresh, 28_000), setTimeout(giveUp, 30_000)]);
    } catch (e) {
      settle(key);
      if (String(e) === "The session already ended.") {
        setEnded(endedText(titleOf(s)));
        say(endedText(titleOf(s)));
      } else setErrors((m) => ({ ...m, [key]: `Could not stop it: ${e}` }));
    }
    refresh();
  };
  return { asking, ask, stopping, still, errors, ended, stop };
}
type Stops = ReturnType<typeof useStops>;

/** The folder wraps after a slash. */
const Folder = ({ path }: { path: string }) => (
  <span className="mono session-folder" dir="auto">{path.split("/").map((p, i) => <Fragment key={i}>{i > 0 && <>/<wbr /></>}{p}</Fragment>)}</span>
);

function Row({ s, account, box, onAccount }: { s: LiveSession; account?: AccountStatus; box: Stops; onAccount: (id: string, from: string) => void }) {
  const key = keyOf(s);
  const asking = box.asking === key;
  const busy = box.stopping.has(key);
  const settled = useSettled(`${asking}/${busy}`);
  const questionId = useId();
  const title = titleOf(s);
  const from = `session/${key}`;
  // The question closed, not for another row's: focus returns to the button it came from.
  const stopButton = useRef<HTMLButtonElement>(null);
  const asked = useRef(asking);
  useLayoutEffect(() => {
    if (asked.current && !asking && !box.asking) stopButton.current?.focus();
    asked.current = asking;
  });
  return (
    <li className="session" data-row aria-label={title} data-slide={key}>
      <div className="session-top">
        <b className={s.title ? "" : "dim"} dir="auto">{title}</b>
        {!asking && (
          <button type="button" className="btn danger" ref={stopButton} data-stop aria-label={busy ? `Stopping ${title}` : `Stop ${title}`} aria-disabled={busy || undefined} data-busy={busy || undefined}
            onClick={(e: MouseEvent) => { if (!busy && settled(e)) box.ask(key); }}>{busy ? "Stopping…" : "Stop"}</button>
        )}
      </div>
      <p className="session-sub">
        {account ? (
          <PlaceLink data-row-id={from} onClick={() => onAccount(account.id, from)}>
            <span dir="auto">{shownName(account)}</span>
          </PlaceLink>
        ) : <span>unknown account</span>}
        {s.cwd && <Folder path={s.cwd} />}
        <span className="nowrap">started {ageText(s.start * 1000, Date.now())}</span>
      </p>
      {box.still.has(key) && <p className="dim small">{STILL}</p>}
      {asking && (
        <div className="session-ask fade-in" role="group" aria-labelledby={questionId}>
          <p id={questionId}>Stop “<span dir="auto">{title}</span>”? Claude gets a stop signal. Work it has not saved may be lost.</p>
          <div className="acts end">
            <button type="button" className="btn" data-cancel="confirm" autoFocus onClick={() => box.ask(null)}>Cancel</button>
            <button type="button" className="btn danger" onClick={(e) => { if (settled(e)) void box.stop(s); }}>Stop session</button>
          </div>
        </div>
      )}
      {box.errors[key] && <p className="error" role="alert">{box.errors[key]}</p>}
    </li>
  );
}

export default function Sessions({ d, box, accounts, onAccount, onRetry }: { d: HubData; box: Stops; accounts: AccountStatus[]; onAccount: (id: string, from: string) => void; onRetry: () => void }) {
  // The arrows move from session to session; each row's own buttons stay Tab stops.
  const roving = useRoving<HTMLUListElement>();
  const list = roving.ref;
  useRowSlides(list, Array.isArray(d.sessions) ? d.sessions.map(keyOf).join("\n") : "", Array.isArray(d.sessions));
  if (d.sessions === null) return <Loading label="Loading sessions" />;
  if (d.sessions === "unknown") return <Failed retry={onRetry}>Lydra could not read running processes, so it can't list sessions.</Failed>;
  return (
    <>
      {box.ended && <p className="empty">{box.ended}</p>}
      {d.sessions.length === 0 ? (
        <Empty title="No sessions">
          <p className="dim">No Claude Code sessions are running.</p>
        </Empty>
      ) : (
        <>
          <p className="empty">Claude Code sessions running on this Mac</p>
          <ul className="sessions" role="list" aria-label="Claude Code sessions" ref={list} onFocus={roving.onFocus} onKeyDown={roving.onKeyDown}>
            {d.sessions.map((s) => <Row key={keyOf(s)} s={s} account={accounts.find((a) => a.id === s.account)} box={box} onAccount={onAccount} />)}
          </ul>
        </>
      )}
    </>
  );
}
