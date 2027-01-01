// The Retro place: four tabs of rows beside their details, and one screen for each state without them.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as api from "../api";
import { MAC, thisComputer, ThisComputer } from "../system";
import type { ToolsOp, Keyed, ReviewAnswered, ReviewBox, ReviewData, Reviewer, ReviewMode, ReviewPreviews, ReviewView } from "../types";
import type { Tools } from "../useTools";
import { isDirty } from "./Discard";
import { ChevronRightIcon, ClockIcon, FailedIcon, FileIcon, OnIcon, PausedIcon, RunningIcon } from "./icons";
import { FileMark, LastMark, LevelMark, Mark, ModeIcon, ModeMark, OutcomeMark, Plain, Rich } from "./Marks";
import { Answered, Proposal } from "./ReviewProposals";
import { useAct, type ReviewActions } from "./ReviewParts";
import { ReviewDetails, StateMark, type Look } from "./ReviewRuns";
import type { DismissedJobs } from "../useDismissedJobs";
import { FirstTime, SETUP, SetupDetails, type SetupRow } from "./ReviewSetup";
import { atText, brandsOn, count, dayLabel, lastOf, mixed, modelName, monthLabel, needsOf, planText, REVIEW, reviewsOf, titleOfBox, troubles, WHO } from "./reviewText";
import TwoPane from "./TwoPane";
import { useRoving } from "./useRoving";
import { Empty, Failed, Loading } from "./Views";

export type ReviewTab = "proposals" | "saved" | "answered" | "reviews" | "setup";
const TABS: [ReviewTab, string][] = [["proposals", "Proposals"], ["saved", "Saved"], ["answered", "Answered"], ["reviews", "Reviews"], ["setup", "Setup"]];

/** The states with tabs, rows and details. */
export const hasPanes = (v: ReviewView | null) => !!v && !!v.data && (v.state === "on" || v.state === "disabled" || v.state === "older");

const NO_LOOK: Look = { preview: null, error: null };
const rowIds = (view: ReviewView, data: ReviewData, tab: ReviewTab): string[] =>
  tab === "proposals" || tab === "saved" ? data[tab].map((b) => b.key)
    : tab === "answered" ? data.answered.map((a) => a.key)
    : tab === "reviews" ? reviewsOf(view).map((r) => r.mode)
    : Object.keys(SETUP);

/** A review can move a proposal from one to the other. */
const OTHER = { proposals: "saved", saved: "proposals" } as const;

/** The title of the open row's details. */
export function reviewHead(v: ReviewView | null, tab: ReviewTab, id: string | null): string | null {
  const data = v?.data;
  if (!data || !id) return null;
  if (tab === "setup") return SETUP[id as SetupRow] ?? null;
  if (tab === "reviews") return REVIEW[id as ReviewMode] ?? null;
  // The full title stands once, at the top of the details: this bar would cut it.
  if (tab === "answered") return data.answered.some((a) => a.key === id) ? "Answer" : null;
  // One that moved while a text was typed is still open.
  return ![...data[tab], ...data[OTHER[tab]]].some((b) => b.key === id) ? null : tab === "saved" ? "Saved proposal" : "Proposal";
}

function Row({ id, icon, title, marks, selected, onSelect, onShow }: {
  id: string;
  icon?: ReactNode;
  title: string;
  /** The second line, in the text theme. */
  marks?: ReactNode;
  selected: boolean;
  onSelect: (id: string) => void;
  onShow: (id: string, focus: boolean) => void;
}) {
  return (
    <div role="row" className="lrow need" data-row data-row-id={`review/${id}`} tabIndex={-1} aria-selected={selected} aria-current={selected || undefined}
      onFocus={(e) => e.target === e.currentTarget && onSelect(id)}
      onClick={() => onShow(id, false)}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); onShow(id, true); } }}>
      <span role="gridcell" className="need-cell">
        <span className="lrow-main">
          <b className="clamp">{icon}<Rich text={title} /></b>
          {marks && <span className="marks">{marks}</span>}
        </span>
      </span>
      <span className="need-go" aria-hidden="true"><ChevronRightIcon /></span>
    </div>
  );
}

const Group = ({ title }: { title: string }) => <div role="row"><div role="gridcell"><h2 className="group-h">{title}</h2></div></div>;

