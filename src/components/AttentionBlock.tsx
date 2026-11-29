import type { AttentionItem } from "../attention";

export default function AttentionBlock({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) return null;
  return (
    <section className="attention" role="region" aria-label="Needs attention">
      <h2>Needs attention</h2>
      <ul>
        {items.map((i) => (
          <li key={`${i.accountId}:${i.kind}:${i.text}`} className={i.kind}>
            {i.accountName && <span className="who">{i.accountName}</span>}
            <span>{i.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
