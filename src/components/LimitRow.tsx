import { fmtSpan, meterColor } from "../format";
import type { LimitRow as Row, Split } from "../types";

const isModelRow = (kind: string) => kind !== "five_hour" && kind !== "seven_day";
/** usage-band's color by percent; a per-model row (Fable) keeps its own shade below 60% (owner, 2026-11-29). */
const fillColor = (row: Row) => (isModelRow(row.kind) && row.pct < 60 ? "var(--sfab)" : meterColor(row.pct));
export const pctClass = (row: Row) => row.alert ?? "";

export function splitText(s: Split): string {
  const shares = s.shares.map((x) => `${x.label} ${x.pct}%`);
  return `${shares.join(", ")} and other models ${s.restPct}%.`;
}

/** One continuous fill. A per-model share is hatched inside it, never a separate segment. `thin` is the row's mini meter. */
export function Meter({ row, split = null, thin = false }: { row: Row; split?: Split | null; thin?: boolean }) {
  const fill = Math.min(100, Math.max(0, row.pct));
  const shared = split ? split.shares.reduce((n, s) => n + s.pct, 0) : 0;
  const hatch = fill > 0 ? Math.min(100, (shared / fill) * 100) : 0;
  const reset = row.leftMs != null ? `, resets in ${fmtSpan(row.leftMs)}` : "";
  return (
    <div
      className={`meter${thin ? " thin" : ""}${isModelRow(row.kind) ? " sfab" : ""}`}
      role={thin ? undefined : "meter"}
      aria-label={thin ? undefined : row.label}
      aria-valuemin={thin ? undefined : 0}
      aria-valuemax={thin ? undefined : 100}
      aria-valuenow={thin ? undefined : fill}
      aria-valuetext={thin ? undefined : `${row.pct}% used${reset}`}
    >
      <div className="track">
        <div className="fill" data-testid="fill" style={{ width: `${fill}%`, background: fillColor(row) }}>
          {split && <div className="hatch" data-testid="hatch" style={{ width: `${hatch}%` }} />}
        </div>
      </div>
      {!thin && row.mark != null && <span className="tick" data-testid="tick" style={{ left: `${row.mark}%` }} />}
    </div>
  );
}

export default function LimitRow({ row, split }: { row: Row; split: Split | null }) {
  return (
    <div data-testid={`limit-${row.kind}`} className="limit">
      <span className="label">{row.label}</span>
      <Meter row={row} split={split} />
      <span className={`pct ${pctClass(row)}`}>{row.pct}%</span>
      {row.leftMs != null && <span className="sub">Resets in {fmtSpan(row.leftMs)}</span>}
      {row.fullInMs != null && <span className="sub pace">Full in ~{fmtSpan(row.fullInMs)}, before the reset.</span>}
      {split && (
        <span className="sub split">
          <span className="swatch-mini" style={{ background: fillColor(row) }} aria-hidden="true">
            <span className="hatch" />
          </span>
          {splitText(split)}
        </span>
      )}
    </div>
  );
}
