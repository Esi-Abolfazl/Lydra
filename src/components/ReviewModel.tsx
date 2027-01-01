// The Setup tab's row of one brand: whether its sessions are reviewed, with which model and effort.
import { useCallback, useEffect, useState } from "react";
import * as api from "../api";
import { thisComputer } from "../system";
import type { ReviewBrand, ReviewEffort, ReviewModels, ReviewPick, Reviewer } from "../types";
import { Btn, Section } from "./ReviewParts";
import { modelName, WHO } from "./reviewText";

export const LAST_ON = "Keep one of them on, or disable Retro.";
import { Callout } from "./Views";

const EFFORTS: [ReviewEffort, string][] = [["low", "Low"], ["medium", "Medium"], ["high", "High"]];

export function BrandDetails({ by, pick, last, readOnly, error: refused, signedIn, raised, save, refresh }: {
  by: Reviewer;
  pick: ReviewBrand;
  /** The only brand that is on: it cannot be turned off. */
  last: boolean;
  readOnly: boolean;
  signedIn: boolean | null;
  /** Why the last change was not saved. */
  error: string | null;
  /** The sign-out holds reviews back, so it is told loudly. */
  raised: boolean;
  /** `next` shows at once; `patch` is what gets written. */
  save: (next: ReviewBrand, patch: Partial<ReviewBrand>) => void;
  refresh: () => Promise<unknown>;
}) {
  const [lists, setLists] = useState<ReviewModels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLists(null);
    setError(null);
    try {
      setLists(await api.review<ReviewModels>({ op: "models" }));
    } catch (e) {
      setError(String(e));
    }
  }, []);
  useEffect(() => void load(), [load]);
  const retry = <Btn onClick={() => void Promise.all([load(), refresh()])}>Try again</Btn>;

  const list = lists?.[by];
  const sol = lists?.chatgpt.sol ?? null;
  const missing = list?.found === false;
  const signedOut = !missing && (signedIn === false || list?.signedIn === false);
  // Without codex or a sign-in there is no list, so it says nothing about the plan.
  const asked = !!lists && lists.chatgpt.found && lists.chatgpt.signedIn !== false;
  const read = asked && lists.chatgpt.models.length > 0;
  const unread = by === "chatgpt" && asked && !read;
  const noSol = read && !sol;
  // A brand without its command stays off.
  const stuck = pick.on ? last : missing;

  const effortsOf = (id: string) => list?.models.find((m) => m.id === (by === "chatgpt" && id === "sol" ? sol : id))?.efforts;
  const options: { id: string; name: string; off?: boolean }[] = !list ? []
    : by !== "chatgpt" ? list.models
    : [{ id: "sol", name: noSol ? "Sol (not on your plan)" : "Sol (newest)", off: noSol }, ...list.models.filter((m) => m.id !== "sol")];
  // The saved one is always there to show, offered or not.
  // A full Claude name is as good as an alias.
  if (!options.some((o) => o.id === pick.model))
    options.push({ id: pick.model, name: by === "chatgpt" && read ? `${modelName(by, pick.model)} (not on your plan)` : pick.model === "sol" ? "Sol (newest)" : modelName(by, pick.model) });
  const efforts = effortsOf(pick.model);

  const choose = (change: Partial<ReviewPick>) => {
    const next = { ...pick, ...change };
    // A model without the saved effort gets one it has.
    const has = effortsOf(next.model);
    if (has?.length && !has.includes(next.effort)) next.effort = has.includes("medium") ? "medium" : has[0];
    save(next, { model: next.model, effort: next.effort });
  };

  return (
    <>
      <Section title="Reviews">
        {signedOut && (raised ? <Callout hot acts={retry}>The {WHO[by].command} command on {thisComputer} is signed out. {WHO[by].signIn} Lydra never sees your sign-in.</Callout> : (
          <>
            <p className="dim small">The {WHO[by].command} command on {thisComputer} is signed out. {WHO[by].signIn} Lydra never sees your sign-in.</p>
            <div className="acts">{retry}</div>
          </>
        ))}
        {missing && pick.on && <Callout hot acts={retry}>{WHO[by].needs} Install it, then try again.</Callout>}
        <div className="box">
          <div className="row">
            <div className="text">
              <label htmlFor="review-on">Review {WHO[by].name} sessions</label>
              {pick.on && last && <span id="review-on-why" className="hint">{LAST_ON}</span>}
            </div>
            <input id="review-on" type="checkbox" role="switch" checked={pick.on} disabled={readOnly || stuck} aria-describedby={pick.on && last ? "review-on-why" : undefined}
              onChange={(e) => save({ ...pick, on: e.target.checked }, { on: e.target.checked })} />
          </div>
        </div>
        {refused && <p className="hot-text" role="alert">{refused}</p>}
        <p className="dim small">Sessions from while it was off are reviewed when you turn it on again.</p>
        {missing && !pick.on && (
          <>
            <p className="dim small">{WHO[by].needs} Install it, then try again.</p>
            <div className="acts">{retry}</div>
          </>
        )}
        <p className="dim small">{WHO[by].reads}</p>
      </Section>
      <Section title="Model">
        {by === "chatgpt" && pick.model === "sol" && noSol && (
          <Callout>Sol isn't on your ChatGPT plan. OpenAI offers it on Plus and higher. ChatGPT reviews wait until you choose another model.</Callout>
        )}
        <div className="box">
          <div className="row">
            <label className="text" htmlFor="review-model">Model</label>
            <select id="review-model" value={pick.model} disabled={readOnly || !list} onChange={(e) => choose({ model: e.target.value })}>
              {options.map((o) => <option key={o.id} value={o.id} disabled={o.off && o.id !== pick.model}>{o.name}</option>)}
            </select>
          </div>
          <div className="row">
            <label className="text" htmlFor="review-effort">Effort</label>
            <select id="review-effort" value={pick.effort} disabled={readOnly || !list} onChange={(e) => choose({ effort: e.target.value as ReviewEffort })}>
              {EFFORTS.filter(([id]) => id === pick.effort || !efforts || efforts.includes(id)).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </div>
        </div>
        <p className="dim small">Apply uses this model too. The default is {by === "claude" ? "Opus" : by === "gemini" ? "Pro" : "Sol"} with medium effort.</p>
        {unread && (
          <>
            <p className="hot-text" role="alert">Lydra could not read ChatGPT's models. Try again.</p>
            <div className="acts">{retry}</div>
          </>
        )}
        {error && (
          <>
            <p className="hot-text" role="alert">{error}</p>
            <div className="acts">{retry}</div>
          </>
        )}
      </Section>
    </>
  );
}
