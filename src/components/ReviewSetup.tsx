// The Setup tab's details, and the first-time screen.
import { useEffect, useId, useState, type ReactNode } from "react";
import * as api from "../api";
import { thisComputer } from "../system";
import type { ReviewBrand, ReviewConfig, ReviewFolders, ReviewModels, ReviewPatch, Reviewer, ReviewRun, ReviewView } from "../types";
import { useDirty } from "./Discard";
import { Fact } from "./Facts";
import { ClockIcon, CostIcon, EditedIcon, FailedIcon, FileIcon, FindsIcon, LimitIcon, MissIcon, NeverIcon, OkIcon, PausedIcon, PowerIcon, PrivateIcon, ReadsIcon, StoredIcon } from "./icons";
import { LevelMark, Mark, ModeMark, Plain, RunMark } from "./Marks";
import { BrandDetails } from "./ReviewModel";
import { Btn, range, Section, useAct, useReturnFocus, type ReviewActions } from "./ReviewParts";
import { atText, BRANDS, brandsOn, LEVEL_MEANS, LEVELS, modelName, named, PROMISE, readsCode, troubles, usualCalls, whenText, WHO } from "./reviewText";
import { SetupWithAgent } from "./SetupWithAgent";
import { Pane } from "./TwoPane";
import { Callout } from "./Views";

export type SetupRow = "status" | Reviewer | "reads" | "about";
export const SETUP: Record<SetupRow, string> = { status: "Status and notices", claude: "Claude sessions", chatgpt: "ChatGPT sessions", gemini: "Gemini sessions", reads: "What it reads", about: "About Retro" };

export const DEFAULT_CONFIG: ReviewConfig = {
  limits: { dailyCalls: 15, dailyProposals: 3, weeklyProposals: 3, notesProposals: 5, rulesProposals: 3, upkeepProposals: 3 },
  ranges: { dailyCalls: [1, 30], dailyProposals: [1, 20], weeklyProposals: [1, 20], notesProposals: [1, 20], rulesProposals: [1, 20], upkeepProposals: [1, 20] },
  folders: { workRoots: [], skillRoots: [], ruleFiles: [], excludeRoots: [] },
  notices: true,
  claude: { on: true, model: "opus", effort: "medium" },
  chatgpt: { on: false, model: "sol", effort: "medium" },
  gemini: { on: false, model: "pro", effort: "medium" },
};

const StepList = () => (
  <ol className="steps" role="list">
    <li className="t-blue"><ReadsIcon /><p><b>Reads</b> sessions you left more than 3 hours ago, once a day.</p></li>
    <li className="t-amber"><FindsIcon /><p><b>Finds</b> what you had to correct or repeat. A weekly and a monthly review look for repeats and conflicts.</p></li>
    <li className="t-violet"><EditedIcon /><p><b>Suggests</b> changes to rules, skills and notes.</p></li>
    <li className="t-green"><OkIcon /><p><b>You decide.</b> Nothing changes before that.</p></li>
  </ol>
);

