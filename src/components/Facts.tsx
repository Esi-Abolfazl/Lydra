// Parts the details views share: fact rows in one box, an agent's claims, a command and a run's output.
import type { ReactNode } from "react";
import { claimText } from "../hub";
import type { Origin } from "../types";
import { CmdText } from "./CmdText";

export const Fact = ({ name, children, mono }: { name: string; children: ReactNode; mono?: boolean }) => (
  <div className="fact">
    <span className="fact-name">{name}</span>
    <span className={`fact-value${mono ? " mono" : ""}`}><span>{children}</span></span>
  </div>
);

export function Claims({ o }: { o: Origin | null | undefined }) {
  const claims: [string, string | undefined][] = [["Reported model", o?.model], ["Reported folder", o?.cwd], ["Reported session", o?.session], ["Reported client", o?.client]];
  return (
    <>
      {claims.map(([k, v]) => v && (
        <Fact key={k} name={k} mono={k !== "Reported model"}><CmdText text={claimText(v)} /></Fact>
      ))}
    </>
  );
}

/** `text` is already escaped. */
export const Command = ({ text }: { text: string }) => (
  <section aria-label="Command">
    <h3>Command</h3>
    <div className="box"><p className="mono cmd"><CmdText text={text} /></p></div>
  </section>
);

export const OutputBox = ({ lines }: { lines: { text: string; err: boolean }[] }) => (
  <div className="run-box mono">{lines.map((l, i) => <span key={i} dir="auto" className={l.err ? "hot-text" : undefined}>{l.text}</span>)}</div>
);
