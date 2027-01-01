// An account's problems, from local data only: the account's own reading, never a network call.
// The thresholds live in Rust: `alert` ("hot" from 85%) comes in the status. Nothing is decided here.
// An old reading is not a problem: an idle account's numbers are still right. The row shows its age instead.
// The text is the account row's status line, so it stays short.
import { fmtSpan } from "./format";
import type { AccountStatus, LimitRow } from "./types";

export type AttentionKind = "unresolved" | "shared" | "out" | "nearly";

export interface AttentionItem {
  kind: AttentionKind;
  text: string;
}

function rowItem(r: LimitRow): { kind: AttentionKind; text: string } | null {
  if (r.pct >= 100) {
    const reset = r.leftMs != null ? ` · resets in ${fmtSpan(r.leftMs)}` : "";
    return { kind: "out", text: `${r.label} used up${reset}` };
  }
  if (r.alert === "hot") {
    const reset = r.leftMs != null ? ` · resets in ${fmtSpan(r.leftMs)}` : "";
    return { kind: "nearly", text: `${r.label} at ${r.pct}%${reset}` };
  }
  return null;
}

const ORDER: AttentionKind[] = ["unresolved", "shared", "out", "nearly"];

export function attentionFor(a: AccountStatus): AttentionItem[] {
  const item = (kind: AttentionKind, text: string): AttentionItem => ({ kind, text });
  if (!a.resolved) {
    const label = a.kind === "gemini" ? "Gemini CLI" : a.kind === "antigravity" ? "Antigravity" : "Claude";
    return [item("unresolved", `Sign in to this account in ${label}`)];
  }
  const out = a.sameLogin ? [item("shared", `Same login as ${a.sameLogin}`)] : [];
  if (a.state !== "ok") return out;
  for (const r of a.limits) {
    const x = rowItem(r);
    if (x) out.push(item(x.kind, x.text));
  }
  return out.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind));
}
