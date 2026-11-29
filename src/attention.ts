// The attention block, from local data only: the account's own reading, never a network call.
// The thresholds live in Rust: `alert` ("hot" from 85%) comes in the status. Nothing is decided here.
// An old reading is not a problem: an idle account's numbers are still right. The card shows its age instead.
import { fmtSpan } from "./format";
import type { AccountStatus, LimitRow } from "./types";

export type AttentionKind = "unresolved" | "out" | "nearly" | "task";

export interface AttentionItem {
  accountId: string;
  accountName: string;
  kind: AttentionKind;
  text: string;
}

function rowItem(r: LimitRow): { kind: AttentionKind; text: string } | null {
  if (r.pct >= 100) {
    const reset = r.leftMs != null ? ` · resets in ${fmtSpan(r.leftMs)}` : "";
    return { kind: "out", text: `${r.label} limit is used up${reset}` };
  }
  if (r.alert === "hot") return { kind: "nearly", text: `${r.label} limit is nearly used up · ${r.pct}%` };
  return null;
}

const ORDER: AttentionKind[] = ["unresolved", "out", "nearly", "task"];

export function attentionFor(a: AccountStatus): AttentionItem[] {
  const item = (kind: AttentionKind, text: string): AttentionItem => ({
    accountId: a.id,
    accountName: a.name,
    kind,
    text,
  });
  if (!a.resolved) return [item("unresolved", "Sign in to this account in Claude")];
  if (a.state !== "ok") return [];
  const out: AttentionItem[] = [];
  for (const r of a.limits) {
    const x = rowItem(r);
    if (x) out.push(item(x.kind, x.text));
  }
  return out.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind));
}

/** Every account's items, most urgent first (the sort keeps account order within a kind). */
export function attention(accounts: AccountStatus[]): AttentionItem[] {
  return accounts
    .flatMap((a) => attentionFor(a))
    .sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind));
}

/** The backend's task warnings, one item each. They name their accounts in the text, so `accountName` is empty. */
export const taskItems = (warnings: string[]): AttentionItem[] =>
  warnings.map((text) => ({ accountId: "", accountName: "", kind: "task", text }));
