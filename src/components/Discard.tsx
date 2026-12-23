// Leaving a changed form asks first. Forms report only whether they changed, never their values.
import { useEffect, useRef, type RefObject } from "react";

/** The root element of each changed form. */
const changed = new Set<RefObject<Element | null>>();
let passing = false;

/** Put the returned ref on the form's root: Escape asks only for the form it closes. */
export function useDirty<T extends Element = HTMLFormElement>(on: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!on) return;
    changed.add(ref);
    return () => void changed.delete(ref);
  }, [on]);
  return ref;
}

/** Whether any form is changed, or with `within` the form that holds it. */
export const isDirty = (within?: Node) =>
  !passing && (within ? [...changed].some((r) => r.current?.contains(within)) : changed.size > 0);

/** Leaves without asking: after a save, a Cancel press or a confirmed discard. */
export function passDirty(leave: () => void) {
  passing = true;
  try {
    leave();
  } finally {
    passing = false;
  }
}

export function DiscardDialog({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal?.(), []);
  return (
    // Escape stays here: an open menu listens on the document and would take it.
    <dialog ref={ref} className="discard" aria-labelledby="discard-h" onClose={onKeep} onKeyDown={(e) => e.key === "Escape" && e.stopPropagation()}>
      <h2 id="discard-h">Discard your changes?</h2>
      <p>What you typed here is not saved.</p>
      <div className="acts end">
        <button type="button" className="btn" autoFocus onClick={() => ref.current?.close()}>Keep editing</button>
        <button type="button" className="btn danger" onClick={onDiscard}>Discard</button>
      </div>
    </dialog>
  );
}
