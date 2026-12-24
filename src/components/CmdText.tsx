// Text the owner decides on, already escaped by `cmdText`.
import { useMemo } from "react";
import { changedWords } from "../hub";

/** Each run of letters or of digits outside ASCII stands alone, so no right-to-left script moves what is around it. */
const FOREIGN = /((?:(?![A-Za-z])[\p{L}\p{M}])+|(?:(?!\d)\p{N})+)/u;
const runs = (w: string) => (FOREIGN.test(w) ? w.split(FOREIGN).map((r, i) => (i % 2 ? <bdi key={i}>{r}</bdi> : r)) : w);

/**
 * Each word stands alone left to right, so right-to-left words keep their order and a word breaks only when it is
 * wider than the box. With `against`, the words that differ from it are marked.
 */
export function CmdText({ text, against }: { text: string; against?: string }) {
  // Runs of spaces are words of the comparison too: a doubled space is a change.
  const [parts, marked] = useMemo(() => {
    const words = text.split(/( +)/);
    return [words, against === undefined ? null : changedWords(words, against.split(/( +)/))];
  }, [text, against]);
  return (
    <>
      {parts.map((w, i) =>
        w === "" ? null
        : w[0] === " " ? (marked?.[i] && w !== " " ? <span key={i} className="changed">{w}</span> : w)
        : <bdi key={i} dir="ltr" className={marked?.[i] ? "w changed" : "w"}>{runs(w)}</bdi>)}
    </>
  );
}
