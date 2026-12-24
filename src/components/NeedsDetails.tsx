// The details of one Needs You item: what there is to know, and the pinned action.
import { type ReactNode } from "react";
import * as api from "../api";
import { cmdText, hostKey, hostLabel, lastRunText, machineLine, timeText } from "../hub";
import { shownName } from "../format";
import { latest, type NeedsItem } from "../needsYou";
import type { AccountStatus, HubJob, LogTimeFormat, Machine, StatusPayload } from "../types";
import type { HubData } from "../useHub";
import { OpenButton, SIGN_IN_NOTE } from "./Accounts";
import { failOf } from "./ChannelParts";
import { ownerBlock } from "./HubViews";
import { Command, Fact, PlaceLink } from "./Facts";
import { ApprovalBody, ChangeBody, Changed, RunOutput, Since, Stale, diffOf, reviewed, useReviewed } from "./JobDecision";
import type { RowAct } from "./NeedsYou";
import { placeLabel } from "./Frame";
import { Pane } from "./TwoPane";

/** The details' heading. A sentence that can run long stays in the body. */
export const headOf = (i: NeedsItem): string => (i.type === "file" ? "Accounts file" : i.type === "sync" ? "Sync failed" : i.head);

export interface DetailProps {
  item: NeedsItem;
  d: HubData;
  status: StatusPayload | null;
  fmt: LogTimeFormat;
  /** Start, Open Login Items, Run again or Sync now: the row's button too. */
  act: RowAct | null;
  /** The owner's action on this item: what runs, or why it failed. App holds it. */
  dec?: Decision;
  opening: ReadonlySet<string>;
  openErrors: Record<string, string>;
  otherRunning: (id: string) => boolean;
  onOpen: (id: string) => void;
  /** Goes to the item in its place. */
  onShow: () => void;
  onMachines: () => void;
  onDecide: (kind: DecisionKind, run: () => Promise<unknown>) => void;
  /** This item took the place of one just decided (`Pane`). */
  arming?: boolean;
}

export type DecisionKind = "approve" | "approveChange" | "dismiss" | "run" | "stop" | "enable" | "disable" | "remove" | "start" | "sync";
export interface Decision {
  kind: DecisionKind;
  state: "busy" | "done" | "failed";
  error?: string;
  /** The reason alone, for a row that already names what failed. */
  why?: string;
}
/** A decision with what it is about. `from`: the run before the press. */
export interface Owned extends Decision {
  host: string | null;
  name: string;
  from?: string | null;
}

/** `busy` keeps the focus on a button that cannot act for now. */
const primary = (label: string, onClick: () => void, off = false, busy = false) => (
  <button type="button" className="btn primary" disabled={off} aria-disabled={busy || undefined} data-busy={(busy && (label.endsWith("…") || label === "Running")) || undefined} onClick={() => { if (!busy) onClick(); }}>{label}</button>
);

/** The item's late messages, above the pinned bar. Null when there is none. */
function noteOf(error: string | undefined, r?: ReturnType<typeof useReviewed>) {
  const since = r?.since ?? [];
  if (!error && !r?.stale && !since.length) return null;
  return (
    <>
      {r?.stale && <Stale onShow={showNew(r.renew)} />}
      {since.length > 0 && <Changed key={reviewed(r!.shown)} lines={since} />}
      {error && <p className="hot-text" role="alert">{error}</p>}
    </>
  );
}

/** Takes the new version; the button leaves, so the focus goes to the details. */
const showNew = (renew: () => void) => (button: HTMLElement) => {
  button.closest(".pane-details")?.querySelector<HTMLElement>(".pane-scroll")?.focus();
  renew();
};

const ShowIn = ({ item, onShow }: { item: NeedsItem; onShow: () => void }) => <PlaceLink onClick={onShow}>Show in {placeLabel(item.place)}</PlaceLink>;

type JobProps = DetailProps & { m: Machine; j: HubJob };

/** Why this Mac cannot decide there, and whether adding the machine again helps. */
const blockOf = (m: Machine) => {
  const text = ownerBlock(m);
  return text ? { text, machines: m.state === "online" && !m.owner } : null;
};

