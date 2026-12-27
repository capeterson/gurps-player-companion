/** The open questions of one purchase line: what to buy, at what value, and whose value wins. */
import { useId, useState } from 'react';
import { eligibleEntries } from '../../../shared/domain/buildTemplates/index.ts';
import { Refused } from '../../../shared/domain/entryText/buildTemplates/entries.ts';
import { readTarget, writeTarget } from '../../../shared/domain/entryText/buildTemplates/target.ts';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import { definitionCalculation } from '../../../shared/domain/libraryPricing.ts';
import { effectiveSpecializationPolicy } from '../../../shared/domain/librarySkillSpecializations.ts';
import type { BuildReviewV1, BuildTarget } from '../../../shared/schemas/buildTemplate.ts';
import type { CharacterDetail } from '../../../shared/schemas/character.ts';
import type { LocalLibrary } from '../../features/library/useLocalLibrary.ts';
import type { Pick, PickPatch } from './answers.ts';
import { type LineBuffer, type NumberKind, readNumber } from './workingAnswers.ts';

export type ReviewLine = BuildReviewV1['lines'][number];
export type ReviewIssue = BuildReviewV1['issues'][number];

const SECTION = {
  trait: 'traits',
  culture: 'traits',
  language: 'languages',
  skill: 'skills',
  spell: 'spells',
} as const;
type EntryTarget = Exclude<BuildTarget, { kind: 'stat' }>;
type LibraryRow = LocalLibrary['traits' | 'skills' | 'spells' | 'languages'][number];
type Range = number | { min: number; max: number };

const FLUENCY = {
  none: 'None',
  broken: 'Broken',
  accented: 'Accented',
  native: 'Native',
  'n/a': 'Not applicable',
} as const;

export const signed = (n: number) => (n < 0 ? `−${-n}` : `+${n}`);
export const points = (n: number) => `${n < 0 ? `−${-n}` : n} ${Math.abs(n) === 1 ? 'pt' : 'pts'}`;

/** The row as a book prints it; a missing entry is named by its key. */
export function printedTarget(target: BuildTarget, context: EntryContext): string {
  const written = writeTarget({ target }, context);
  if (written !== null) return written;
  if (target.kind === 'stat') return target.axis;
  return 'key' in target.entry ? `${target.entry.key} (unavailable)` : `Any ${target.kind}`;
}

function chosenRow(target: EntryTarget, pick: Pick, library: LocalLibrary): LibraryRow | undefined {
  const reference = pick.entry ?? ('key' in target.entry ? target.entry : undefined);
  if (!reference) return undefined;
  const key = reference.key.trim().toLowerCase();
  return eligibleEntries<LibraryRow>(target, library[SECTION[target.kind]]).find(
    (row) =>
      (row.key || row.name).trim().toLowerCase() === key &&
      (row.sourceId ?? null) === reference.sourceId,
  );
}