function Tabs({ tab, counts, onTab }: { tab: ReviewTab; counts: Partial<Record<ReviewTab, number | null>>; onTab: (t: ReviewTab) => void }) {
  const roving = useRoving<HTMLDivElement>(true);
  return (
    <div className="segments review-tabs" role="group" aria-label="Retro" {...roving} onKeyDown={roving.onKeyDown}>
      {TABS.map(([t, label]) => (
        <button key={t} type="button" data-row aria-pressed={tab === t} onClick={() => onTab(t)}>
          {label}{counts[t] != null && <span className="dim"> {counts[t]}</span>}
        </button>
      ))}
    </div>
  );
}

interface Props extends ReviewActions {
  view: ReviewView | null;
  error: string | null;
  tab: ReviewTab;
  /** `row`: the one to select there. `quiet`: nobody pressed anything, so the focus stays. */
  onTab: (tab: ReviewTab, row?: string, quiet?: boolean) => void;
  selected: string | null;
  /** The list shows the row's details beside it, or in its place. */
  detailsOn: boolean;
  /** The owner opened the row; the first one shows by itself. */
  picked: boolean;
  /** Working in the details counts as opening the row. */
  onEngaged: () => void;
  narrow: boolean;
  open: boolean;
  setSelected: (id: string | null) => void;
  onSelect: (id: string) => void;
  onShow: (id: string, focus: boolean) => void;
  /** The title above the details, below 900 px. */
  head: ReactNode;
  foot: ReactNode;
  tools: Tools;
  dismissed: DismissedJobs;
  onRestore: (ids: string[]) => void;
  /** The hub's own callout, with the button that turns it on. */
  hubCallout: ReactNode;
  onMachine: () => void;
  onNotifications: (job: string, mode: ReviewMode) => void;
  onAgents: () => void;
}

