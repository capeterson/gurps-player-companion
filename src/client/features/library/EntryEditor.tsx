/**
 * A library entry edited as the page it prints: its name, one line per rule,
 * and its description. There is no form behind it. What is typed is a durable
 * draft; Save reads every line and lists whatever it could not understand.
 */
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { stringify } from 'yaml';
import { type Clause, withProblem } from '../../../shared/domain/entryText/clauses.ts';
import type {
  EntryContext,
  EntryFields,
  EntryLine,
  EntryProblem,
  WrittenLine,
} from '../../../shared/domain/entryText/contract.ts';
import { entryLineEnabled } from '../../../shared/domain/entryText/contract.ts';
import { readEntry, writeEntry } from '../../../shared/domain/entryText/entryText.ts';
import { type MarkPlace, markLine } from '../../../shared/domain/entryText/markLine.ts';
import {
  type VariantChange,
  changeBreakdown,
  changeText,
  keepVariantValue,
  variantChanges,
} from '../../../shared/domain/entryText/races.ts';
import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import type { RaceOption } from '../../../shared/schemas/race.ts';
import { PlanField } from '../../buildTemplates/author/PlanField.tsx';
import { RichTextEditor } from '../../components/markdown/RichTextEditor.tsx';
import {
  DraftConflictReview,
  DraftStatus,
  draftAccentClass,
  useDiscardDraftConfirmation,
} from '../../drafts/DraftUi.tsx';
import { type DraftValues, draftValuesEqual } from '../../drafts/draftValues.ts';
import { useWorkingDraft } from '../../drafts/useWorkingDraft.ts';
import { AccessMenu } from './AccessMenu.tsx';
import { ActionMenu, type MenuAction } from './ActionMenu.tsx';
import { CoverageFigure } from './CoverageFigure.tsx';
import { type EntryBack, EntryBar } from './EntryBar.tsx';
import { Lead } from './EntryView.tsx';
import { KeyboardStrip } from './KeyboardStrip.tsx';
import { MarkedText, wholeClause } from './MarkedText.tsx';
import { type PlacedLine, PrintedEntry, type PrintedItem } from './PrintedEntry.tsx';
import { RuleLine, type RuleSuggestion } from './RuleLine.tsx';
import type { PartLinks } from './RuleParts.tsx';
import { WriteRule } from './WriteRule.tsx';
import { newEditorId } from './editorId.ts';
import { entryKeys, entrySchema } from './editorSchema.ts';
import {
  DESCRIPTION,
  NAME,
  NEW_RULE,
  YAML,
  draftFieldLabels,
  dropYaml,
  editYaml,
  entrySaveBody,
  entryText,
  entryUnderneath,
  entryYaml,
  isYamlDraft,
  libraryDraftScope,
  lineField,
  linesOf,
  nameOf,
  printedDraft,
  readEntryYaml,
  rejoinLines,
  upgradedDraft,
} from './entryDraft.ts';
import { unwritableMark, unwritableSummary } from './entrySummaries.ts';
import { libraryFormError } from './libraryFormErrors.ts';
import { sectionInfo } from './librarySections.ts';
import { useEntryContext, useLineSuggestions } from './useEntryContext.ts';
import { LibraryEntryClash, type LocalLibrary } from './useLocalLibrary.ts';

/** What a new entry starts with: a copy, the last entry's book and type, or newer typing. */
export interface EntryStart {
  readonly values: DraftValues;
  /** `name`, or the line to begin writing. */
  readonly focus?: string;
  /** Typed by the author already, so it is kept even if nothing more is typed. */
  readonly typed?: boolean;
}
export interface SavedEntry {
  readonly id: string;
  readonly name: string;
  /** The author asked for another one like it. */
  readonly another: boolean;
  /** What was saved, as draft values. */
  readonly values: DraftValues;
  /** Everything the editor held if the author kept typing while it was saved. */
  readonly newer?: DraftValues;
}

const NO_SUGGESTIONS: readonly RuleSuggestion[] = [];
const PUBLICATION: readonly string[] = ['source', 'edition'];
/** An emptied line goes away once the click that left it has landed. */
const TIDY_DELAY_MS = 200;

