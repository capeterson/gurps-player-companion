/**
 * The Plan line of a build template: the printed block, marked and corrected
 * like every library line, with help for its two-space levels where a keyboard
 * has no convenient way to make them.
 */
import { type KeyboardEvent, useLayoutEffect, useMemo, useRef } from 'react';
import { markPlan } from '../../../shared/domain/entryText/buildTemplates/index.ts';
import { type Clause, withProblem } from '../../../shared/domain/entryText/clauses.ts';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import type { RuleNote } from '../../../shared/domain/ruleText.ts';
import { RuleLine, type RuleSuggestion } from '../../features/library/RuleLine.tsx';
import type { PartLinks } from '../../features/library/RuleParts.tsx';
import { type PlanEdit, applyEdit, insertRows, newRow, shiftRows } from './planEditing.ts';

const EXAMPLES: readonly { rows: readonly string[]; means: string }[] = [
  { rows: ['DX +1 or better'], means: 'One level above the base score.' },
  { rows: ['IQ 12'], means: 'A score to reach.' },
  { rows: ['Choose 1:'], means: 'The player picks among the rows under it.' },
  { rows: ['Spend −10 points:'], means: 'A pool spent on the rows under it.' },
  {
    rows: ['Choose up to 1 lens:', '  Lens Veteran:'],
    means: 'An optional named package of changes.',
  },
  { rows: ['Check: IQ 10'], means: 'The finished character must have this.' },
];
const NONE: readonly RuleSuggestion[] = [];

export function PlanField({
  text,
  context,
  onChange,
  onBlur,
  problem,
  submitted = false,
  fieldKey,
  autoFocus = false,
  strip = null,
  panel = null,
  links,
  suggestions = NONE,
}: {
  text: string;
  context: EntryContext;
  onChange: (text: string) => void;
  onBlur?: () => void;
  /** Found by reading the whole entry, shown where no row has a problem of its own. */
  problem?: RuleNote | undefined;
  submitted?: boolean;
  fieldKey?: string;
  autoFocus?: boolean;
  strip?: HTMLElement | null;
  panel?: HTMLElement | null;
  links?: PartLinks | undefined;
  suggestions?: readonly RuleSuggestion[];
}) {
  const root = useRef<HTMLDivElement>(null);
  const caret = useRef<readonly [number, number] | null>(null);
  const own = useMemo(() => markPlan(text, context), [text, context]);
  const clauses: readonly Clause[] =
    problem && !own.some((clause) => clause.problem) ? withProblem(text, own, problem) : own;
  const field = () => root.current?.querySelector('textarea') ?? null;

  // Where the browser cannot insert text itself, the caret is put back afterwards.
  useLayoutEffect(() => {
    const input = field();
    if (input && caret.current && input.value === text) {
      input.setSelectionRange(...caret.current);
      caret.current = null;
    }
  });

  /** Through the browser's own editing command, so the change can be undone. */
  function apply(edit: (value: string, start: number, end: number) => PlanEdit) {
    const input = field();
    if (!input) return;
    const change = edit(input.value, input.selectionStart, input.selectionEnd);
    input.focus();
    input.setSelectionRange(change.start, change.end);
    if (document.execCommand?.('insertText', false, change.insert)) {
      input.setSelectionRange(...change.select);
      return;
    }
    caret.current = change.select;
    onChange(applyEdit(text, change));
  }

  function onKeyDownCapture(event: KeyboardEvent) {
    const input = event.target;
    if (
      !(input instanceof HTMLTextAreaElement) ||
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.nativeEvent.isComposing ||
      // Enter takes the offered name while suggestions are open.
      input.getAttribute('aria-expanded') === 'true'
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    apply((value, start) => newRow(value, start));
  }

  return (
    <div ref={root} className="flex min-w-0 flex-col gap-2" onKeyDownCapture={onKeyDownCapture}>
      <div className="min-w-0">
        <RuleLine
          label="Plan"
          text={text}
          rows
          clauses={clauses}
          submitted={submitted}
          suggestions={suggestions}
          strip={strip}
          panel={panel}
          links={links}
          autoFocus={autoFocus}
          onChange={onChange}
          {...(onBlur ? { onBlur } : {})}
          {...(fieldKey ? { fieldKey } : {})}
        />
      </div>
      <fieldset className="flex min-w-0 flex-wrap gap-2" aria-label="Plan levels">
        {(
          [
            ['Indent row', 1],
            ['Outdent row', -1],
          ] as const
        ).map(([label, by]) => (
          <button
            key={label}
            type="button"
            className="btn btn-ghost btn-sm min-h-10"
            // The caret stays in the plan, and the line is not left.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => apply((value, start, end) => shiftRows(value, start, end, by))}
          >
            {label}
          </button>
        ))}
      </fieldset>
      <details className="min-w-0" open={!text.trim()}>
        <summary className="min-h-10 cursor-pointer content-center font-semibold">
          Plan examples
        </summary>
        <ul className="divide-y divide-base-300">
          {EXAMPLES.map(({ rows, means }) => (
            <li key={rows[0]} className="flex min-w-0 flex-wrap items-baseline gap-x-3 py-1">
              <button
                type="button"
                className="link link-primary min-h-10 text-left whitespace-pre-wrap [overflow-wrap:anywhere]"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => apply((value, start) => insertRows(value, start, rows))}
              >
                {rows.join('\n')}
              </button>
              <span className="min-w-0 text-sm text-base-content/75">{means}</span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