/** One line for each fact. `first`: before it is enabled. `lost`: the settings cannot be read, so nothing that depends on them shows. */
function FactList({ config, first = false, lost = false }: { config: ReviewConfig; first?: boolean; lost?: boolean }) {
  const on = brandsOn(config);
  const claude = !on.length || on.includes("claude");
  const plans = on.length ? on : BRANDS.slice(0, 1);
  const facts: [ReactNode, string, string][] = [
    [<FileIcon />, "What it reads", `Your messages, the end of the reply before each one, and your rule files, agent files, skills and notes. ${lost ? "" : readsCode(config)}`],
    [<PrivateIcon />, "Private", on.length === 1 && !lost
      ? `Your ${WHO[on[0]].name} sessions go only to ${WHO[on[0]].name}, through the ${WHO[on[0]].command} command on ${thisComputer}.`
      : `Each brand's sessions go only to that brand, through its command (${on.length ? on.map((b) => WHO[b].command).join(", ") : "claude, codex, gemini"}) on ${thisComputer}. Rules you approve and files in your projects can be read by each enabled brand.`],
    [<NeverIcon />, "Safe", "A review never changes your files. Lydra never reads your Claude, ChatGPT or Gemini tokens."],
    ...(lost ? [] : [[<CostIcon />, "Cost", `${first ? "" : `Usually about ${usualCalls(config)} calls a month${plans.length > 1 ? " for each" : ""}: `}${plans.map((by) => `${WHO[by].name} with ${modelName(by, config[by].model)}`).join(", ")}, on your own plan${plans.length > 1 ? "s" : ""}. ${first ? "You can choose another model in Setup." : "You set the limits in Reviews."}`] as [ReactNode, string, string]]),
    [<LimitIcon />, "Over your limit", "You see the highest level first. The rest goes to Saved and is ranked again in the next review."],
    ...(first ? [] : [
      [<StoredIcon />, "Stored", `Proposals, answers and the log, in a private folder on ${thisComputer}. They can hold text from your sessions.`],
      [<PowerIcon />, "When disabled", "No review runs. Your proposals, answers and setup stay, and you can enable it again."],
      [<MissIcon />, "What it can miss", `Sessions with fewer than 3 messages from you${claude ? ", and old ones that Claude deleted, after 30 days by default" : ""}.`],
    ] as [ReactNode, string, string][]),
  ];
  return <div className="box about-facts">{facts.map(([icon, name, text]) => <div key={name}>{icon}<b>{name}</b><span>{text}</span></div>)}</div>;
}

const LevelKey = () => (
  <Section title="Levels">
    <div className="box about-key">{LEVELS.map((l) => <div key={l}><LevelMark level={l} /><span>{LEVEL_MEANS[l]}</span></div>)}</div>
  </Section>
);

/** About Retro: four steps, one line for each fact, and the key to the colors. */
const AboutRetro = ({ config, lost }: { config: ReviewConfig; lost: boolean }) => (
  <>
    <Section title="What is Retro?"><p>Retro is short for retrospect: looking back at the past to understand it and learn from it. That is what it does with your sessions. It finds what you had to correct or repeat, and suggests changes to your rules, skills and notes, so you repeat yourself less.</p></Section>
    <StepList />
    <FactList config={config} lost={lost} />
    <LevelKey />
    <Section title="Reviews">
      <div className="box about-key">
        <div><ModeMark mode="daily" /><span>Your new sessions</span></div>
        <div><ModeMark mode="weekly" /><span>What keeps coming back</span></div>
        <div><ModeMark mode="monthly" /><span>Rules that conflict or repeat</span></div>
        <div><ModeMark mode="upkeep" /><span>The code of the project you used most. Starts off.</span></div>
        <div><ModeMark mode="notes" /><span>Old notes, once a month</span></div>
      </div>
    </Section>
  </>
);

const FOLDERS: [keyof ReviewFolders, string, string][] = [
  ["workRoots", "Project folders", "Add project folder…"],
  ["skillRoots", "Skill folders", "Add skill folder…"],
  ["ruleFiles", "Rule files", "Add rule file…"],
  ["excludeRoots", "Not reviewed", "Add a folder…"],
];

