/** "5m", "1h 29m", "2d 3h": the launcher's fmtSpan. */
/** usage-band's bar color, ported from hooks/pills.ts:236-254 (format.test.ts holds values from the original). */
const GREY = "#9a988f";
const STOPS: [number, [number, number, number]][] = [
  [60, [0xf5, 0xb5, 0x44]],
  [72.5, [0xf2, 0x80, 0x3a]],
  [85, [0xe8, 0x48, 0x3f]],
];
const hex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
export function meterColor(pct: number): string {
  let [at, rgb] = STOPS[0];
  if (pct < at) return GREY;
  for (const [next, to] of STOPS.slice(1)) {
    if (pct < next) {
      const t = (pct - at) / (next - at);
      return hex(rgb.map((v, i) => v + (to[i] - v) * t));
    }
    [at, rgb] = [next, to];
  }
  return hex(rgb);
}

export function fmtSpan(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`;
  return h % 24 === 0 ? `${Math.floor(h / 24)}d` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** An age, the one place it is formatted: "just now", "5 min ago", "3 h ago", "2 d ago". */
function ageText(atMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - atMs) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const updatedText = (atMs: number, nowMs: number) => `Updated ${ageText(atMs, nowMs)}`;

/** A reading older than this shows its age on the collapsed row too. Fresher ones show it only in the details. */
export const OLD_READING_MS = 3_600_000;

/** The label rule of usage-band and the Rust side: at most 16 UTF-16 units, no ":" or ",", no control character. */
export function labelOk(label: string): boolean {
  // eslint-disable-next-line no-control-regex
  return label.length <= 16 && !/[:,\u0000-\u001f]/.test(label);
}

export const PALETTE: ReadonlyArray<readonly [string, string]> = [
  ["blue", "#2563eb"],
  ["green", "#16a34a"],
  ["orange", "#ea580c"],
  ["red", "#dc2626"],
  ["purple", "#9333ea"],
  ["pink", "#db2777"],
  ["teal", "#0d9488"],
  ["yellow", "#ca8a04"],
  ["gray", "#6b7280"],
];