function Field({
  label,
  value,
  options,
  onChange,
  placeholder = 'Choose…',
}: {
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string | undefined) => void;
  placeholder?: string;
}) {
  return (
    <label className="flex min-w-0 max-w-full flex-col gap-0.5 text-sm">
      <span className="text-base-content/70">{label}</span>
      <select
        aria-label={label}
        className="select select-sm w-auto max-w-full"
        value={value}
        onChange={(event) => onChange(event.target.value || undefined)}
      >
        <option value="">{placeholder}</option>
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** An unfinished number must never silently revert to the last valid purchase. */
function NumberField({
  label,
  value,
  buffer,
  field = 'value',
  kind = 'integer',
  onChange,
}: {
  label: string;
  value: number | undefined;
  buffer: LineBuffer;
  field?: string;
  kind?: NumberKind;
  onChange: (value: number | undefined) => void;
}) {
  const errorId = useId();
  const scale = kind === 'speed' ? 4 : 1;
  const text = buffer.read(field);
  const invalid = text !== undefined && readNumber(text, kind) === undefined;
  return (
    <label className="flex min-w-0 flex-col gap-0.5 text-sm">
      <span className="text-base-content/70">{label}</span>
      <input
        className={`input input-sm w-24 ${invalid ? 'input-error' : ''}`}
        inputMode={kind === 'integer' ? 'numeric' : 'decimal'}
        value={text ?? (value === undefined ? '' : value / scale)}
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        data-build-issue={invalid ? 'number' : undefined}
        onChange={(event) => {
          const raw = event.target.value;
          const next = readNumber(raw, kind);
          const canonical = next === undefined ? '' : String(next / scale);
          buffer.write(field, kind, raw === canonical ? undefined : raw);
          onChange(next);
        }}
      />
      {invalid && (
        <span id={errorId} className="text-error">
          {kind === 'speed'
            ? 'Use steps of 0.25.'
            : kind === 'integer'
              ? 'Enter a whole number.'
              : 'Enter a number.'}
        </span>
      )}
    </label>
  );
}

function RangeField({
  label,
  range,
  value,
  buffer,
  field = 'value',
  speed = false,
  format = String,
  onChange,
}: {
  label: string;
  range: Range;
  value: number | undefined;
  buffer: LineBuffer;
  field?: string;
  speed?: boolean;
  format?: (n: number) => string;
  onChange: (value: number | undefined) => void;
}) {
  if (typeof range === 'number' || range.min === range.max) return null;
  if (range.max - range.min > 60)
    return (
      <NumberField
        label={`${label} (${format(range.min)} to ${format(range.max)})`}
        buffer={buffer}
        field={field}
        kind={speed ? 'speed' : 'integer'}
        value={value}
        onChange={onChange}
      />
    );
  const options: [string, string][] = [];
  for (let n = range.min; n <= range.max; n++) options.push([String(n), format(n)]);
  return (
    <Field
      label={label}
      value={value === undefined ? '' : String(value)}
      options={options}
      onChange={(next) => onChange(next === undefined ? undefined : Number(next))}
    />
  );
}

function TraitFields({
  target,
  pick,
  row,
  buffer,
  onPick,
}: {
  target: Extract<BuildTarget, { kind: 'trait' }>;
  buffer: LineBuffer;
  pick: Pick;
  row: LibraryRow | undefined;
  onPick: (patch: PickPatch) => void;
}) {
  const trait = row as LocalLibrary['traits'][number] | undefined;
  const inputs = trait ? (definitionCalculation('traits', trait)?.inputs ?? []) : [];
  const leveled = inputs.some((input) => input.key === 'level');
  const variants = target.variants ?? trait?.variants.map((v) => v.name) ?? [];
  const setInput = (key: string, value: string | number | boolean | undefined) => {
    const next = { ...pick.inputs };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onPick({ inputs: Object.keys(next).length ? next : undefined });
  };
  return (
    <>
      {target.levels !== undefined ? (
        <RangeField
          label="Level"
          range={target.levels}
          buffer={buffer}
          value={pick.value}
          onChange={(value) => onPick({ value })}
        />
      ) : (
        leveled &&
        target.inputs?.level === undefined && (
          <NumberField
            label="Level"
            buffer={buffer}
            value={pick.value}
            onChange={(value) => onPick({ value })}
          />
        )
      )}
      {(target.variants ? variants.length > 1 : variants.length > 0) && (
        <Field
          label="Variant"
          placeholder={target.variants ? 'Choose…' : 'None'}
          value={pick.variant ?? ''}
          options={variants.map((v) => [v, v])}
          onChange={(variant) => onPick({ variant })}
        />
      )}
      {target.selfControl && target.selfControl.length > 1 && (
        <Field
          label="Self-control roll"
          value={pick.selfControl === undefined ? '' : String(pick.selfControl)}
          options={target.selfControl.map((n) => [String(n), String(n)])}
          onChange={(n) => onPick({ selfControl: n ? (Number(n) as 6 | 9 | 12 | 15) : undefined })}
        />
      )}
      {inputs
        .filter((input) => input.key !== 'level' && target.inputs?.[input.key] === undefined)
        .map((input) => {
          const value = pick.inputs?.[input.key];
          if (input.kind === 'number')
            return (
              <NumberField
                key={input.key}
                label={input.label}
                field={`input:${input.key}`}
                buffer={buffer}
                kind="decimal"
                value={typeof value === 'number' ? value : undefined}
                onChange={(next) => setInput(input.key, next)}
              />
            );
          const options =
            input.kind === 'choice'
              ? input.options
              : [
                  { label: 'Yes', value: true },
                  { label: 'No', value: false },
                ];
          return (
            <Field
              key={input.key}
              label={input.label}
              value={value === undefined ? '' : String(value)}
              options={options.map((o) => [String(o.value), o.label])}
              onChange={(next) =>
                setInput(input.key, options.find((o) => String(o.value) === next)?.value)
              }
            />
          );
        })}
      {target.modifiers?.map((modifier, index) => {
        if (modifier.levels === undefined || typeof modifier.levels === 'number') return null;
        const name = 'localKey' in modifier.rule ? modifier.rule.localKey : modifier.rule.key;
        const current = pick.modifiers?.[index]?.levels;
        return (
          <RangeField
            key={name}
            label={`${name} level`}
            range={modifier.levels}
            field={`modifier:${index}`}
            buffer={buffer}
            value={typeof current === 'number' ? current : undefined}
            onChange={(levels) => {
              const next = [...(pick.modifiers ?? target.modifiers ?? [])];
              const { levels: _levels, ...rest } = next[index] ?? modifier;
              next[index] = { ...rest, levels: levels ?? modifier.levels };
              onPick({ modifiers: next });
            }}
          />
        );
      })}
    </>
  );
}

function SkillFields({
  target,
  pick,
  row,
  campaignTechLevel,
  onPick,
}: {
  target: Extract<BuildTarget, { kind: 'skill' }>;
  pick: Pick;
  row: LibraryRow | undefined;
  campaignTechLevel: number | null;
  onPick: (patch: PickPatch) => void;
}) {
  const skill = row as LocalLibrary['skills'][number] | undefined;
  if (!skill) return null;
  const policy = effectiveSpecializationPolicy(
    skill.specializationPolicy,
    skill.defaultSpecialization,
  );
  const techLevel = skill.techLevelPolicy?.kind === 'required';
  return (
    <>
      {target.specialty === undefined &&
        policy.kind !== 'none' &&
        ('options' in policy ? (
          <Field
            label="Specialization"
            placeholder={skill.defaultSpecialization ?? 'Choose…'}
            value={pick.specialty ?? ''}
            options={policy.options.map((o) => [o.name, o.name])}
            onChange={(specialty) => onPick({ specialty })}
          />
        ) : (
          <label className="flex min-w-0 flex-col gap-0.5 text-sm">
            <span className="text-base-content/70">Specialization</span>
            <input
              className="input input-sm"
              value={pick.specialty ?? ''}
              placeholder={skill.defaultSpecialization ?? ''}
              maxLength={160}
              onChange={(event) => onPick({ specialty: event.target.value || undefined })}
            />
          </label>
        ))}
      {techLevel && target.techLevel === undefined && (
        <Field
          label="Tech level"
          placeholder={campaignTechLevel === null ? 'Choose…' : `Campaign TL${campaignTechLevel}`}
          value={pick.techLevel === undefined ? '' : String(pick.techLevel)}
          options={Array.from({ length: 13 }, (_, n) => [String(n), `TL${n}`] as const)}
          onChange={(n) => onPick({ techLevel: n === undefined ? undefined : Number(n) })}
        />
      )}
    </>
  );
}

export function ownedRows(character: CharacterDetail, ids: readonly string[]) {
  const rows = [
    ...character.traits,
    ...character.skills,
    ...character.spells,
    ...character.languages,
  ];
  return ids.flatMap((id) => rows.find((row) => row.id === id) ?? []);
}

/** Whether this line proposes to change something already on the sheet. */
export function changesOwned(
  target: BuildTarget,
  line: ReviewLine | undefined,
  changes: BuildReviewV1['changes'],
): boolean {
  return changes.some((change) =>
    'axis' in change.subject
      ? target.kind === 'stat' && change.subject.axis === target.axis
      : change.before !== null &&
        change.nodeId === line?.nodeId &&
        change.answerId === line.answerId,
  );
}

/** Whether "Keep mine" and "Use template value" would differ for this line. */
function differs(
  target: BuildTarget,
  pick: Pick,
  line: ReviewLine | undefined,
  issues: readonly ReviewIssue[],
  character: CharacterDetail,
): boolean {
  if (pick.resolution || line?.deviation?.startsWith('Keep')) return true;
  if (
    issues.some((issue) =>
      /^Keep |Keep mine or Use template|keep your|Review the saved price/i.test(issue.message),
    )
  )
    return true;
  // More training is kept without comment; offer the printed amount too.
  if (!line || (target.kind !== 'skill' && target.kind !== 'spell')) return false;
  const owned = ownedRows(character, line.ownedIds)[0];
  if (!owned) return false;
  const wanted =
    target.unit === 'points'
      ? typeof target.value === 'number'
        ? target.value
        : (pick.value ?? target.value.min)
      : 1;
  return owned.points > wanted;
}

export function LineControls({
  target,
  pick,
  line,
  issues,
  library,
  context,
  character,
  campaignTechLevel,
  check,
  changes,
  buffer,
  onPick,
}: {
  target: BuildTarget;
  pick: Pick;
  line: ReviewLine | undefined;
  issues: readonly ReviewIssue[];
  library: LocalLibrary;
  context: EntryContext;
  character: CharacterDetail;
  campaignTechLevel: number | null;
  check: boolean;
  changes: BuildReviewV1['changes'];
  buffer: LineBuffer;
  onPick: (patch: PickPatch) => void;
}) {
  const name = useId();
  const proposed = changesOwned(target, line, changes);
  const row = target.kind === 'stat' ? undefined : chosenRow(target, pick, library);
  const open = target.kind !== 'stat' && !('key' in target.entry);
  const choices = open ? eligibleEntries<LibraryRow>(target, library[SECTION[target.kind]]) : [];
  const owned = line && line.ownedIds.length > 1 ? ownedRows(character, line.ownedIds) : [];
  return (
    <div className="flex flex-wrap items-end gap-2 empty:hidden">
      {target.kind !== 'stat' && open && (
        <Field
          label={
            target.kind === 'culture'
              ? 'Culture'
              : target.kind[0]?.toUpperCase() + target.kind.slice(1)
          }
          value={row?.id ?? ''}
          placeholder={choices.length ? 'Choose…' : 'Nothing in the library fits'}
          options={choices.map((c) => {
            const printed = printedTarget(
              {
                ...target,
                entry: { key: c.key || c.name, sourceId: c.sourceId ?? null },
              } as BuildTarget,
              context,
            );
            const cite = /\[[^\]]*\]/.exec(printed)?.[0];
            return [c.id, cite ? `${c.name} ${cite}` : c.name];
          })}
          onChange={(id) => {
            const next = choices.find((c) => c.id === id);
            // Another entry has its own variants, levels and owned rows.
            onPick({
              entry: next
                ? { key: next.key || next.name, sourceId: next.sourceId ?? null }
                : undefined,
              variant: undefined,
              specialty: undefined,
              techLevel: undefined,
              ...(target.kind === 'trait' && target.levels === undefined
                ? { value: undefined }
                : {}),
              inputs: undefined,
              ownedId: undefined,
              resolution: undefined,
            });
          }}
        />
      )}
      {target.kind === 'stat' && (
        <RangeField
          label={target.basis === 'add' ? 'Increase' : 'Score'}
          range={target.value}
          buffer={buffer}
          speed={target.axis === 'speedQuarter'}
          value={pick.value}
          format={(n) => {
            const value = target.axis === 'speedQuarter' ? n / 4 : n;
            return target.basis === 'score' ? String(value) : signed(value);
          }}
          onChange={(value) => onPick({ value })}
        />
      )}
      {target.kind === 'trait' && (
        <TraitFields target={target} pick={pick} row={row} buffer={buffer} onPick={onPick} />
      )}
      {target.kind === 'skill' && (
        <SkillFields
          target={target}
          pick={pick}
          row={row}
          campaignTechLevel={campaignTechLevel}
          onPick={onPick}
        />
      )}
      {(target.kind === 'skill' || target.kind === 'spell') && (
        <RangeField
          label={
            target.unit === 'points'
              ? 'Points'
              : target.unit === 'level'
                ? 'Level'
                : 'Relative level'
          }
          range={target.value}
          buffer={buffer}
          value={pick.value}
          format={target.unit === 'relative' ? signed : String}
          onChange={(value) => onPick({ value })}
        />
      )}
      {target.kind === 'language' &&
        (['spoken', 'written'] as const).map(
          (half) =>
            target[half].length > 1 && (
              <Field
                key={half}
                label={half === 'spoken' ? 'Spoken' : 'Written'}
                value={pick[half] ?? ''}
                options={target[half].map((level) => [level, FLUENCY[level]])}
                onChange={(level) => onPick({ [half]: level })}
              />
            ),
        )}
      {owned.length > 0 && (
        <Field
          label="Use this purchase"
          value={pick.ownedId ?? ''}
          options={owned.map((r) => [r.id, `${r.name} [${r.points}]`])}
          onChange={(ownedId) => onPick({ ownedId })}
        />
      )}
      {!check && (proposed || differs(target, pick, line, issues, character)) && (
        <fieldset className="flex w-full flex-wrap gap-x-5">
          <legend className="sr-only">Which value to use for {line?.label}</legend>
          {(
            [
              ['keep_mine', 'Keep mine'],
              ['use_template', 'Use template value'],
            ] as const
          ).map(([value, text]) => (
            <label key={value} className="flex min-h-11 items-center gap-3 py-1 text-sm">
              <input
                type="radio"
                className="radio radio-primary radio-sm"
                name={name}
                checked={
                  pick.resolution === value ||
                  (!pick.resolution &&
                    (value === 'keep_mine' ? !!line?.deviation?.startsWith('Keep') : proposed))
                }
                onChange={() => onPick({ resolution: value })}
              />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/**
 * Write a different row for a line, in the same printed form the library uses.
 * Unreadable text is explained and kept.
 */
export function LineEditor({
  initial,
  buffer,
  context,
  label,
  onSave,
  onCancel,
}: {
  initial: string;
  buffer: LineBuffer;
  context: EntryContext;
  label: string;
  onSave: (target: BuildTarget) => void;
  onCancel: () => void;
}) {
  const text = buffer.read('line') ?? initial;
  function cancel() {
    buffer.write('line', 'line', undefined);
    onCancel();
  }
  const [problem, setProblem] = useState<string | null>(null);
  const errorId = useId();
  function save() {
    const row = text.trim();
    if (!row) {
      setProblem('Write the purchase, such as “DX 11”.');
      return;
    }
    try {
      const parsed = readTarget(row, 0, context);
      if (parsed.match || parsed.repeat !== undefined) {
        setProblem('Write one purchase without a matching or repetition rule.');
        return;
      }
      onSave(parsed.target);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      setProblem(error.message);
    }
  }
  return (
    <form
      className="flex w-full flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') cancel();
      }}
    >
      <label className="flex flex-col gap-0.5 text-sm">
        <span className="text-base-content/70">{label}</span>
        <input
          className={`input input-sm w-full ${problem ? 'input-error' : ''}`}
          value={text}
          // biome-ignore lint/a11y/noAutofocus: opened by the player's own action
          autoFocus
          aria-invalid={problem !== null}
          aria-describedby={problem ? errorId : undefined}
          data-build-issue={text !== initial ? 'line' : undefined}
          onChange={(event) => {
            const next = event.target.value;
            buffer.write('line', 'line', next === initial ? undefined : next);
            setProblem(null);
          }}
        />
      </label>
      {problem && (
        <p id={errorId} className="text-sm text-error">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-sm btn-primary btn-soft">
          Use this line
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
