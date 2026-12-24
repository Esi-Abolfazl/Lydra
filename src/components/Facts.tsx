// Parts the details views share: fact rows in one box, an agent's claims, a command and a run's output.
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronRightIcon } from "./icons";
import { claimText } from "../hub";
import type { Origin } from "../types";
import { CmdText } from "./CmdText";

/** A link that leaves the place it stands in: it has the chevron. A toggle that stays has none. */
export const PlaceLink = ({ children, className = "", ...rest }: ComponentProps<"button">) => (
  <button type="button" className={`show-in ${className}`} {...rest}>
    {children}
    <ChevronRightIcon />
  </button>
);

export const Fact =({ name, children, mono }: { name: string; children: ReactNode; mono?: boolean }) => (
  <div className="fact">
    <span className="fact-name">{name}</span>
    <span className={`fact-value${mono ? " mono" : ""}`}><span>{children}</span></span>
  </div>
);

/** What the agent reported about itself, by the name of its row. */
export const claimsOf = (o: Origin | null | undefined): [string, string | undefined][] =>
  [["Reported model", o?.model], ["Reported folder", o?.cwd], ["Reported session", o?.session], ["Reported client", o?.client]];

export function Claims({ o }: { o: Origin | null | undefined }) {
  const claims = claimsOf(o);
  return (
    <>
      {claims.map(([k, v]) => v && (
        <Fact key={k} name={k} mono={k !== "Reported model"}><CmdText text={claimText(v)} /></Fact>
      ))}
    </>
  );
}

/** Shows `lines` lines of its content, and "Show all" while there is more. */
export function Fold({ lines, all = "Show all", children }: { lines: number; all?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => { if (el.classList.contains("folded") && el.clientHeight) setMore(el.scrollHeight > el.clientHeight + 1); };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  });
  return (
    <>
      <div ref={box} className={open ? undefined : "folded"} style={open ? undefined : { maxHeight: `${lines}lh` }}>{children}</div>
      {(more || open) && <button type="button" className="show-in" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : all}</button>}
    </>
  );
}

/** `text` is already escaped. `fold`: only for a command nobody is deciding on. */
export const Command = ({ text, fold }: { text: string; fold?: boolean }) => {
  const body = <p className="mono cmd"><CmdText text={text} /></p>;
  return (
    <section aria-label="Command">
      <h3>Command</h3>
      <div className="box">{fold ? <div><Fold lines={6}>{body}</Fold></div> : body}</div>
    </section>
  );
};

export const OutputBox = ({ lines }: { lines: { text: string; err: boolean }[] }) => (
  <div className="run-box mono">
    {lines.map((l, i) => <span key={i} dir="auto" className={l.err ? "err" : undefined}>{l.err && !lines[i - 1]?.err && <span className="sr-only">Error output: </span>}{l.text}</span>)}
  </div>
);
