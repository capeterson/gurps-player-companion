/**
 * The working draft of a library entry: the text its author sees, one field per
 * kind of line, so an edit on another device only conflicts where both changed
 * the same line.
 *
 * `$yaml` is the entry the lines are written over. It differs from the saved
 * entry only after editing as YAML, or in a copy of another entry, and carries
 * what no line shows. `$mode` says which of the two forms is being edited.
 */
import { parse, stringify } from 'yaml';
import {
  type EntryContext,
  type EntryFields,
  type EntryText,
  type WrittenLine,
  entryLineEnabled,
} from '../../../shared/domain/entryText/contract.ts';
import { readEntry, writeEntry } from '../../../shared/domain/entryText/entryText.ts';
import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import { withLegacyModifiers } from '../../../shared/domain/skillProcedures.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import type { SituationalModifier } from '../../../shared/schemas/skill.ts';
import {
  exportSourceReferences,
  importSourceReferences,
} from '../../../shared/yaml/sourceReferences.ts';
import type { DraftScope } from '../../drafts/draftStore.ts';
import type { DraftValues } from '../../drafts/draftValues.ts';
import { entryKeys, entrySchema } from './editorSchema.ts';
import { libraryFormError } from './libraryFormErrors.ts';

export const NAME = '$name';
export const NEW_RULE = '$newRule';
export const DESCRIPTION = '$description';
export const YAML = '$yaml';
const MODE = '$mode';
/** What `$yaml` was before the YAML being typed, to return to. */
const YAML_BEFORE = '$yamlBefore';
export const lineField = (id: string) => `$line.${id}`;
/** The previous editor kept raw YAML here, and one draft field per schema field. */
const OLD_RAW_YAML = '$rawYaml';

/** Draft family for one library section, e.g. `library.active_effects`. */
export function libraryDraftKind(section: string): string {
  return `library.${section.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`;
}

/** Edit draft for `entityId`, or the section's single creation draft. */
export function libraryDraftScope(
  campaignId: string,
  section: string,
  entityId: string | null,
): DraftScope {
  return {
    campaignId,
    characterId: null,
    kind: libraryDraftKind(section),
    target: entityId ? { entityId } : { creationKey: 'new' },
  };
}

// -------------------------------------------------------------------- YAML

/** The entry's writable fields as YAML that names its books instead of their ids. */
export function entryYaml(
  section: LibrarySectionKey,
  entry: EntryFields,
  context: EntryContext,
): string {
  const fields = Object.fromEntries(
    entryKeys(section)
      .filter((key) => entryLineEnabled(key, context) && entry[key] !== undefined)
      .map((key) => [key, entry[key]]),
  );
  try {
    return stringify(exportSourceReferences(fields, context.sources));
  } catch {
    // A citation of a book that is gone keeps its id rather than losing the entry.
    return stringify(fields);
  }
}