export function EntryEditor({
  section,
  entry,
  library,
  campaignId,
  start,
  enforceLegalityClass = true,
  publication = true,
  actions = [],
  onSave,
  onSaved,
  onClose,
  leave,
  links,
  back,
}: {
  section: LibrarySectionKey;
  /** The saved entry, or null for a new one. */
  entry: EntryFields | null;
  library: LocalLibrary;
  /** The campaign whose library keeps the draft. Without one it lives as long as the editor. */
  campaignId: string | null;
  start?: EntryStart | undefined;
  enforceLegalityClass?: boolean;
  /** False where the entry has no book or readers of its own, as in a sheet's own effect. */
  publication?: boolean;
  actions?: readonly MenuAction[];
  /** Resolves to the entry's id once it is stored on this device. */
  onSave: (body: Record<string, unknown>) => Promise<string>;
  onSaved: (saved: SavedEntry) => void;
  onClose: () => void;
  /** Lets the page finish storing the draft before it shows something else. */
  leave?: RefObject<((then: () => void) => void) | null>;
  /** Where names inside a rule lead. Without it they are only words. */
  links?: PartLinks;
  /** Set where the entry has the screen to itself: one header holds Back and Save. */
  back?: EntryBack | undefined;
}) {
  const { noun } = sectionInfo(section);
  const context = useEntryContext(library, enforceLegalityClass);
  const suggestions = useLineSuggestions(section, library);
  const root = useRef<HTMLElement>(null);
  const printed = useMemo(() => printedDraft(section, entry, context), [section, entry, context]);
  const latest = printed.values;
  const entityId = typeof entry?.id === 'string' ? entry.id : null;
  const scope = useMemo(
    () => (campaignId ? libraryDraftScope(campaignId, section, entityId) : null),
    [campaignId, section, entityId],
  );
  const working = useWorkingDraft<DraftValues>({
    scope,
    latest,
    // Start the storage transaction before navigation can tear down the page.
    persistDelayMs: 0,
    label: typeof entry?.name === 'string' && entry.name ? entry.name : `new ${noun}`,
  });
  const [unstored, setUnstored] = useState<DraftValues>({});
  const stored = scope ? working.values : { ...latest, ...unstored };
  const dirty = scope
    ? working.dirty
    : Object.keys(unstored).some((key) => !draftValuesEqual(unstored[key], latest[key]));

  // What an entry starts with becomes its draft with the first change to it.
  const [untouched, setUntouched] = useState(start !== undefined);
  const starting = untouched && !dirty ? start?.values : undefined;
  const values = useMemo(
    () => (stored && starting ? { ...stored, ...starting } : stored),
    [stored, starting],
  );
  const now = useRef(values);
  now.current = values;
  /** One per line on screen, so a field keeps its caret when lines around it come and go. */
  const lineKeys = useRef<Record<string, string[]>>({});
  const typedWhileSaving = useRef<DraftValues | null>(null);

  const [attempted, setAttempted] = useState<'save' | 'yaml' | null>(null);
  const [failure, setFailure] = useState<EntryProblem | string | null>(null);
  /** YAML is on screen but nothing in it has been changed. */
  const [yamlOpen, setYamlOpen] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [toFocus, setToFocus] = useState<string | null>(
    start?.focus && start.focus !== 'name' ? `${start.focus}.0` : null,
  );
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  /** What the lines said when one of them was last left, and which have been. */
  const [judged, setJudged] = useState<{ values: DraftValues; left: ReadonlySet<string> } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);

  const put = useCallback(
    (patch: DraftValues) => {
      const next = starting ? { ...starting, ...patch } : patch;
      setUntouched(false);
      // Several changes in one event each build on the one before.
      now.current = { ...now.current, ...next };
      if (scope) working.setValues(next);
      else setUnstored((old) => ({ ...old, ...next }));
    },
    [scope, starting, working.setValues],
  );
  function change(patch: DraftValues) {
    if (typedWhileSaving.current) Object.assign(typedWhileSaving.current, patch);
    setFailure(null);
    put(patch);
  }

  const upgrade = useMemo(
    () => (scope && working.values ? upgradedDraft(section, working.values, entry, context) : null),
    [scope, working.values, section, entry, context],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: each rewrite of a stored draft runs once.
  useEffect(() => {
    if (!upgrade || !working.loaded) return;
    working.setValues(upgrade.cleared);
    working.setValues(upgrade.values);
  }, [upgrade, working.loaded]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: kept once, when storage is ready.
  useEffect(() => {
    if (start?.typed && working.loaded) put(start.values);
  }, [working.loaded]);

  // The entry the lines are written over, and what each line was printed from.
  const yaml = values?.[YAML];
  const base = useMemo(
    () => entryUnderneath(section, yaml, latest, entry, context),
    [section, yaml, latest, entry, context],
  );
  const rules = useMemo(
    () =>
      new Map(ENTRY_LINES[section].map((line) => [line.id, base ? line.rules(base, context) : []])),
    [section, base, context],
  );
  /** The stored rules of each kind that no text can carry, by their place among the rules. */
  const unprinted = useMemo(
    () =>
      new Map(
        ENTRY_LINES[section].map((line) => [
          line.id,
          (rules.get(line.id) ?? []).flatMap((rule, index) =>
            line.write(rule, context) === null ? [index] : [],
          ),
        ]),
      ),
    [section, rules, context],
  );
  /** What each kind of line shows: its drafts, and the rules without text in their place. */
  function itemsOf(id: string): readonly PrintedItem[] {
    if (!entryLineEnabled(id, context)) return [];
    const drafts = values ? linesOf(values, id) : [];
    const line = ENTRY_LINES[section].find((item) => item.id === id);
    // A line written in place of such a rule replaces it, unless there may be several.
    const holes = drafts.length && !line?.repeats ? [] : (unprinted.get(id) ?? []);
    const items: PrintedItem[] = [];
    let next = 0;
    drafts.forEach((draft, index) => {
      for (
        ;
        draft.from !== undefined && (holes[next] ?? Number.POSITIVE_INFINITY) < draft.from;
        next++
      )
        items.push({ text: null, index: holes[next] as number });
      items.push({ text: draft.text, index });
    });
    for (; next < holes.length; next++) items.push({ text: null, index: holes[next] as number });
    return items;
  }

  // Untouched YAML is printed from the entry as it stands, so a change that
  // syncs in while it is open is shown and saved, not overwritten.
  const openedYaml = useMemo(() => {
    if (!yamlOpen || !values || isYamlDraft(values)) return null;
    const text = entryText(section, values);
    const read = readEntry(section, { ...text, name: text.name.trim() || 'New' }, context, base);
    return read.ok ? entryYaml(section, { ...base, ...read.body, name: text.name }, context) : null;
  }, [yamlOpen, values, section, context, base]);
  const asYaml = openedYaml !== null || (values !== undefined && isYamlDraft(values));
  const yamlText = values && isYamlDraft(values) ? String(values[YAML]) : (openedYaml ?? '');
  const problems = useMemo((): readonly EntryProblem[] => {
    if (!attempted || !values || asYaml) return [];
    const text = entryText(section, values);
    const read = readEntry(
      section,
      attempted === 'yaml' ? { ...text, name: text.name.trim() || 'New' } : text,
      context,
      base,
    );
    return read.ok ? [] : read.problems;
  }, [attempted, values, asYaml, section, context, base]);
  /** Contradictions between lines, found as soon as the line that causes one is left. */
  const settled = useMemo((): readonly EntryProblem[] => {
    if (!judged || asYaml || attempted) return [];
    const text = entryText(section, judged.values);
    const read = readEntry(section, { ...text, name: text.name.trim() || 'New' }, context, base);
    return read.ok
      ? []
      : read.problems.filter(
          ({ line, missing }) =>
            !missing &&
            (judged.left.has(line) ||
              linesOf(judged.values, line).some((item) => item.text.trim())),
        );
  }, [judged, asYaml, attempted, section, context, base]);
  const yamlProblem = useMemo(() => {
    if (!asYaml) return null;
    const read = readEntryYaml(section, yamlText, context);
    if (!read.ok) return read.error;
    if (!attempted) return null;
    const checked = entrySchema(section).safeParse(
      entrySaveBody(section, read.entry, entry, context),
    );
    return checked.success ? null : libraryFormError(checked.error);
  }, [asYaml, section, yamlText, context, attempted, entry]);

  // ------------------------------------------------------------- finding fields

  const field = useCallback((key: string) => {
    const found = [
      ...(root.current?.querySelectorAll<HTMLElement>('[data-entry-field]') ?? []),
    ].find((element) => element.dataset.entryField === key);
    return found?.matches('input, textarea')
      ? found
      : found?.querySelector<HTMLElement>('[contenteditable="true"], textarea, button');
  }, []);
  function goTo(problem: EntryProblem) {
    const line = ENTRY_LINES[section].find((item) => item.id === problem.line);
    const drafts = values ? linesOf(values, problem.line) : [];
    // Problems count the written lines only; an empty one may stand before them.
    const written = drafts.flatMap((item, index) => (item.text.trim() ? [index] : []));
    const target = field(
      line && line.id !== 'access' ? `${line.id}.${written[problem.index] ?? 0}` : problem.line,
    );
    if (!target) {
      if (line) begin(line, '');
      return;
    }
    target.focus();
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)
      target.setSelectionRange(problem.start, problem.end);
  }
  const ready = values !== undefined && !upgrade;
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus moves once, when the entry appears.
  useLayoutEffect(() => {
    if (!ready || toFocus) return;
    // On a touch screen the keyboard would cover the entry before it is read.
    if (entry && !window.matchMedia('(pointer: fine)').matches) {
      root.current?.focus({ preventScroll: true });
      return;
    }
    const name = field('name');
    name?.focus({ preventScroll: true });
    if (start && name instanceof HTMLTextAreaElement) name.select();
  }, [ready]);

  // --------------------------------------------------------------------- lines

  const write = (id: string, next: readonly WrittenLine[]) => change({ [lineField(id)]: next });
  function begin(line: EntryLine, text: string) {
    const drafts = values ? linesOf(values, line.id) : [];
    const hadRule = !line.repeats && rules.get(line.id)?.length;
    // A line written again keeps the details its rule had.
    change({
      [lineField(line.id)]: [...drafts, hadRule ? { text, from: 0 } : { text }],
      [NEW_RULE]: '',
    });
    setToFocus(`${line.id}.${drafts.length}`);
  }
  const tidy = useCallback(() => {
    const current = now.current;
    if (!current || !root.current) return;
    const patch: DraftValues = {};
    for (const line of ENTRY_LINES[section]) {
      const drafts = linesOf(current, line.id);
      const active = document.activeElement?.getAttribute('data-entry-field');
      const kept = drafts.filter(
        (item, index) =>
          item.text.trim() ||
          active === `${line.id}.${index}` ||
          (line.required !== undefined && drafts.length === 1),
      );
      if (kept.length === drafts.length) continue;
      patch[lineField(line.id)] = kept;
      lineKeys.current[line.id] = (lineKeys.current[line.id] ?? []).filter((_, index) =>
        kept.includes(drafts[index] as WrittenLine),
      );
    }
    if (Object.keys(patch).length) put(patch);
  }, [section, put]);

  function leftLine(id: string) {
    const values = now.current;
    if (values) setJudged((old) => ({ values, left: new Set(old?.left).add(id) }));
    setTimeout(tidy, TIDY_DELAY_MS);
  }
  function writeAt(id: string, index: number, text: string) {
    write(
      id,
      linesOf(now.current ?? {}, id).map((item, at) => (at === index ? { ...item, text } : item)),
    );
  }
  const focusField = (key: string) => field(key)?.focus();

  // ---------------------------------------------- what variants take from their race

  /** The race as these lines say it, while they can all be read. */
  const race = useMemo(() => {
    if (section !== 'races' || !values || asYaml) return null;
    const text = entryText(section, values);
    const read = readEntry(section, { ...text, name: text.name.trim() || 'New' }, context, base);
    return read.ok ? read.body : null;
  }, [section, values, asYaml, context, base]);
  // A line that is half typed says nothing yet, so the last answer stands.
  const lastChanges = useRef<readonly VariantChange[]>([]);
  if (race && entry) lastChanges.current = variantChanges(entry, race);
  /** Changes that reach the variant or form stored at `index` of its list. */
  function flowing(list: string, index: number): readonly VariantChange[] {
    if (list !== 'variants' && list !== 'forms') return [];
    const key = (base?.[list] as readonly RaceOption[] | undefined)?.[index]?.key;
    return lastChanges.current.filter((item) => item.list === list && item.option === key);
  }
  /** Writes the old value into the variant's own line, where it stays through close and reload. */
  function keep(kept: VariantChange) {
    if (!race || !values) return;
    const next = keepVariantValue(race, kept);
    const at = (options: unknown) =>
      (options as readonly RaceOption[] | undefined)?.findIndex(({ key }) => key === kept.option);
    const { text } = writeEntry(section, next, context);
    const printedLine = text.lines[kept.list]?.find((line) => line.from === at(next[kept.list]));
    const drafts = linesOf(values, kept.list);
    const index = drafts.findIndex((draft) => draft.from === at(base?.[kept.list]));
    if (printedLine && index >= 0) writeAt(kept.list, index, printedLine.text);
    // A variant no text can carry keeps it in the entry underneath the lines.
    else change({ ...printedDraft(section, next, context).values, [NAME]: nameOf(values) });
  }

  // ------------------------------------------------------------ YAML and lines

  const pendingRule = String(values?.[NEW_RULE] ?? '');
  function finishRuleFirst() {
    if (!pendingRule.trim()) return false;
    setFailure({
      line: 'write',
      label: 'Write a rule',
      index: 0,
      start: 0,
      end: pendingRule.length,
      message: 'Choose a rule for this text or clear it before continuing.',
      fixes: [],
    });
    focusField('write');
    return true;
  }
  function openYaml() {
    if (!values || finishRuleFirst()) return;
    const text = entryText(section, values);
    const read = readEntry(section, { ...text, name: text.name.trim() || 'New' }, context, base);
    if (!read.ok) {
      setAttempted('yaml');
      const first = read.problems[0];
      if (first) goTo(first);
      return;
    }
    setAttempted(null);
    setYamlOpen(true);
  }
  function openLines() {
    if (values && isYamlDraft(values)) {
      const read = readEntryYaml(section, yamlText, context);
      if (!read.ok) return;
      const name = String(read.entry.name ?? '');
      const checked = entrySchema(section).safeParse({ ...read.entry, name: name.trim() || 'New' });
      if (!checked.success) {
        setAttempted('save');
        return;
      }
      change({
        ...printedDraft(section, checked.data as EntryFields, context).values,
        [NAME]: name,
      });
    }
    setAttempted(null);
    setYamlOpen(false);
  }

  // ---------------------------------------------------------- saving and closing

  const busy = useRef(false);
  async function submit(another: boolean) {
    if (busy.current || !values || (scope && !working.loaded)) return;
    if (!asYaml && finishRuleFirst()) return;
    if (working.conflicts.length) {
      root.current?.querySelector<HTMLElement>('[aria-label="Changed elsewhere"] button')?.focus();
      return;
    }
    setFailure(null);
    let body: Record<string, unknown>;
    if (asYaml) {
      const read = readEntryYaml(section, yamlText, context);
      const checked = read.ok
        ? entrySchema(section).safeParse(entrySaveBody(section, read.entry, entry, context))
        : null;
      if (!checked?.success) {
        setAttempted('save');
        field('yaml')?.focus();
        return;
      }
      body = checked.data as Record<string, unknown>;
    } else {
      const read = readEntry(section, entryText(section, values), context, base);
      if (!read.ok) {
        setAttempted('save');
        const first = read.problems[0];
        if (first) goTo(first);
        return;
      }
      body = entrySaveBody(section, read.body, entry, context);
    }
    // The draft takes the wording the saved entry will print, so that typing
    // which continues during the save is compared with what was saved.
    const saved = printedDraft(section, { ...entry, ...body }, context).values;
    if (entry && draftValuesEqual(saved, latest)) {
      if (dirty && scope) await working.discard();
      onClose();
      return;
    }
    const typed = values;
    const typedAsYaml = isYamlDraft(values);
    busy.current = true;
    setSaving(true);
    // The draft is about to read as lines; keep the YAML on screen meanwhile.
    if (asYaml) setYamlOpen(true);
    put(saved);
    typedWhileSaving.current = {};
    let id = '';
    try {
      if (scope)
        await working.commit(async () => {
          id = await onSave(body);
        });
      else id = await onSave(body);
      const newer = typedWhileSaving.current;
      setAttempted(null);
      setYamlOpen(false);
      if (Object.keys(newer).length && entry) {
        // The newer text stays open as a draft of the entry just saved.
        if (typedAsYaml) put(editYaml(String(newer[YAML] ?? saved[YAML]), saved));
        return;
      }
      if (Object.keys(newer).length && scope) await working.discard();
      onSaved({
        id,
        name: String(body.name),
        another,
        values: saved,
        ...(Object.keys(newer).length ? { newer: { ...saved, ...newer } } : {}),
      });
    } catch (cause) {
      // Give back the author's own words, except where they were already changed again.
      const newer = typedWhileSaving.current ?? {};
      put(Object.fromEntries(Object.entries(typed).filter(([key]) => !Object.hasOwn(newer, key))));
      setFailure(
        cause instanceof LibraryEntryClash && !asYaml
          ? {
              line: body.key ? 'source' : 'name',
              label: body.key ? 'Source' : 'Name',
              index: 0,
              start: 0,
              end: body.key
                ? (linesOf(typed, 'source')[0]?.text.length ?? 0)
                : nameOf(typed).length,
              message: cause.message,
              fixes: [],
            }
          : libraryFormError(cause),
      );
    } finally {
      typedWhileSaving.current = null;
      busy.current = false;
      setSaving(false);
    }
  }
  function close(then: () => void) {
    tidy();
    if (scope) void working.closeWhenStored(then);
    else then();
  }
  useEffect(() => {
    if (!leave) return;
    leave.current = close;
    return () => {
      leave.current = null;
    };
  });
  const discard = useDiscardDraftConfirmation(working, {
    onDiscarded: () => {
      setAttempted(null);
      setFailure(null);
      setYamlOpen(false);
      setUntouched(false);
      // An abandoned new entry has nothing left to show.
      if (!entry) onClose();
    },
  });

  const entryName = nameOf(values ?? {});
  const place = useMemo(
    () => ({ context, section, entry: { ...base, name: entryName } }),
    [context, section, base, entryName],
  );

  if (!ready || !values)
    // Reading the stored draft takes a moment; reserve the entry's place.
    return <div aria-busy="true" className="card card-border min-h-96 bg-base-100" />;

  const offered = ENTRY_LINES[section].filter(
    (line) =>
      line.examples.length > 0 &&
      line.id !== 'access' &&
      entryLineEnabled(line.id, context) &&
      (publication || !PUBLICATION.includes(line.id)) &&
      (line.repeats || !itemsOf(line.id).length),
  );
  const helped = ENTRY_LINES[section].find(
    // A build plan offers its own examples, which keep their indentation.
    (line) =>
      line.id === focused &&
      line.id !== 'plan' &&
      line.examples.length &&
      entryLineEnabled(line.id, context),
  );
  const listed = typeof failure === 'object' && failure ? [...problems, failure] : problems;
  const hasAccess = publication && ENTRY_LINES[section].some((line) => line.id === 'access');
  const examples = helped && (
    <>
      <h4 className="font-semibold">Writing {helped.label.toLowerCase()}</h4>
      <dl className="mt-1 divide-y divide-base-300">
        {helped.examples.map((example) => (
          <div key={example.text} className="py-2">
            <dt className="font-medium whitespace-pre-line [overflow-wrap:anywhere]">
              {example.text}
            </dt>
            <dd className="text-sm text-base-content/75">{example.means}</dd>
          </div>
        ))}
      </dl>
    </>
  );
  const toFix = (listed.length > 0 || typeof failure === 'string') && (
    <div role="alert" className="max-h-[30dvh] overflow-y-auto py-1 text-sm">
      {listed.length > 0 && (
        <p className="font-semibold">
          {listed.length === 1 ? 'One thing' : `${listed.length} things`} to fix before{' '}
          {attempted === 'yaml' ? 'editing as YAML' : 'saving'}
        </p>
      )}
      <ul>
        {listed.map((problem) => (
          <li key={`${problem.line}.${problem.index}.${problem.start}.${problem.message}`}>
            <button
              type="button"
              className="link min-h-8 text-left text-error"
              onClick={() => goTo(problem)}
            >
              {problem.label}: {problem.message}
            </button>
          </li>
        ))}
      </ul>
      {typeof failure === 'string' && <p className="text-error">{failure}</p>}
    </div>
  );
  const status = (
    <DraftStatus
      draft={{ ...working, status: scope ? working.status : dirty ? 'dirty' : 'clean' }}
      className={back ? 'min-w-0 truncate' : 'mr-auto'}
    />
  );
  const save = (
    <button
      type="button"
      className={`btn btn-primary btn-sm ${back ? 'min-h-10' : ''}`}
      aria-label={back ? (entry ? 'Save changes' : `Add ${noun}`) : undefined}
      // Blurring a line can remove its examples and move this button before pointer-up.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void submit(false)}
      disabled={saving}
    >
      {saving
        ? 'Saving…'
        : back
          ? entry
            ? 'Save'
            : 'Add'
          : entry
            ? 'Save changes'
            : `Add ${noun}`}
    </button>
  );
  const discardLabel = entry ? 'Discard changes' : 'Discard draft';
  const menu = (
    <ActionMenu
      label={`More for ${nameOf(values).trim() || `the new ${noun}`}`}
      actions={[
        ...(back && !entry && scope
          ? [{ label: 'Add and start another', onSelect: () => void submit(true) }]
          : []),
        ...actions.filter((action) => !action.destructive),
        asYaml
          ? { label: 'Edit as lines', onSelect: openLines }
          : { label: 'Edit as YAML', onSelect: openYaml },
        ...(back && scope && dirty
          ? [{ label: discardLabel, onSelect: discard.requestDiscard, destructive: true }]
          : []),
        ...actions.filter((action) => action.destructive),
      ]}
    />
  );
  const access = hasAccess && !asYaml && (
    <AccessMenu
      className={back ? 'border-t border-base-300 pt-2' : '-ml-3'}
      declaration={section === 'maneuvers'}
      line={linesOf(values, 'access')[0]}
      context={context}
      onChange={(text) => {
        const [current] = linesOf(values, 'access');
        const had = rules.get('access')?.length;
        write('access', text ? [{ ...current, ...(had ? { from: 0 } : {}), text }] : []);
      }}
    />
  );
  const name = (
    <NameField
      value={asYaml ? yamlName(section, yamlText, context, nameOf(values)) : nameOf(values)}
      readOnly={asYaml}
      onChange={(text) => change({ [NAME]: text })}
    />
  );

  /** One line of the page as a field, or in words where only YAML can say it. */
  function renderLine(placed: PlacedLine, { text, index }: PrintedItem): ReactNode {
    const { line, lead, shared, inset } = placed;
    if (text === null) {
      const rule = rules.get(line.id)?.[index];
      const summary = base ? unwritableSummary(line, base, rule) : '';
      return (
        <div
          key={`rule.${line.id}.${index}`}
          className={`library-line flex flex-wrap items-baseline gap-x-2 ${inset ? 'library-inset' : ''}`}
        >
          <Lead>{lead ?? `${line.label}:`}</Lead>
          <span className="min-w-0 flex-1 basis-48">
            <MarkedText
              text={summary}
              clauses={base ? unwritableMark(line, base, rule, summary) : []}
              {...(links && { links })}
            />
          </span>
          <button type="button" className="link link-primary" onClick={openYaml}>
            Edit as YAML
          </button>
          <VariantNotes
            changes={flowing(line.id, index)}
            race={entryName}
            context={context}
            links={links}
            onKeep={keep}
          />
        </div>
      );
    }
    const drafts = values ? linesOf(values, line.id) : [];
    const keys = lineKeys.current[line.id] ?? [];
    lineKeys.current[line.id] = keys;
    while (keys.length < drafts.length) keys.push(newEditorId());
    keys.length = drafts.length;
    const from = drafts[index]?.from;
    const written = drafts.slice(0, index).filter((item) => item.text.trim()).length;
    const is = (item: EntryProblem) => item.line === line.id && item.index === written;
    // What was judged when a line was left stands only while this one says the same.
    const same = judged && linesOf(judged.values, line.id)[index]?.text === text;
    const field = (
      <EntryLineField
        {...placed}
        fieldKey={`${line.id}.${index}`}
        text={text}
        stored={from === undefined ? undefined : rules.get(line.id)?.[from]}
        place={place}
        problem={listed.find(is)}
        clash={same ? settled.find(is) : undefined}
        suggestions={suggestions.get(line.id) ?? NO_SUGGESTIONS}
        strip={back ? strip : null}
        panel={back ? panel : null}
        links={links}
        autoFocus={toFocus === `${line.id}.${index}`}
        onChange={(next) => writeAt(line.id, index, next)}
        onBlur={() => leftLine(line.id)}
        onEnter={() => focusField('write')}
      />
    );
    const figure = line.id === 'covers' && focused === 'covers' && index === 0 && (
      <CoverageFigure text={text} onChange={(next) => writeAt(line.id, index, next)} />
    );
    return shared ? (
      <div key={keys[index]} data-line={line.id} className="contents">
        {field}
        {figure}
      </div>
    ) : (
      <div
        key={keys[index]}
        data-line={line.id}
        className={`library-line library-line-field ${inset ? 'library-inset' : ''}`}
      >
        {field}
        {figure}
        {from !== undefined && (
          <VariantNotes
            changes={flowing(line.id, from)}
            race={entryName}
            context={context}
            links={links}
            onKeep={keep}
          />
        )}
      </div>
    );
  }

  return (
    <article
      ref={root}
      tabIndex={-1}
      aria-label={entry ? `Edit ${working.label}` : `New ${noun}`}
      className={`card card-border @container min-w-0 bg-base-100 outline-none ${draftAccentClass(dirty)}`}
      onFocus={(event) => {
        // Pressing the figure or blank paper lands on the page itself and changes nothing.
        // A link in the keyboard strip belongs to the line already being written.
        if (event.target === root.current || event.target.closest('[data-keyboard-strip]')) return;
        setFocused(event.target.closest<HTMLElement>('[data-line]')?.dataset.line ?? null);
        setToFocus(null);
      }}
      onBlur={(event) => {
        const to = event.relatedTarget;
        if (!root.current?.contains(to) && !to?.closest('[data-keyboard-strip]')) setFocused(null);
      }}
    >
      {back && (
        <EntryBar back={{ label: back.label, onBack: () => close(back.onBack) }} below={toFix}>
          {status}
          {menu}
          {save}
        </EntryBar>
      )}
      <div className="flex min-w-0 flex-col gap-3 p-4 sm:p-5">
        {working.conflicts.length > 0 && (
          <DraftConflictReview
            draft={{
              conflicts: working.conflicts,
              resolveConflict: (key, choice) => {
                const conflict = working.conflicts.find((item) => item.key === key);
                working.resolveConflict(key, choice);
                if (choice === 'mine' && conflict && Array.isArray(conflict.mine))
                  working.setValues({
                    [key]: rejoinLines(
                      conflict.mine as WrittenLine[],
                      (conflict.base ?? []) as WrittenLine[],
                      (conflict.theirs ?? []) as WrittenLine[],
                    ),
                  });
              },
            }}
            fieldLabels={draftFieldLabels(section)}
            formatValue={conflictText}
          />
        )}
        {asYaml ? (
          <>
            <header className="flex min-w-0 items-start gap-1">
              <div className="min-w-0 flex-1">{name}</div>
              {!back && menu}
            </header>
            <YamlEditor
              text={yamlText}
              problem={yamlProblem}
              onChange={(text) => change(editYaml(text, values))}
              onLines={openLines}
              onRestore={() => {
                setYamlOpen(false);
                change(dropYaml(values, latest));
              }}
            />
          </>
        ) : (
          <>
            <div className="relative min-w-0">
              <PrintedEntry
                section={section}
                title={name}
                buttons={!back && menu}
                itemsOf={(id) => (publication || !PUBLICATION.includes(id) ? itemsOf(id) : [])}
                editing
              >
                {renderLine}
              </PrintedEntry>
              <WriteRule
                lines={offered}
                onStart={begin}
                strip={back ? strip : null}
                text={pendingRule}
                onChange={(text) => change({ [NEW_RULE]: text })}
              />
              {!back && examples && <aside className="library-examples">{examples}</aside>}
            </div>
            <div data-entry-field="description" className="library-prose min-w-0">
              <RichTextEditor
                aria-label="Description"
                placeholder="What it is and what it does"
                value={String(values[DESCRIPTION] ?? '')}
                onChange={(text) => change({ [DESCRIPTION]: text })}
              />
            </div>
            {back && access}
          </>
        )}
      </div>

      {!back && (
        <div className="sticky bottom-0 z-10 rounded-b-box border-t border-base-300 bg-base-100 px-4 py-3 sm:px-5">
          {toFix}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {access}
            {status}
            {scope && dirty && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={discard.requestDiscard}
                disabled={saving}
              >
                {discardLabel}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => close(onClose)}>
              {scope ? 'Close' : 'Cancel'}
            </button>
            {!entry && scope && (
              <button
                type="button"
                className="btn btn-sm"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void submit(true)}
                disabled={saving}
              >
                Add and start another
              </button>
            )}
            {save}
          </div>
        </div>
      )}
      {back && !asYaml && focused && (
        <KeyboardStrip slot={setStrip} panel={setPanel} help={examplesOpen && examples}>
          {helped && (
            <button
              type="button"
              className="btn btn-ghost btn-sm min-h-10"
              aria-expanded={examplesOpen}
              onClick={() => setExamplesOpen((open) => !open)}
            >
              Examples
            </button>
          )}
        </KeyboardStrip>
      )}
      {scope && discard.dialog}
    </article>
  );
}