/** One list of paths. The app has no folder dialog, so a path is typed. */
function Folders({ title, hint, rows, add, save, onTyped }: { title: string; hint?: string; rows: string[]; add: string; save?: (next: string[]) => Promise<string | null>; onTyped?: (typed: boolean) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const typed = !!text?.trim();
  const form = useDirty(typed);
  useEffect(() => onTyped?.(typed), [typed]);
  useReturnFocus(text === null ? null : `add-${title}`);
  const close = () => { setText(null); setError(null); };
  const submit = async () => {
    const path = text?.trim();
    if (!path || !save) return;
    const failed = rows.includes(path) ? "This one is on the list already." : await save([...rows, path]);
    setError(failed);
    if (!failed) setText(null);
  };
  return (
    <Section title={title}>
      {hint && <p className="dim small">{hint}</p>}
      {rows.length > 0 && (
        <div className="box facts">
          {rows.map((p) => (
            <div key={p} className="fact">
              <span className="fact-value mono review-path">{p}</span>
              {save && <Btn aria-label={`Remove ${p}`} onClick={() => void save(rows.filter((x) => x !== p)).then(setError)}>Remove</Btn>}
            </div>
          ))}
        </div>
      )}
      {save && (text === null ? (
        <div className="acts"><Btn data-opens={`add-${title}`} onClick={() => setText("")}>{add}</Btn></div>
      ) : (
        <form ref={form} className="acts" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input type="text" className="review-add mono" autoFocus aria-label={`${title}, path`} aria-invalid={!!error || undefined} aria-describedby={error ? errorId : undefined}
            placeholder="~/path" value={text} onChange={(e) => { setText(e.target.value); setError(null); }} />
          <button type="submit" className="btn" aria-disabled={!text?.trim() || undefined}>Add</button>
          <Btn data-cancel="form" onClick={close}>Cancel</Btn>
        </form>
      ))}
      {error && <p id={errorId} className="result bad" role="alert">{error}</p>}
    </Section>
  );
}

export function SetupDetails({ row, view, onMove, onBrand, onAgents, ...actions }: ReviewActions & {
  row: SetupRow;
  view: ReviewView;
  /** The older one is being moved. */
  onMove: { busy: boolean; run: () => void; error: string | null };
  onBrand: (by: Reviewer) => void;
  onAgents: () => void;
}) {
  const act = useAct(actions);
  const data = view.data;
  const config = data?.config ?? DEFAULT_CONFIG;
  const older = view.state === "older";
  const off = view.state === "disabled";
  // What was sent and has not been read back yet, so it shows at once and a second change builds on it.
  const [sent, setSent] = useState<Partial<ReviewFolders> & { notices?: boolean; claude?: ReviewBrand; chatgpt?: ReviewBrand; gemini?: ReviewBrand }>({});
  const send = <K extends keyof typeof sent>(key: K, value: (typeof sent)[K], patch: ReviewPatch, run = act.run) => {
    setSent((s) => ({ ...s, [key]: value }));
    return run({ op: "set", patch }, "Saved.").finally(() => setSent((s) => (s[key] === value ? { ...s, [key]: undefined } : s)));
  };
  const shown: ReviewConfig = {
    ...config,
    claude: sent.claude ?? config.claude,
    chatgpt: sent.chatgpt ?? config.chatgpt,
    gemini: sent.gemini ?? config.gemini,
  };
  const on = brandsOn(shown);
  const both = on.length > 1;
  const readers = on.length ? named(on) : "Claude";
  const claude = !on.length || on.includes("claude");
  // The other settings show their reason in their own row.
  const notices = useAct(actions);
  const failed = act.error && <p className="hot-text" role="alert">{act.error}</p>;
  // No setting is shown or changed while the file cannot be read: what is here then are defaults, not the saved ones.
  const lost = !!data?.noSettings;

  if (row === "status") {
    const last = data?.runs[0];
    const answers = view.older?.answers ?? data?.answered.length ?? 0;
    return (
      <Pane arm={view.state} note={failed || (notices.error ? <p className="hot-text" role="alert">{notices.error}</p> : undefined)}
        action={older ? undefined : off
          ? <Btn key="enable" kind="primary" busy={act.busy === "enable"} onClick={() => void act.run({ op: "enable" }, "Retro enabled.")}>Enable Retro</Btn>
          : <Btn key="disable" busy={act.busy === "disable"} onClick={() => void act.run({ op: "disable" }, "Retro disabled.")}>Disable Retro</Btn>}>
        <div className="details">
          {troubles(view).map((x) => x.signedOut
            ? <Callout key={x.by} hot acts={<Btn onClick={() => void actions.refresh()}>Try again</Btn>}>{WHO[x.by].name} reviews can't run: the {WHO[x.by].command} command on {thisComputer} is signed out. {WHO[x.by].signIn} Lydra never sees your sign-in.</Callout>
            : <Callout key={x.by} hot acts={<Btn onClick={() => onBrand(x.by)}>Open {WHO[x.by].name} sessions</Btn>}>{x.problem}</Callout>)}
          {!older && view.older && view.problem ? (
            <>
              <Callout acts={<Btn busy={onMove.busy} onClick={onMove.run}>{onMove.busy ? "Stopping…" : "Stop the old one"}</Btn>}>{view.problem}</Callout>
              {onMove.error && <p className="hot-text" role="alert">{onMove.error}</p>}
            </>
          ) : view.problem && <p className="warn-text">{view.problem}</p>}
          {older ? (
            <>
              <Callout acts={<Btn busy={onMove.busy} onClick={onMove.run}>{onMove.busy ? "Moving…" : "Move it to Lydra"}</Btn>}>An older Retro runs on {thisComputer}. Move it here to handle it in Lydra.</Callout>
              {onMove.error && <p className="hot-text" role="alert">{onMove.error}</p>}
              <div className="box about-facts">
                <div><OkIcon /><b>Comes along</b><span>Your proposals, answers, folders and history.</span></div>
                <div><PowerIcon /><b>Goes away</b><span>Its old schedule and notice.</span></div>
                <div><ReadsIcon /><b>Sessions</b><span>{view.older?.chatgpt || view.older?.gemini ? `${named(["claude", ...(view.older.chatgpt ? ["chatgpt" as const] : []), ...(view.older.gemini ? ["gemini" as const] : [])])} sessions are reviewed, each on its own plan. You can turn any off in Setup.` : "Only your Claude sessions are reviewed, because codex and gemini were not found."}</span></div>
                {(view.older?.chatgpt || view.older?.gemini) && <div><PrivateIcon /><b>Private</b><span>{PROMISE}</span></div>}
              </div>
              {view.older && (
                <>
                  <Section title="What moves">
                    <div className="box facts">
                      <Fact name="Proposals">{view.older.proposals + view.older.saved}</Fact>
                      <Fact name="Answers">{view.older.answers}</Fact>
                      <Fact name="Reviewed sessions">{view.older.reviewed}</Fact>
                      <Fact name="Folder" mono>{view.older.folder}</Fact>
                    </div>
                  </Section>
                  <p className="dim small">The old folder stays where it is. Lydra deletes nothing in it.</p>
                </>
              )}
            </>
          ) : (
            <>
              <p className="marks">{off ? <Mark tone="dim" icon={<PausedIcon />}>Disabled</Mark> : lost ? <Mark tone="red" icon={<FailedIcon />}>Can't run</Mark> : <Mark tone="green" icon={<OkIcon />}>On</Mark>}{!off && !lost && view.nextRunAt && <Mark tone="violet" icon={<ClockIcon />}>{`Next review ${atText(view.nextRunAt)}`}</Mark>}</p>
              {off && <p>No review runs. Applying a proposal still uses the plan of its sessions.</p>}
              {lost && !off && <p>No review runs until Lydra can read the settings.</p>}
              <Section title={off ? "Kept for later" : "Now"}>
                <div className="box facts">
                  <Fact name="Proposals waiting">{data?.unreadable ? "Can't be read" : data?.proposals.length ?? 0}</Fact>
                  <Fact name="Saved for later">{data?.unreadable ? "Can't be read" : data?.saved.length ?? 0}</Fact>
                  <Fact name="Answers">{data?.unreadable ? "Can't be read" : answers}</Fact>
                  {off ? <Fact name="Setup">Folders, times and limits</Fact> : (
                    <>
                      {both ? on.map((by) => <Fact key={by} name={`Last ${WHO[by].name} review`}>{lastText(data?.runs.find((r) => r.by === by))}</Fact>)
                        : <Fact name="Last review">{lastText(last)}</Fact>}
                      {view.version && <Fact name="Version">{view.version}</Fact>}
                    </>
                  )}
                </div>
              </Section>
              {!lost && !off && (
                <Section title="Notices">
                  <div className="box">
                    <div className="row">
                      <div className="text">
                        <label htmlFor="review-notices">Tell me in a new Claude session</label>
                        <span id="review-notices-hint" className="hint">{shown.chatgpt.on || shown.gemini.on || data?.proposals.some((b) => b.by !== "claude") ? "When proposals from Claude sessions wait" : "When proposals wait"}, Claude says so at the start</span>
                      </div>
                      <input id="review-notices" aria-describedby="review-notices-hint" type="checkbox" role="switch" checked={sent.notices ?? config.notices} onChange={(e) => void send("notices", e.target.checked, { notices: e.target.checked }, notices.run)} />
                    </div>
                  </div>
                </Section>
              )}
              <p className="dim small">{off ? `Sessions you have meanwhile wait for the next review.${claude ? " Claude deletes sessions after 30 days by default, so older ones can be missed." : ""}` : "Disabling stops the reviews and the notices. Your proposals, answers and setup stay."}</p>
            </>
          )}
        </div>
      </Pane>
    );
  }

  return (
    <Pane>
      <div className="details">
        {lost && <p className="warn-text">{view.problem ?? "Lydra can't read the settings."} No review runs until this is fixed. Fix the file. Lydra reads it again by itself.</p>}
        {!lost && (row === "claude" || row === "chatgpt" || row === "gemini") && <BrandDetails by={row} pick={shown[row]} last={on.length === 1 && on[0] === row} readOnly={older} error={act.error} signedIn={view.brands?.[row]?.signedIn ?? null} raised={troubles(view).some((x) => x.by === row && x.signedOut)} save={(next, patch) => void send(row, next, { [row]: patch })} refresh={actions.refresh} />}
        {!lost && row === "reads" && (
          <>
            <p>{both ? `A review looks for changes in these places. ${on.includes("claude") ? "Claude also looks at your agent files and Claude's memory notes, and may read other files in your home folder to check a finding. " : ""}${on.includes("chatgpt") ? "ChatGPT also looks at your Codex AGENTS.md, and reads only these places, your agent files and the project folders of its sessions. " : ""}${on.includes("gemini") ? "Gemini also looks at your GEMINI.md, your agent files and the folders under What it reads." : ""}`
              : on[0] === "chatgpt" ? "A review looks for changes in these places, your agent files and your Codex AGENTS.md. ChatGPT reads only these and the project folders of your sessions."
              : on[0] === "gemini" ? "A review looks for changes in these places, your agent files and your GEMINI.md."
              : "A review looks for changes in these places, your agent files and Claude's memory notes. To check a finding, Claude may read other files in your home folder."} {readsCode(config)} A review changes none of them.</p>
            {FOLDERS.map(([key, title, add]) => (
              <Folders key={key} title={title} add={add} rows={sent[key] ?? config.folders[key]} save={older ? undefined : (next) => send(key, next, { folders: { [key]: next } })}
                hint={key === "excludeRoots" ? `${readers} may still read these to check a finding.` : undefined} />
            ))}
          </>
        )}
        {row === "about" && <><AboutRetro config={shown} lost={lost} /><SetupWithAgent onAgents={onAgents} /></>}
      </div>
    </Pane>
  );
}

const lastText = (r: ReviewRun | undefined) =>
  r ? <span className="marks"><Plain>{whenText(r.startedAt)}</Plain><RunMark r={r} /></span> : "Not run yet";

/** Never enabled: what it does, the two daily limits and the folders, then Enable. */
export function FirstTime({ view, onAgents, ...actions }: ReviewActions & { view: ReviewView; onAgents: () => void }) {
  const config = view.data?.config ?? DEFAULT_CONFIG;
  const [calls, setCalls] = useState(String(config.limits.dailyCalls));
  const [proposals, setProposals] = useState(String(config.limits.dailyProposals));
  const [folders, setFolders] = useState(config.folders.workRoots);
  const [typed, setTyped] = useState(false);
  const act = useAct(actions);
  // Which commands are here: a brand without its command starts off. A failed read keeps both on.
  const [lists, setLists] = useState<ReviewModels | "failed" | null>(null);
  const look = () => api.review<ReviewModels>({ op: "models" }).then((l) => setLists(l ?? "failed"), () => setLists("failed"));
  useEffect(() => void look(), []);
  const [looking, setLooking] = useState(false);
  const lacks = !!lists && lists !== "failed" && BRANDS.some((by) => !lists[by].found || lists[by].signedIn === false);
  const [chosen, setChosen] = useState<Partial<Record<Reviewer, boolean>>>({});
  const found = (by: Reviewer) => !lists || lists === "failed" || lists[by].found;
  const isOn = (by: Reviewer) => found(by) && (chosen[by] ?? true);
  const shown: ReviewConfig = {
    ...config,
    claude: { ...config.claude, on: isOn("claude") },
    chatgpt: { ...config.chatgpt, on: isOn("chatgpt") },
    gemini: { ...config.gemini, on: isOn("gemini") },
  };
  const on = brandsOn(shown);
  const both = on.length > 1;
  const each = both ? `, ${named(on)} each` : "";
  const calls_ = both ? "Most calls" : `Most ${WHO[on[0] ?? "claude"].name} calls`;
  const ids = useId();
  const badCalls = range(config.ranges.dailyCalls)(calls), badProposals = range(config.ranges.dailyProposals)(proposals);
  const field = (label: string, name: string, value: string, change: (v: string) => void, bad: string | null) => (
    <Fact name={label}>
      <input className="num" type="number" aria-label={name} aria-invalid={!!bad || undefined} aria-describedby={bad ? `${ids}-${label}`.replace(/ /g, "-") : undefined} value={value} onChange={(e) => change(e.target.value)} />
      {bad && <span id={`${ids}-${label}`.replace(/ /g, "-")} className="result bad" role="alert">{bad}</span>}
    </Fact>
  );
  return (
    <Pane note={act.error ? <p className="hot-text" role="alert">{act.error}</p> : typed ? <p>Add or cancel the folder first.</p> : undefined}
      action={(
        <Btn kind="primary" busy={act.busy === "enable"} off={!lists || !on.length || !!badCalls || !!badProposals || typed}
          onClick={() => void act.run({ op: "enable", patch: { claude: { on: isOn("claude") }, chatgpt: { on: isOn("chatgpt") }, gemini: { on: isOn("gemini") }, limits: { dailyCalls: Number(calls), dailyProposals: Number(proposals) }, folders: { workRoots: folders } } }, "Retro enabled.")}>
          {view.state !== "missing" ? "Enable Retro" : act.busy === "enable" ? "Downloading…" : "Download and enable"}
        </Btn>
      )}>
      <div className="column">
        <div className="details">
          <p>Retro looks back at your sessions and learns from them. It finds what you had to correct or repeat, and suggests changes to your rules, skills and notes. The name is short for retrospect.</p>
          <p>It starts with the last 7 days, then reads each day's new sessions. Nothing runs until you enable it.</p>
          {view.state === "missing" && <p>Lydra downloads it first, about 25 MB.</p>}
          {view.problem && <p className="warn-text">{view.problem}</p>}
          <StepList />
          <Section title="Sessions to review">
            <div className="box">
              {BRANDS.map((by) => {
                const reviews = `${WHO[by].name} reviews them, on ${WHO[by].plan}.`;
                const why = !found(by) ? `${WHO[by].needs} Off for now.`
                  : lists && lists !== "failed" && lists[by].signedIn === false ? `The ${WHO[by].command} command is signed out. ${WHO[by].signIn}`
                  : !isOn(by) ? "Not read while this is off." : both ? reviews : `${reviews} One stays on.`;
                return (
                  <div key={by} className="row">
                    <div className="text">
                      <label htmlFor={`${ids}-${by}`}>{WHO[by].name} sessions</label>
                      <span id={`${ids}-${by}-why`} className="hint">{why}</span>
                    </div>
                    <input id={`${ids}-${by}`} type="checkbox" role="switch" aria-describedby={`${ids}-${by}-why`} checked={isOn(by)} disabled={!lists || !found(by) || (isOn(by) && !both)}
                      onChange={(e) => setChosen((c) => ({ ...c, [by]: e.target.checked }))} />
                  </div>
                );
              })}
            </div>
            {lacks && <div className="acts"><Btn busy={looking} onClick={() => { setLooking(true); void look().finally(() => setLooking(false)); }}>{looking ? "Checking…" : "Check again"}</Btn></div>}
          </Section>
          <Section title="Your daily limits">
            <div className="box facts">
              {field(`${calls_}${each}`, `${calls_} a day${each}`, calls, setCalls, badCalls)}
              {field(`Most new proposals${each}`, `Most new proposals a day${each}`, proposals, setProposals, badProposals)}
            </div>
          </Section>
          <FactList config={shown} first />
          <Folders title="Project folders (optional)" hint="Retro also looks for rules and notes to change in these folders." add="Add project folder…" rows={folders} save={async (next) => { setFolders(next); return null; }} onTyped={setTyped} />
          <SetupWithAgent onAgents={onAgents} />
        </div>
      </div>
    </Pane>
  );
}