export type YamlRead =
  | { readonly ok: true; readonly entry: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

/** Reads YAML as one entry of the category; its values may still break the entry's rules. */
export function readEntryYaml(
  section: LibrarySectionKey,
  text: string,
  context: EntryContext,
): YamlRead {
  try {
    const value: unknown = parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Write one entry, starting with its name.');
    const entry = importSourceReferences(
      value as Record<string, unknown>,
      context.sources,
    ) as Record<string, unknown>;
    const keys = entryKeys(section);
    const unknown = Object.keys(entry).filter((key) => !keys.includes(key));
    if (unknown.length) throw new Error(`Unknown fields: ${unknown.join(', ')}`);
    return {
      ok: true,
      entry: entryLineEnabled('legalityClass', context) ? entry : withoutLegalityClass(entry),
    };
  } catch (cause) {
    return { ok: false, error: libraryFormError(cause) };
  }
}

// ------------------------------------------------------------------ values

/** Draft values that say exactly what `entry` says; a new entry has its required lines. */
export function printedDraft(
  section: LibrarySectionKey,
  entry: EntryFields | null,
  context: EntryContext,
): { readonly values: DraftValues; readonly unwritable: readonly string[] } {
  const { text, unwritable } = writeEntry(section, entry, context);
  return {
    unwritable,
    values: {
      [NAME]: text.name,
      [NEW_RULE]: '',
      [DESCRIPTION]: text.description,
      ...Object.fromEntries(
        ENTRY_LINES[section].map((line) => [lineField(line.id), text.lines[line.id] ?? []]),
      ),
      [YAML]: entry ? entryYaml(section, entry, context) : '',
      [MODE]: 'lines',
      [YAML_BEFORE]: '',
    },
  };
}

export const linesOf = (values: DraftValues, id: string) =>
  (values[lineField(id)] as readonly WrittenLine[] | undefined) ?? [];
export const nameOf = (values: DraftValues) => String(values[NAME] ?? '');
export const isYamlDraft = (values: DraftValues) => values[MODE] === 'yaml';
export const editYaml = (text: string, values: DraftValues): DraftValues => ({
  [YAML]: text,
  [MODE]: 'yaml',
  ...(isYamlDraft(values) ? {} : { [YAML_BEFORE]: values[YAML] }),
});
/** Back to the lines as they were before the YAML was changed. */
export const dropYaml = (values: DraftValues, latest: DraftValues): DraftValues => ({
  [YAML]: values[YAML_BEFORE] || latest[YAML],
  [MODE]: 'lines',
  [YAML_BEFORE]: '',
});

export function entryText(section: LibrarySectionKey, values: DraftValues): EntryText {
  return {
    name: nameOf(values),
    description: String(values[DESCRIPTION] ?? ''),
    lines: Object.fromEntries(
      ENTRY_LINES[section].map((line) => [line.id, linesOf(values, line.id)]),
    ),
  };
}

/** The entry the draft's lines are written over: the saved one unless YAML replaced it. */
export function entryUnderneath(
  section: LibrarySectionKey,
  yaml: unknown,
  latest: DraftValues,
  saved: EntryFields | null,
  context: EntryContext,
): EntryFields | null {
  if (yaml === undefined || yaml === latest[YAML]) return saved;
  const read = readEntryYaml(section, String(yaml), context);
  return read.ok ? read.entry : saved;
}

function withoutLegalityClass(body: Record<string, unknown>) {
  const { legalityClass: _hidden, ...visible } = body;
  return visible;
}

/**
 * An entry's saved body names every field it had before: a field left out of a
 * patch would keep its old value.
 */
export function entrySaveBody(
  section: LibrarySectionKey,
  body: Record<string, unknown>,
  saved: EntryFields | null,
  context: EntryContext,
): Record<string, unknown> {
  const hideLc = section === 'items' && !entryLineEnabled('legalityClass', context);
  if (!saved && !hideLc) return body;
  const result = hideLc ? withoutLegalityClass(body) : { ...body };
  if (!saved) return result;
  const defaults: Record<string, unknown> = {
    status: 'complete',
    role: 'definition',
    preferredEdition: false,
    restricted: false,
  };
  for (const key of entryKeys(section)) {
    if (
      saved[key] === undefined ||
      result[key] !== undefined ||
      key === 'key' ||
      !entryLineEnabled(key, context)
    )
      continue;
    if (entrySchema(section).shape[key]?.isNullable()) result[key] = null;
    else if (Object.hasOwn(defaults, key)) result[key] = defaults[key];
    else if (section === 'skills' && key === 'techLevelPolicy')
      result[key] =
        result.techLevel == null
          ? { kind: 'not_applicable' }
          : { kind: 'fixed', techLevel: result.techLevel };
    else if (section === 'skills' && key === 'specializationPolicy')
      result[key] = result.defaultSpecialization ? { kind: 'optional_freeform' } : { kind: 'none' };
    else if (section === 'skills' && key === 'procedures')
      result[key] = withLegacyModifiers(
        undefined,
        (result.situationalModifiers ?? []) as SituationalModifier[],
      );
  }
  return result;
}

// ------------------------------------------------------------------ copies

/** Draft values for a new entry that starts from `entry`, with nothing hidden left behind. */
export function copyDraft(
  section: LibrarySectionKey,
  entry: EntryFields,
  context: EntryContext,
  changes: EntryFields,
): DraftValues {
  const copy: Record<string, unknown> = { ...entry, ...changes };
  // Import evidence belongs to the original, and only one edition can be the preferred one.
  copy.extraction = undefined;
  if (copy.preferredEdition) copy.preferredEdition = false;
  return printedDraft(section, copy, context).values;
}

/** A name nothing in the category uses yet: "Broadsword copy", "Broadsword copy 2". */
export function copyName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((item) => item.trim().toLowerCase()));
  for (let number = 1; ; number += 1) {
    const suffix = number === 1 ? ' copy' : ` copy ${number}`;
    // Names hold at most 160 characters; the ending is what makes this one new.
    const candidate = `${name.slice(0, 160 - suffix.length)}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

// ----------------------------------------------- drafts of the previous editor

/**
 * Rewrites a draft stored by the previous editor. A complete one becomes
 * lines; anything it left half typed is shown as YAML, where every value it
 * holds stays visible. Null when the draft is already in the current form.
 */
export function upgradedDraft(
  section: LibrarySectionKey,
  values: DraftValues,
  saved: EntryFields | null,
  context: EntryContext,
): { readonly cleared: DraftValues; readonly values: DraftValues } | null {
  const old = Object.keys(values).filter((key) => !key.startsWith('$') || key === OLD_RAW_YAML);
  if (!old.length) return null;
  const cleared = Object.fromEntries(old.map((key) => [key, undefined]));
  if (typeof values[OLD_RAW_YAML] === 'string')
    return { cleared, values: editYaml(values[OLD_RAW_YAML], {}) };
  const started = saved
    ? null
    : readEntry(section, { ...writeEntry(section, null, context).text, name: 'New' }, context);
  const entry: Record<string, unknown> = {
    ...(saved ?? (started?.ok ? started.body : {})),
    ...Object.fromEntries(old.map((key) => [key, values[key]])),
  };
  const name = String((Object.hasOwn(values, 'name') ? values.name : saved?.name) ?? '');
  const checked = entrySchema(section).safeParse(
    Object.fromEntries(
      entryKeys(section)
        .filter((key) => entry[key] !== undefined)
        .map((key) => [key, key === 'name' ? name.trim() || 'New' : entry[key]]),
    ),
  );
  if (!checked.success)
    return { cleared, values: editYaml(entryYaml(section, { ...entry, name }, context), {}) };
  return {
    cleared,
    values: { ...printedDraft(section, checked.data as EntryFields, context).values, [NAME]: name },
  };
}

// --------------------------------------------------------------- conflicts

/** What a draft field is called when both sides changed it. */
export function draftFieldLabels(section: LibrarySectionKey): Record<string, string> {
  return {
    [NAME]: 'Name',
    [NEW_RULE]: 'Write a rule',
    [DESCRIPTION]: 'Description',
    [YAML]: 'Whole entry',
    ...Object.fromEntries(ENTRY_LINES[section].map((line) => [lineField(line.id), line.label])),
  };
}

/** Finds the saved rule each kept line continues, now that the saved lines moved underneath. */
export function rejoinLines(
  mine: readonly WrittenLine[],
  base: readonly WrittenLine[],
  theirs: readonly WrittenLine[],
): WrittenLine[] {
  const taken = new Set<number>();
  return mine.map(({ from, ...line }) => {
    if (from === undefined) return line;
    const printed = base.find((item) => item.from === from)?.text;
    const same = theirs.find((item) => item.text === printed && !taken.has(item.from ?? -1));
    const next = same?.from ?? (base.length === theirs.length ? from : undefined);
    if (next === undefined || taken.has(next)) return line;
    taken.add(next);
    return { ...line, from: next };
  });
}
