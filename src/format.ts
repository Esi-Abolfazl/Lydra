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
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
  return h % 24 === 0 ? `${Math.floor(h / 24)} d` : `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** An age, the one place it is formatted: "just now", "5 min ago", "3 h ago", "2 d ago". */
export function ageText(atMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - atMs) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** How long a run took: "86 s", "4 min", "1 h 29 min". */
export function ranText(secs: number): string {
  if (secs <= 90) return `${secs} s`;
  const m = Math.round(secs / 60);
  if (m <= 90) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

export const updatedText =(atMs: number, nowMs: number) => `Updated ${ageText(atMs, nowMs)}`;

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

/** White or near-black text, whichever has more contrast on the `#rrggbb` background (WCAG relative luminance). */
export function textOn(bg: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(bg.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const dark = "#1d1d1f";
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.0623 ? "#ffffff" : dark;
}

/** Sync groups compare by trimmed lowercase name, like the backend's `group_key`. */
export const groupKey = (g: string) => g.trim().toLowerCase();

/** The name the UI shows for an account: its label, else its name. */
export const shownName = (a: { label: string; name: string }) => (a.label === "" ? a.name : a.label);

/** "A", "A and B", "A, B and C". */
export const joinNames = (n: string[]) => (n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`);

/** The first grapheme of a name: one user-perceived character, not half of an emoji. */
export function firstGrapheme(s: string): string {
  const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)[Symbol.iterator]().next();
  return seg.done ? "" : seg.value.segment;
}

/** Wraps a right-to-left name in isolate marks, so it cannot reorder the sentence around it. */
export const isolate = (s: string) => (/[\u0590-\u08ff\ufb1d-\ufefc]/.test(s) ? `\u2068${s}\u2069` : s);

/** Nobody sees the window. A focused one counts as seen, in case a system never reports "visible" again. */
export const isHidden = () => document.visibilityState === "hidden" && !document.hasFocus();