/** A decision that runs, or ended and waits for its read: the buttons stay busy. */
const running = (dec?: Decision) => (dec && dec.state !== "failed" ? dec.kind : null);

function Approval({ item, m, j, dec, arming, onShow, onMachines, onDecide }: JobProps) {
  const r = useReviewed(j);
  const spec = r.shown.job;
  const block = blockOf(m);
  const busy = !!running(dec);
  const approve = () => onDecide("approve", () => api.hubJobAct(m.name, spec.name, "approve", r.shown.specHash));
  return (
    <Pane arm={r.shown.specHash ?? ""} version={reviewed(r.shown)} arming={arming} note={noteOf(dec?.error, r)}
      action={block?.machines ? primary("Open machine", onMachines) : primary(busy ? "Approving…" : "Approve and enable", approve, !!block, busy || r.stale)}>
      <div className="details">
        {block && <p className="warn-text">{block.text}</p>}
        {r.since.length > 0 && <Since key={reviewed(r.shown)} lines={r.since} />}
        <ApprovalBody m={m} spec={spec} />
        <ShowIn item={item} onShow={onShow} />
      </div>
    </Pane>
  );
}

function Change({ item, m, j, dec, arming, onShow, onMachines, onDecide }: JobProps) {
  const r = useReviewed(j);
  const block = blockOf(m);
  const c = r.shown.change!;
  const lines = diffOf(r.shown.job, c.job);
  const busy = running(dec);
  const act = (a: "approve" | "dismiss") => onDecide(a === "approve" ? "approveChange" : "dismiss", () => api.hubChangeAct(m.name, r.shown.job.name, a, c.hash));
  const dismiss = (
    <button type="button" className={`btn ${lines.length ? "aside" : "primary"}`} disabled={!!block} aria-disabled={!!busy || r.stale || undefined} data-busy={busy === "dismiss" || undefined}
      onClick={() => { if (!busy && !r.stale) act("dismiss"); }}>
      {busy === "dismiss" ? "Dismissing…" : "Dismiss"}
    </button>
  );
  return (
    <Pane arm={`${r.shown.specHash}/${c.hash}`} version={reviewed(r.shown)} arming={arming} note={noteOf(dec?.error, r)}
      action={block?.machines ? primary("Open machine", onMachines) : (
        <>
          {dismiss}
          {lines.length > 0 && primary(busy === "approveChange" ? "Approving…" : "Approve change", () => act("approve"), !!block, !!busy || r.stale)}
        </>
      )}>
      <div className="details">
        {block && <p className="warn-text">{block.text}</p>}
        {r.since.length > 0 && <Since key={reviewed(r.shown)} lines={r.since} />}
        <ChangeBody m={m} job={r.shown.job} change={c} command />
        <ShowIn item={item} onShow={onShow} />
      </div>
    </Pane>
  );
}

function FailedJob({ item, d, m, j, fmt, act, dec, arming, onShow }: JobProps) {
  return (
    <Pane arm={j.run.lastRunAt ?? ""} arming={arming} note={noteOf(dec?.error)} action={act && primary(act.pin, act.run, false, act.busy)}>
      <div className="details">
        {m.state === "mismatch" && <p className="warn-text">{blockOf(m)!.text}</p>}
        <p className={j.running ? "" : "hot-text"}>{j.running ? `Running since ${timeText(j.run.lastRunAt)}` : lastRunText(j)?.text.replace(/^Last run failed/, "Failed")}{m.name && ` on ${m.name}`}</p>
        <Command text={cmdText(j.job.cmd)} />
        <RunOutput key={j.run.lastRunAt} d={d} m={m} j={j} fmt={fmt} />
        <ShowIn item={item} onShow={onShow} />
      </div>
    </Pane>
  );
}

function Body({ action, note, arming, children }: { action?: ReactNode; note?: ReactNode; arming?: boolean; children: ReactNode }) {
  return <Pane arm="" arming={arming} note={note} action={action}><div className="details">{children}</div></Pane>;
}