/** What each variant and form takes over from a change to its race, with a way to refuse it. */
function VariantNotes({
  changes,
  race,
  context,
  links,
  onKeep,
}: {
  changes: readonly VariantChange[];
  race: string;
  context: EntryContext;
  links: PartLinks | undefined;
  onKeep: (change: VariantChange) => void;
}) {
  if (!changes.length) return null;
  return (
    <ul className="library-variant-notes order-1 basis-full text-sm">
      {changes.map((change) => {
        const { before, after } = changeText(change, context);
        const value = (text: string, said: VariantChange['before']) => (
          <MarkedText
            text={text}
            clauses={wholeClause(
              text,
              said === undefined ? null : changeBreakdown(change, said, race),
            )}
            {...(links && { links })}
          />
        );
        const was = before !== null && value(before, change.before);
        const is = after !== null && value(after, change.after);
        return (
          <li
            key={`${change.part}.${before}.${after}`}
            className="flex flex-wrap items-center gap-x-3 py-0.5"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {before === null ? (
                <>{is} is added here too.</>
              ) : after === null ? (
                <>{was} is removed here too.</>
              ) : before === after ? (
                <>{was} gets its new explanation here too.</>
              ) : (
                <>
                  {was} → {is} here too.
                </>
              )}
            </span>
            <button
              type="button"
              className="link link-primary min-h-8 text-left"
              onClick={() => onKeep(change)}
            >
              {before === null
                ? `Leave out ${after} for ${change.name}`
                : before === after
                  ? `Keep the old one for ${change.name}`
                  : `Keep ${before} for ${change.name}`}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The entry's name as its heading, as wide as its words so that its rating can follow. */
function NameField({
  value,
  readOnly,
  onChange,
}: {
  value: string;
  readOnly: boolean;
  onChange: (text: string) => void;
}) {
  const shape =
    'col-start-1 row-start-1 m-0 min-w-0 border-0 p-0 font-display text-2xl leading-snug font-semibold whitespace-pre-wrap [overflow-wrap:anywhere]';
  return (
    <span className="library-name inline-grid min-w-24 max-w-full">
      <span aria-hidden="true" className={`${shape} invisible`}>
        {value || 'Name'}
        {'\u200b'}
      </span>
      <textarea
        aria-label="Name"
        data-entry-field="name"
        rows={1}
        placeholder="Name"
        autoComplete="off"
        maxLength={160}
        readOnly={readOnly}
        className={`${shape} w-0 min-w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-base-content/50 read-only:opacity-70`}
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\s*\n\s*/g, ' '))}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
        }}
      />
    </span>
  );
}

function EntryLineField({
  line,
  fieldKey,
  text,
  stored,
  place,
  problem,
  clash,
  ...field
}: {
  line: EntryLine;
  fieldKey: string;
  text: string;
  stored: unknown;
  place: MarkPlace;
  /** Found by reading the whole entry when it was to be saved. */
  problem: EntryProblem | undefined;
  /** A contradiction with another line, found when a line was left. */
  clash: EntryProblem | undefined;
  wide: boolean;
  panel: HTMLElement | null;
  links: PartLinks | undefined;
  lead: string | null;
  named: ':' | ',' | null;
  before: string;
  after: string;
  shared: boolean;
  strip: HTMLElement | null;
  suggestions: readonly RuleSuggestion[];
  autoFocus: boolean;
  onChange: (text: string) => void;
  onBlur: () => void;
  onEnter: () => void;
}) {
  const own = useMemo(() => markLine(line, text, place, stored), [line, text, place, stored]);
  const found = problem ?? clash;
  const clauses: readonly Clause[] =
    found && !own.some((clause) => clause.problem) ? withProblem(text, own, found) : own;
  if (line.id === 'plan')
    return (
      <PlanField
        text={text}
        context={place.context}
        problem={found}
        submitted={problem !== undefined}
        fieldKey={fieldKey}
        autoFocus={field.autoFocus}
        strip={field.strip}
        panel={field.panel}
        links={field.links}
        suggestions={field.suggestions}
        onChange={field.onChange}
        onBlur={field.onBlur}
      />
    );
  return (
    <RuleLine
      {...field}
      label={line.label}
      fieldKey={fieldKey}
      text={text}
      rows={line.block ?? false}
      // The body figure opens below it.
      lift={line.id === 'covers'}
      clauses={clauses}
      submitted={problem !== undefined}
    />
  );
}

/** The whole entry as YAML, for what no line can say and for copying entries around. */
function YamlEditor({
  text,
  problem,
  onChange,
  onLines,
  onRestore,
}: {
  text: string;
  problem: string | null;
  onChange: (text: string) => void;
  onLines: () => void;
  onRestore: () => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <textarea
        aria-label="Entry as YAML"
        aria-invalid={problem !== null}
        aria-describedby={problem ? id : undefined}
        data-entry-field="yaml"
        className="textarea w-full min-w-0 font-mono text-sm"
        rows={20}
        spellCheck={false}
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
      {problem && (
        <p id={id} role="alert" className="text-error [overflow-wrap:anywhere]">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm" onClick={onLines} disabled={problem !== null}>
          Edit as lines
        </button>
        {problem && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onRestore}>
            Drop the YAML changes
          </button>
        )}
      </div>
    </div>
  );
}

function yamlName(
  section: LibrarySectionKey,
  text: string,
  context: EntryContext,
  otherwise: string,
): string {
  const read = readEntryYaml(section, text, context);
  return read.ok && entryKeys(section).includes('name') && typeof read.entry.name === 'string'
    ? read.entry.name
    : otherwise;
}

function conflictText(_field: string, value: unknown): ReactNode {
  if (Array.isArray(value))
    return value.length ? (
      (value as WrittenLine[]).map((line) => <p key={`${line.from}.${line.text}`}>{line.text}</p>)
    ) : (
      <em>Not written</em>
    );
  if (value === undefined || value === null || value === '') return <em>Empty</em>;
  return typeof value === 'string' ? value : stringify(value);
}
