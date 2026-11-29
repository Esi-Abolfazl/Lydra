/** "5m", "1h 29m", "2d 3h": the launcher's fmtSpan. */
export function fmtSpan(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`;
  return h % 24 === 0 ? `${Math.floor(h / 24)}d` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** The reading's age, the one place it is formatted: "Updated just now", "Updated 5 min ago", "3 h ago", "2 d ago". */
export function updatedText(atMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - atMs) / 1000));
  if (s < 60) return "Updated just now";
  if (s < 3600) return `Updated ${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `Updated ${Math.floor(s / 3600)} h ago`;
  return `Updated ${Math.floor(s / 86400)} d ago`;
}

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