export default function Review(p: Props) {
  const { tools, view, error, tab, onTab, selected, narrow, setSelected, refresh, say } = p;
  const actions = { refresh, say };
  const move = useAct(actions);
  const roving = useRoving<HTMLDivElement>();
  const data = hasPanes(view) ? view!.data! : null;
  /** The proposal on screen, so a typed edit stays when it is answered elsewhere. */
  const kept = useRef<Keyed<ReviewBox>>(undefined);

  const [look, setLook] = useState(NO_LOOK);
  // It is out of date once the user leaves the row.
  const onDaily = tab === "reviews" && selected === "daily";
  useEffect(() => {
    if (!onDaily) setLook(NO_LOOK);
  }, [onDaily]);
  // A run that starts or ends makes a preview old, also one still being read.
  const asked = useRef(0);
  useEffect(() => {
    asked.current++;
    setLook(NO_LOOK);
  }, [data?.running?.startedAt, data?.runs[0]?.key]);
  const preview = async () => {
    setLook({ preview: "loading", error: null });
    const mine = ++asked.current;
    try {
      const found = await api.review<ReviewPreviews>({ op: "preview" });
      if (mine !== asked.current) return;
      setLook({ preview: found, error: null });
      say("Preview ready. No calls were made.");
    } catch (e) {
      if (mine === asked.current) setLook({ preview: null, error: String(e) });
    }
  };

  /** Where the selected row stood, and whether it was being applied, at the last render. */
  const last = useRef<{ tab: ReviewTab; id: string | null; at: number; applying: boolean }>({ tab, id: null, at: 0, applying: false });
  useLayoutEffect(() => {
    if (!data) return;
    const ids = rowIds(view!, data, tab);
    const was = last.current;
    const at = selected ? ids.indexOf(selected) : -1;
    const box = tab === "proposals" || tab === "saved" ? data[tab].find((b) => b.key === selected) : undefined;
    last.current = { tab, id: selected, at: at >= 0 ? at : was.at, applying: box?.apply?.state === "applying" };
    if (at >= 0) return;
    if (selected) {
      // A typed text stays on screen with its row gone.
      if (isDirty()) return;
      // Followed only while its details show. A move also needs a row the owner picked, so a list being read stays.
      const follow = p.detailsOn && was.tab === tab && was.id === selected;
      // The one that was being applied is followed to its answer.
      if (follow && was.applying && data.answered.some((a) => a.key === selected && a.outcome === "applied")) {
        say("Applied.");
        return onTab("answered", selected, true);
      }
      if (follow && p.picked && (tab === "proposals" || tab === "saved") && data[OTHER[tab]].some((b) => b.key === selected)) {
        say(tab === "proposals" ? "Moved to Saved." : "Moved to Proposals.");
        return onTab(OTHER[tab], selected, true);
      }
      // The row left: the one that took its place.
      setSelected(was.tab === tab && was.id === selected ? ids[Math.min(was.at, ids.length - 1)] ?? null : null);
    } else if (!narrow && ids.length) setSelected(ids[0]);
  });

  if (!view) {
    return error ? <Failed retry={() => void refresh()}>Could not read Retro: {error}</Failed> : <Loading label="Loading Retro" />;
  }
  // "new" while an install runs is only the moment before Lydra enables it.
  const fresh = view.state === "new" || (view.state === "missing" && !view.older);
  const queued = fresh ? tools.view?.retro : null;
  if (fresh && !tools.view && !tools.error) return <Loading label="Loading Retro" />;
  if (queued?.wanted) {
    const again = async (op: ToolsOp) => {
      await api.tools(op).catch(() => {});
      await Promise.all([tools.refresh(), refresh()]);
    };
    return (
      <Empty title={queued.working || !queued.problem ? "Retro is being installed" : "Retro waits to be installed"}>
        <p className="dim" role="status">{queued.working || !queued.problem ? "Lydra downloads it once. This page opens when it is ready." : `${queued.problem} Lydra also tries again by itself.`}</p>
        <div className="acts">
          {!queued.working && queued.problem && <button type="button" className="btn" onClick={() => void again({ op: "update", tool: "retro" })}>Try again</button>}
          <button type="button" className="btn" onClick={() => void again({ op: "set", tool: "retro", on: false })}>Don't install Retro</button>
        </div>
      </Empty>
    );
  }
  if (fresh) return <FirstTime key={String(!data || data.noSettings)} view={view} onAgents={p.onAgents} {...actions} />;
  if (!data) {
    const retry = <button type="button" className="btn" onClick={() => void refresh()}>Try again</button>;
    const [title, text, act]: [string, string, ReactNode] =
      view.state === "needsHub" ? ["Retro needs the background hub.", "The hub runs the reviews.", <button key="m" type="button" className="btn" onClick={p.onMachine}>Open {MAC ? ThisComputer : thisComputer}</button>]
        : view.state === "needsClaude" ? [`Retro needs the claude, codex or gemini command on ${thisComputer}.`, "Install Claude Code, Codex or Gemini CLI, then try again.", retry]
        : view.state === "missing" ? [`An older Retro runs on ${thisComputer}.`, "Download Lydra's Retro first. Then you see what would move. The old one stays as it is until you move it.",
          <button key="d" type="button" className="btn primary" aria-disabled={!!move.busy || undefined} data-busy={!!move.busy || undefined} onClick={() => { if (!move.busy) void move.run({ op: "download" }, "Retro downloaded."); }}>{move.busy ? "Downloading…" : "Download Retro"}</button>]
        : view.state === "unsupported" ? ["Retro works on macOS and Linux. Windows comes later.", "", null]
        : view.state === "older" && !view.problem ? [`An older Retro runs on ${thisComputer}.`, "Lydra can't find its folder, so it can't move it here. Turn the old one off, then try again.", retry]
        : ["Retro could not be read.", "", retry];
    return (
      <>
        {view.state === "needsHub" && p.hubCallout}
        {error && <Failed retry={() => void refresh()}>{error}</Failed>}
        {move.error && <p className="error" role="alert">{move.error}</p>}
        <Empty title={title}>
          {(view.problem || text) && <p className="dim">{view.problem || text}</p>}
          {act}
        </Empty>
      </>
    );
  }

  const readOnly = view.state === "older";
  const ids = rowIds(view, data, tab);
  const reviews = reviewsOf(view);
  const on = brandsOn(data.config);
  const stuck = troubles(view);
  const waits = (by: Reviewer) => (on.length > 1 ? `${WHO[by].name} reviews are waiting` : "Reviews are waiting");
  const row = { onSelect: p.onSelect, onShow: p.onShow };
  const brandOf = (list: { by: Reviewer }[]) => { const both = mixed(list); return (x: { by: Reviewer }) => (both ? WHO[x.by].name : ""); };
  const openBoxes = tab === "saved" ? data.saved : data.proposals;
  const openBrand = brandOf(openBoxes);
  const boxRow = (b: Keyed<ReviewBox>) => (
    <Row key={b.key} id={b.key} title={titleOfBox(b)} selected={selected === b.key} {...row}
      marks={<>{b.apply && (b.apply.state === "applying" ? <Mark tone="blue" icon={<RunningIcon />}>Applying…</Mark> : <Mark tone="red" icon={<FailedIcon />}>Could not apply</Mark>)}<LevelMark level={b.level} /><ModeMark mode={b.mode} /><FileMark files={b.files} />{openBrand(b) && <Plain>{openBrand(b)}</Plain>}{b.date && tab === "proposals" && !openBrand(b) && <Plain>{dayLabel(b.date)}</Plain>}</>} />
  );

  // A brand whose files cannot be read shows as empty, so nothing may say that nothing waits.
  const unread = !!data.unreadable;
  const blank = unread && !ids.length;
  const lostList = <Failed retry={() => void refresh()}>{view.problem ?? "Lydra can't read the review files."} {tab === "answered" ? "Answers" : "Proposals"} may be missing here.</Failed>;
  let list: ReactNode;
  if (tab === "proposals" || tab === "saved") {
    list = blank ? lostList : !ids.length ? (
      <Empty title={tab === "saved" ? "Nothing is saved" : "No proposals wait"}>
        <p className="dim">{tab === "saved" ? "Proposals over your limit come here." : view.state === "on" && view.nextRunAt && !data.noSettings ? `The next review runs ${atText(view.nextRunAt)}.` : "No review runs now."}</p>
      </Empty>
    ) : (
      <>
        {tab === "saved" && <div role="row"><div role="gridcell"><p className="dim small review-note">Over your limit. {view.state === "on" ? "The next review that reads sessions ranks them again, highest level first." : !readOnly && "You can answer them at any time."}</p></div></div>}
        {openBoxes.map(boxRow)}
      </>
    );
  } else if (tab === "answered") {
    const brand = brandOf(data.answered);
    const answer = (a: Keyed<ReviewAnswered>) => (
      <Row key={a.key} id={a.key} title={titleOfBox(a)} selected={selected === a.key} marks={<><OutcomeMark a={a} /><FileMark files={a.files} />{brand(a) && <Plain>{brand(a)}</Plain>}<Plain>{dayLabel(a.at)}</Plain></>} {...row} />
    );
    list = blank ? lostList : !ids.length ? <Empty title="Nothing answered yet" /> : data.answered.flatMap((a, i) => {
      const month = monthLabel(a.at);
      return i && monthLabel(data.answered[i - 1].at) === month ? [answer(a)] : [<Group key={`m-${month}-${i}`} title={month} />, answer(a)];
    });
  } else if (tab === "reviews") {
    list = reviews.map((r) => {
      const goes = r.on && view.state === "on" && !needsOf(r.mode, data.config);
      return (
        <Row key={r.mode} id={r.mode} icon={<ModeIcon mode={r.mode} />} title={REVIEW[r.mode]} selected={selected === r.mode} {...row}
          marks={<>
            <StateMark view={view} data={data} review={r} />
            <Mark tone={goes ? "violet" : "dim"} icon={<ClockIcon />}>{planText(r)}</Mark>
            <LastMark r={lastOf(r.mode, data.runs)} />
          </>} />
      );
    });
  } else {
    const c = data.config;
    const out = stuck.find((x) => x.signedOut);
    const bad = (text: string) => <Mark tone="red" icon={<FailedIcon />}>{text}</Mark>;
    const good = (text: string) => <Mark tone="green" icon={<OnIcon />}>{text}</Mark>;
    const idle = (text: string) => <Mark tone="dim" icon={<PausedIcon />}>{text}</Mark>;
    const brandSub = (by: Reviewer) => data.noSettings ? bad("Can't be read") : !c[by].on ? idle("Off")
      : view.brands?.[by].signedIn === false ? bad("Signed out")
      : stuck.some((x) => x.by === by) ? bad("Can't run")
      : <>{good("On")}<span>{modelName(by, c[by].model)}, {c[by].effort} effort</span></>;
    const sub: Record<SetupRow, ReactNode> = {
      status: readOnly ? <Mark tone="amber" icon={<ClockIcon />}>Older version</Mark> : view.state === "disabled" ? idle("Disabled") : out ? bad(`${WHO[out.by].name} is signed out`) : data.noSettings ? bad("Settings can't be read") : stuck.length ? bad(waits(stuck[0].by)) : good("On"),
      claude: brandSub("claude"),
      chatgpt: brandSub("chatgpt"),
      gemini: brandSub("gemini"),
      reads: data.noSettings ? bad("Can't be read") : <Mark tone="ink" icon={<FileIcon />}>{`${count(c.folders.workRoots.length, "project folder")}, ${count(c.folders.skillRoots.length, "skill folder")}`}</Mark>,
      about: "What it does, reads and costs",
    };
    list = (Object.keys(SETUP) as SetupRow[]).map((k) => <Row key={k} id={k} title={SETUP[k]} marks={sub[k]} selected={selected === k} {...row} />);
  }

  let details: ReactNode = null;
  const id = selected;
  if (id && p.detailsOn) {
    if (tab === "setup") {
      details = <SetupDetails key={id} row={id as SetupRow} view={view} {...actions} onBrand={(by) => onTab("setup", by)} onAgents={p.onAgents}
        onMove={{ busy: move.busy === "takeOver", error: move.error, run: () => void move.run({ op: "takeOver" }, view.state === "older" ? "Moved to Lydra." : "The old one is stopped.") }} />;
    } else if (tab === "reviews") {
      const review = reviews.find((r) => r.mode === id);
      if (review) {
        details = <ReviewDetails key={id} view={view} data={data} all={reviews} review={review} {...actions} dismissed={p.dismissed} onRestore={p.onRestore} look={look} onLook={() => void preview()} onLookEnd={() => setLook(NO_LOOK)} onSetup={(by) => onTab("setup", by)}
          onProposals={() => onTab(data.proposals.length ? "proposals" : data.saved.length ? "saved" : "answered")}
          onReads={() => onTab("setup", "reads")} onClaude={() => onTab("setup", "claude")} onStatus={() => onTab("setup", "status")} onNotifications={(job) => p.onNotifications(job, review.mode)} />;
      }
    } else if (tab === "answered") {
      const item = data.answered.find((a) => a.key === id);
      if (item) details = <Answered key={id} item={item} brand={mixed(data.answered)} readOnly={readOnly} {...actions} />;
    } else {
      const box = openBoxes.find((b) => b.key === id) ?? (kept.current?.key === id ? kept.current : undefined);
      if (box) {
        kept.current = box;
        details = <Proposal key={id} box={box} onEngaged={p.onEngaged} brand={mixed(openBoxes)} readOnly={readOnly} {...actions} />;
      }
    }
  }

  return (
    <TwoPane
      open={p.open}
      label={reviewHead(view, tab, selected) ? "Details" : undefined}
      top={(
        <div className="list-top">
          <Tabs tab={tab} counts={{ proposals: data.proposals.length || !unread ? data.proposals.length : null, saved: data.saved.length || !unread ? data.saved.length : null }} onTab={onTab} />
          {(readOnly && tab !== "setup") && (
            <p className="dim small review-note">Read only until you move it. <button type="button" className="show-in" onClick={() => onTab("setup", "status")}>Move it to Lydra<ChevronRightIcon /></button></p>
          )}
          {view.state === "disabled" && tab !== "setup" && (
            <p className="dim small review-note">Retro is disabled, so no review runs. <button type="button" className="show-in" onClick={() => onTab("setup", "status")}>Open Status<ChevronRightIcon /></button></p>
          )}
          {tab !== "setup" && stuck.map((x) => x.signedOut ? (
            <p key={x.by} className="hot-text small review-note">{WHO[x.by].name} is signed out on {thisComputer}. <button type="button" className="show-in" onClick={() => onTab("setup", "status")}>See how to sign in<ChevronRightIcon /></button></p>
          ) : (
            <p key={x.by} className="hot-text small review-note">{x.problem} <button type="button" className="show-in" onClick={() => onTab("setup", x.by)}>Open {WHO[x.by].name} sessions<ChevronRightIcon /></button></p>
          ))}
          {view.problem && tab !== "setup" && !blank && !(tab === "reviews" && data.noSettings && p.detailsOn) && <p className="warn-text small review-note">{view.problem}</p>}
          {error && <Failed retry={() => void refresh()}>{error}</Failed>}
        </div>
      )}
      list={<div role={ids.length ? "grid" : undefined} className="needs-grid" aria-label={ids.length ? TABS.find(([t]) => t === tab)![1] : undefined} ref={roving.ref} onFocus={roving.onFocus} onKeyDown={roving.onGridKeyDown}>{list}</div>}
      foot={p.foot}
      details={<>{p.head}{details}</>}
    />
  );
}
