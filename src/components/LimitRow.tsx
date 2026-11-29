import { fmtSpan } from "../format";
import type { LimitRow as Row, Split } from "../types";

const KIND_CLASS = (kind: string) => (kind === "five_hour" ? "s5h" : kind === "seven_day" ? "s7d" : "sfab");

export function splitText(s: Split): string {
  const shares = s.shares.map((x) => `${x.label} ${x.pct}%`);
  return `${shares.join(", ")} and other models ${s.restPct}%.`;
}

/** One continuous fill. A per-model share is hatched inside it, never a separate segment. */
function Meter({ row, split }: { row: Row; split: Split | null }) {
  const fill = Math.min(100, Math.max(0, row.pct));
  const shared = split ? split.shares.reduce((n, s) => n + s.pct, 0) : 0;
  const hatch = fill > 0 ? Math.min(100, (shared / fill) * 100) : 0;
  return (
    <div className={`meter ${KIND_CLASS(row.kind)} ${row.alert ?? ""}`}>
      <div className="track">
        <div className="fill" style={{ width: `${fill}%` }}>
          {split && <div className="hatch" data-testid="hatch" style={{ width: `${hatch}%` }} />}
        </div>
      </div>
      {row.mark != null && <span className="tick" data-testid="tick" style={{ left: `${row.mark}%` }} />}
    </div>
  );
}

export default function LimitRow({ row, split }: { row: Row; split: Split | null }) {
  return (
    <div data-testid={`limit-${row.kind}`} className="limit-wrap" style={{ display: "contents" }}>
      <div className="limit">
        <span className="label">{row.label}</span>
        <Meter row={row} split={split} />
        <span className={`pct ${row.alert ?? ""}`}>{row.pct}%</span>
        <span className="reset">{row.leftMs != null ? `resets in ${fmtSpan(row.leftMs)}` : ""}</span>
      </div>
      {split && (
        <div className="note">
          <span className={`swatch-mini ${KIND_CLASS(row.kind)} ${row.alert ?? ""}`}>
            <span className="hatch" style={{ width: "100%" }} />
          </span>
          {splitText(split)}
        </div>
      )}
      {row.fullInMs != null && <div className="pace">Full in ~{fmtSpan(row.fullInMs)}, before the reset.</div>}
    </div>
  );
}
