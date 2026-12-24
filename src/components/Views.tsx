// The views a list shows when it has no rows: a warning box, empty, loading and error.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { WarnIcon } from "./icons";

export function Callout({ children, acts, hot }: { children: ReactNode; acts?: ReactNode; hot?: boolean }) {
  return (
    <div className={`callout${hot ? " hot" : ""}`} role={hot ? "alert" : undefined}>
      <WarnIcon />
      <div className="body">
        <p>{children}</p>
        {acts && <div className="acts">{acts}</div>}
      </div>
    </div>
  );
}

export function Failed({ children, retry }: { children: ReactNode; retry: () => void }) {
  return <Callout hot acts={<button type="button" className="btn" onClick={retry}>Try again</button>}>{children}</Callout>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      {/* Focusable so focus has somewhere to go when the last item leaves. */}
      <p className="title" tabIndex={-1}>{title}</p>
      {children}
    </div>
  );
}

/** Skeleton rows, and a line of text once the wait passes 3 s. */
export function Loading({ label, rows = 3, rowHeight }: { label: string; rows?: number; rowHeight?: number }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, []);
  return (
    <>
      <ul className="a-list" role="list" aria-busy="true" aria-label={label}>
        {Array.from({ length: rows }, (_, i) => <li key={i} className="a-item skeleton" style={{ height: rowHeight }} />)}
      </ul>
      {slow && <p className="empty" role="status">{label}…</p>}
    </>
  );
}

/** The focus is in `root`, or nowhere: a confirm that closes may move it. Ask before the confirm leaves. */
export const holdsFocus = (root: Element | null) => {
  const el = document.activeElement;
  return !el || el === document.body || !!root?.contains(el);
};

/** False once the component is gone: an action that ends then reports somewhere else. */
export function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  return mounted;
}

/** Whether the details that hold this part are on screen: in one column they stay mounted behind the list. */
export function useShown() {
  const mounted = useMounted();
  return useMemo(() => ({
    get current() {
      return mounted.current && document.querySelector(".pane-details")?.checkVisibility?.() !== false;
    },
  }), []);
}
