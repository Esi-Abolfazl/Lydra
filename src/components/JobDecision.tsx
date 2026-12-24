// What Jobs and Needs You share when the owner decides on a job or a change: the version on screen is the version sent.
import { useState } from "react";
import type { HubJob } from "../types";

const version = (j: HubJob) => `${j.specHash}/${j.change?.hash ?? ""}`;

/**
 * The job as it was when its decision opened. A poll that brings another version marks it `stale`
 * and never swaps the text or the hash under the owner's click; `renew` takes the new one.
 */
export function useReviewed(j: HubJob, open: boolean) {
  const deciding = open && (j.job.state === "pending" || !!j.change);
  const [kept, setKept] = useState<HubJob | null>(deciding ? j : null);
  /** The version before the owner's own save, until the saved one arrives. */
  const [own, setOwn] = useState<string | null>(null);
  if (own !== null && version(j) !== own) {
    setOwn(null);
    setKept(deciding ? j : null);
  }
  if (deciding && !kept) setKept(j);
  if (!deciding && kept) setKept(null);
  const shown = deciding && kept ? kept : j;
  return {
    shown,
    stale: version(shown) !== version(j),
    renew: () => setKept(j),
    /** The owner saved an edit of `j`: the version that follows is theirs, so it is taken without the notice. */
    saved: () => setOwn(version(j)),
    saving: own !== null,
  };
}

export function Stale({ onShow }: { onShow: (button: HTMLElement) => void }) {
  return (
    <div className="stale" role="alert">
      <p>This request changed while it was open.</p>
      <button type="button" className="btn" onClick={(e) => onShow(e.currentTarget)}>Show new version</button>
    </div>
  );
}