export default function NeedsDetails(p: DetailProps) {
  const { item, d, status, act, dec, onShow } = p;
  const k = hostKey(item.host);
  const failed = noteOf(dec?.error);
  const main = act && primary(act.pin, act.run, false, act.busy);
  const m = d.view?.machines.find((x) => x.name === item.host);
  if (item.type === "approval" || item.type === "change" || item.type === "job") {
    const j = d.jobs[k]?.find((x) => x.job.name === item.name);
    if (!m || !j) return null;
    const Part = item.type === "approval" ? Approval : item.type === "change" && j.change ? Change : item.type === "job" ? FailedJob : null;
    return Part && <Part {...p} m={m} j={j} />;
  }
  if (item.type === "channel") {
    const c = d.channels[k]?.find((x) => x.name === item.name);
    const r = c && latest(c);
    const failed = failOf(r?.error ?? null, c?.kind);
    return (
      <Body arming={p.arming} action={primary("Open channel", onShow)}>
        <div className="box facts">
          <Fact name="Machine">{hostLabel(item.host)}</Fact>
          {/* Not where the title already says all of it. */}
          {item.head.toLowerCase() !== `${item.name}: ${failed.text}`.toLowerCase() && <Fact name="Reason">{failed.text}</Fact>}
          <Fact name="Time">{timeText(r?.at ?? null)}</Fact>
        </div>
        {failed.hint && <p>{failed.hint}</p>}
      </Body>
    );
  }
  if (item.type === "machine") {
    return (
      <Body arming={p.arming} action={primary("Open machine", p.onMachines)}>
        {/* A changed certificate and a rejected token are the title. */}
        {m && m.state !== "pin" && m.state !== "refused" && <p>{machineLine(m).text}</p>}
        {m?.url && <div className="box facts"><Fact name="Address" mono>{m.url}</Fact></div>}
      </Body>
    );
  }
  if (item.type === "hub") {
    const daemon = d.view?.daemon;
    return (
      <Body arming={p.arming} action={main} note={failed}>
        {(daemon === "turnedOff" || daemon === "translocated") && (
          <p>
            {daemon === "turnedOff" ? "The background hub is turned off in Login Items. Turn on lydrad there."
              : "Move Lydra to Applications and open it again. The background hub can't start from a download folder."}
          </p>
        )}
        <p className="dim">Until it runs, scripts and agents can't send notifications, and jobs don't run.</p>
        <ShowIn item={item} onShow={onShow} />
      </Body>
    );
  }
  if (item.type === "signin") {
    const a: AccountStatus | undefined = status?.accounts.find((x) => x.id === item.name);
    if (!a) return null;
    return (
      <Body arming={p.arming} action={<OpenButton a={a} opening={p.opening.has(a.id)} onOpen={p.onOpen} long className="primary" />}
        note={p.openErrors[a.id] && <p className="open-error" role="alert">{p.openErrors[a.id]}</p>}>
        <p>Sign in to {shownName(a)} in Claude.</p>
        {p.otherRunning(a.id) && <p className="dim">{SIGN_IN_NOTE}</p>}
        <ShowIn item={item} onShow={onShow} />
      </Body>
    );
  }
  if (item.type === "sync") {
    return (
      <Body arming={p.arming} action={main} note={failed}>
        <p className="hot-text">{status?.syncLine}</p>
        <p className="dim">Accounts don't share their sessions until a sync works.</p>
        <ShowIn item={item} onShow={onShow} />
      </Body>
    );
  }
  if (item.type === "file") {
    return (
      <Body arming={p.arming}>
        <p className="hot-text">{item.text}</p>
        <div className="box facts"><Fact name="File" mono>{status?.accountsPath}</Fact></div>
        <p className="dim">Fix the file. Lydra reads it again by itself.</p>
        <ShowIn item={item} onShow={onShow} />
      </Body>
    );
  }
  return (
    <Body arming={p.arming} action={primary("Open Accounts", onShow)}>
      <p>{item.text}</p>
      {/* Claude loads the signed-in account's tasks only, so a task in an old folder cannot be changed there. */}
      <p className="dim">The details of each account list its scheduled tasks.{item.head !== "Task never runs" && " Change them in Claude."}</p>
    </Body>
  );
}
