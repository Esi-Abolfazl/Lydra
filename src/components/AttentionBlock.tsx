import { WarnIcon } from "./icons";

/** Problems that span accounts (the backend's task warnings). An account's own problem lives on its row. */
export default function AttentionBlock({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return (
    <section className="attention" role="region" aria-label="Needs attention">
      {warnings.map((w) => (
        <p key={w} className="callout">
          <WarnIcon />
          <span>{w}</span>
        </p>
      ))}
    </section>
  );
}
