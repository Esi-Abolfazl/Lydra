// Leaving a changed form asks first. Forms report only whether they changed, never their values.
import { useEffect, useId, useRef, type RefObject } from "react";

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

interface ConfirmProps {
  title: string;
  body: string;
  /** The safe way out: it takes the focus, and Escape means it. */
  keep: string;
  /** Absent when there is nothing to do: the safe button is the only one. */
  act?: string;
  onKeep: () => void;
  /** Gets the dialog: `close()` on it puts the focus back where it was. */
  onAct?: (dialog: HTMLDialogElement | null) => void;
}

/** The one question dialog. */
export function ConfirmDialog({ title, body, keep, act, onKeep, onAct }: ConfirmProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => ref.current?.showModal?.(), []);
  return (
    // Escape stays here: an open menu listens on the document and would take it.
    <dialog ref={ref} className="discard" aria-labelledby={id} onClose={onKeep} onKeyDown={(e) => e.key === "Escape" && e.stopPropagation()}>
      <h2 id={id}>{title}</h2>
      <p>{body}</p>
      <div className="acts end">
        <button type="button" className="btn" autoFocus onClick={() => (ref.current?.close ? ref.current.close() : onKeep())}>{keep}</button>
        {act && <button type="button" className="btn danger" onClick={() => onAct?.(ref.current)}>{act}</button>}
      </div>
    </dialog>
  );
}

export function DiscardDialog({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  return <ConfirmDialog title="Discard your changes?" body="What you typed here is not saved." keep="Keep editing" act="Discard" onKeep={onKeep} onAct={onDiscard} />;
}
