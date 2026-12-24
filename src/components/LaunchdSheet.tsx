// "Choose launchd jobs": a dialog sheet. Each tick is saved at once, one after another.
import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import { claimText } from "../hub";
import type { HubData } from "../useHub";

/** It stays mounted while closed: a save that still runs keeps its queue, and a later tick builds on it. */
export default function LaunchdSheet({ open, d, onRead, onClose }: { open: boolean; d: HubData; onRead: () => Promise<void>; /** `added`: the labels this opening added to Jobs, in the order they were ticked. */ onClose: (added: string[]) => void }) {
  const added = useRef<string[]>([]);
  /** What Jobs held before this opening's first tick. */
  const before = useRef<Set<string>>(new Set());
  const ref = useRef<HTMLDialogElement>(null);
  /** Ticks on screen that are not yet what was read. */
  const [local, setLocal] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [filter, setFilter] = useState("");
  /** What the hub holds, as far as this sheet knows: each save adds its one change to it. */
  const saved = useRef<Set<string> | null>(null);
  const queue = useRef(Promise.resolve());
  /** The last tick of each label, so an older failed save does not take back a newer one. */
  const newest = useRef<Record<string, number>>({});
  /** A read asked for by this opening has answered, well or not. Until a good one, no tick is sent. */
  const [fresh, setFresh] = useState(false);
  const ready = fresh && !d.adoptedError;
  useEffect(() => {
    if (!open) return;
    // With nothing left to save, what the hub holds is read again. A failure not yet seen stays.
    if (!pending) {
      saved.current = null;
      setLocal({});
    }
    added.current = [];
    before.current = new Set(d.adopted?.items.map((a) => a.label));
    ref.current?.showModal?.();
    let on = true;
    void onRead().then(() => { if (on) setFresh(true); });
    return () => {
      on = false;
      setFresh(false);
    };
  }, [open]);
  // The ticks were off when the sheet opened: the first one takes the focus from Done once they work.
  useEffect(() => {
    if (ready && document.activeElement?.matches(".sheet .btn.primary")) ref.current?.querySelector<HTMLElement>("input")?.focus();
  }, [ready]);
  if (!open) return null;
  const closed = () => {
    setError(null);
    setFilter("");
    onClose(added.current);
  };

  const read = d.adopted?.items.map((a) => a.label) ?? [];
  const usable = new Set(d.adopted?.candidates);
  // A picked job whose plist is gone is no candidate, but it needs a row to be unticked.
  const labels = [...new Set([...usable, ...read, ...Object.keys(local)])].sort();
  const ticked = (l: string) => local[l] ?? read.includes(l);
  const needle = filter.trim().toLowerCase();
  const shown = labels.filter((l) => l.toLowerCase().includes(needle));

  const toggle = (label: string, on: boolean) => {
    if (!ready) return;
    saved.current ??= new Set(read);
    // A failure stays until the next tick made with nothing still saving.
    if (!pending) setError(null);
    const n = (newest.current[label] = (newest.current[label] ?? 0) + 1);
    setLocal((o) => ({ ...o, [label]: on }));
    setPending((p) => p + 1);
    queue.current = queue.current.then(async () => {
      const next = new Set(saved.current);
      if (on) next.add(label);
      else next.delete(label);
      try {
        await api.hubSetAdopted([...next].sort());
        saved.current = next;
        added.current = added.current.filter((l) => l !== label);
        if (on && !before.current.has(label)) added.current.push(label);
      } catch (e) {
        setError(`Could not save ${claimText(label)}: ${e}`);
        if (newest.current[label] === n) setLocal((o) => ({ ...o, [label]: saved.current!.has(label) }));
      }
      await onRead();
      setPending((p) => p - 1);
    });
  };

  return (
    // Escape stays here: the window would take it as Back. While a save runs the sheet stays, so its failure is seen.
    <dialog ref={ref} className="discard sheet" aria-labelledby="launchd-h" onClose={closed}
      onCancel={(e) => { if (pending) e.preventDefault(); }}
      onKeyDown={(e) => { if (e.key !== "Escape") return; e.stopPropagation(); if (pending) e.preventDefault(); }}>
      <h2 id="launchd-h">Choose launchd jobs</h2>
      <p>Lydra can start and stop them. It never edits, loads or removes them.</p>
      {labels.length > 10 && <input type="search" aria-label="Filter launchd jobs" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      {/* Outside the list, which scrolls: the button is never cut. */}
      {fresh && d.adoptedError ? (
        <div>
          <p className="error" role="alert">Could not read launchd jobs: {d.adoptedError}</p>
          <button type="button" className="btn" onClick={() => void onRead()}>Try again</button>
        </div>
      ) : !fresh && <p className="empty">Loading launchd jobs…</p>}
      <div className="sheet-list">
        {!d.adopted ? null
          : labels.length === 0 ? <p className="empty">No launchd jobs in ~/Library/LaunchAgents.</p>
          : shown.length === 0 ? <p className="empty">Nothing matches “{filter.trim()}”.</p>
          : shown.map((l) => (
            <label key={l} className="check-row">
              <input type="checkbox" checked={ticked(l)} disabled={!ready} onChange={(e) => toggle(l, e.target.checked)} />
              <span>
                <span className="mono">{claimText(l)}</span>
                {!usable.has(l) && <span className="warn-text small-line">Its launchd file is missing or broken. Clear the box to remove it from Jobs.</span>}
              </span>
            </label>
          ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="acts end">
        <button type="button" className="btn primary" aria-disabled={pending > 0 || undefined} data-busy={pending > 0 || undefined} onClick={() => { if (pending) return; if (ref.current?.close) ref.current.close(); else closed(); }}>
          {pending ? "Saving…" : "Done"}
        </button>
      </div>
    </dialog>
  );
}
