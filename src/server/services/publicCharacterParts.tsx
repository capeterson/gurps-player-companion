/** Building blocks shared by the sections of the public sheet. */
import { type ReactNode, createContext, useContext } from 'react';
import { formatEquipmentNumber } from '../../shared/format/number.ts';

export const MarkdownContext = createContext<ReadonlyMap<string, string>>(new Map());

/** Sanitized Markdown, prepared before rendering; a `<div>` because it may hold blocks. */
export function Md({ source }: { source: string | null | undefined }) {
  const html = useContext(MarkdownContext).get(source ?? '');
  if (!html) return null;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: Output of the shared sanitizing Markdown pipeline, which escapes raw HTML and strips unsafe URLs.
  return <div className="prose" dangerouslySetInnerHTML={{ __html: html }} />;
}

export type Value = string | number | null | undefined | false;
export type Fact = readonly [label: string, value: Value];

export const present = (value: Value): value is string | number =>
  value != null && value !== '' && value !== false;

/** `standingText` puts what situations would make of a value after it, past a semicolon. */
export function standingParts(value: string): [string, string] {
  const at = value.indexOf('; ');
  return at < 0 ? [value, ''] : [value.slice(0, at), value.slice(at + 2)];
}

/** The saved number stands out; what a situation would make of it reads under it. */
function statValue(value: Fact[1]) {
  if (typeof value !== 'string') return value;
  const [base, rest] = standingParts(value);
  if (!rest) return base;
  return (
    <>
      {base}
      <span className="sr">; </span>
      <small className="alt">{rest}</small>
    </>
  );
}

export function Stats({ items, small = false }: { items: readonly Fact[]; small?: boolean }) {
  const shown = items.filter(([, value]) => present(value));
  if (shown.length === 0) return null;
  return (
    <dl className={small ? 'stats small' : 'stats'}>
      {shown.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{statValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A wrapping "Label value · Label value" line. A blank label renders the value alone. */
export function Runs({
  items,
}: { items: readonly (readonly [label: string, value: ReactNode | Value])[] }) {
  const shown = items.filter(([, value]) => value != null && value !== '' && value !== false);
  if (shown.length === 0) return null;
  return (
    <p className="line runs">
      {shown.map(([label, value]) => (
        <span key={`${label}:${String(value)}`}>
          {label ? <span className="k">{label} </span> : null}
          {value}
        </span>
      ))}
    </p>
  );
}

export const pounds = (weight: number) => `${formatEquipmentNumber(weight)} lb`;
export const money = (value: number) => `$${formatEquipmentNumber(value)}`;

export function SectionHead({
  id,
  title,
  count,
}: { id: string; title: string; count?: string | undefined }) {
  return (
    <div className="sec-head">
      <h2 id={`${id}-heading`}>{title}</h2>
      {count ? <span className="muted">{count}</span> : null}
    </div>
  );
}

export function Collection({
  id,
  title,
  count,
  empty,
  intro,
  children,
}: {
  id: string;
  title: string;
  count: number;
  empty: string;
  intro?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`}>
      <SectionHead
        id={id}
        title={title}
        count={count ? `${count} ${count === 1 ? 'entry' : 'entries'}` : undefined}
      />
      {intro ? <p className="muted intro">{intro}</p> : null}
      {count ? children : <p className="muted">{empty}</p>}
    </section>
  );
}
