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
import type {
  EntryContext,
  EntryFields,
  EntryLine,
  EntryProblem,
  WrittenLine,
} from '../../../shared/domain/entryText/contract.ts';
import { readEntry } from '../../../shared/domain/entryText/entryText.ts';
import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import type { RuleRead } from '../../../shared/domain/ruleText.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import { RichTextEditor } from '../../components/markdown/RichTextEditor.tsx';
import {
  DraftConflictReview,
  DraftStatus,
  draftAccentClass,
  useDiscardDraftConfirmation,
} from '../../drafts/DraftUi.tsx';
import { type DraftValues, draftValuesEqual } from '../../drafts/draftValues.ts';
import { useWorkingDraft } from '../../drafts/useWorkingDraft.ts';
import { AccessSentence } from './AccessSentence.tsx';
import { ActionMenu, type MenuAction } from './ActionMenu.tsx';
import { CoverageFigure } from './CoverageFigure.tsx';
import { RuleLine, type RuleSuggestion } from './RuleLine.tsx';
import { WriteRule } from './WriteRule.tsx';
import { newEditorId } from './editorId.ts';
import { entryKeys, entrySchema } from './editorSchema.ts';
import {
  DESCRIPTION,
  NAME,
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
import { linksIn, unwritableSummary } from './entrySummaries.ts';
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
/** An emptied line goes away once the click that left it has landed. */
const TIDY_DELAY_MS = 200;
const UNREAD: RuleRead<unknown> = { ok: true, value: null, links: [] };

export function EntryEditor({
  section,
  entry,
  library,
  campaignId,
  start,
  publication = true,
  actions = [],
  onSave,
  onSaved,
  onClose,
  leave,
}: {
  section: LibrarySectionKey;
  /** The saved entry, or null for a new one. */
  entry: EntryFields | null;
  library: LocalLibrary;
  /** The campaign whose library keeps the draft. Without one it lives as long as the editor. */
  campaignId: string | null;
  start?: EntryStart | undefined;
  /** False where the entry has no book or readers of its own, as in a sheet's own effect. */
  publication?: boolean;
  actions?: readonly MenuAction[];
  /** Resolves to the entry's id once it is stored on this device. */
  onSave: (body: Record<string, unknown>) => Promise<string>;
  onSaved: (saved: SavedEntry) => void;
  onClose: () => void;
  /** Lets the page finish storing the draft before it shows something else. */
  leave?: RefObject<((then: () => void) => void) | null>;
}) {
  const { noun } = sectionInfo(section);
  const context = useEntryContext(library);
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
  /** The YAML shown before anything in it was changed. */
  const [openedYaml, setOpenedYaml] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [toFocus, setToFocus] = useState<string | null>(
    start?.focus && start.focus !== 'name' ? `${start.focus}.0` : null,
  );
  const [examplesOpen, setExamplesOpen] = useState(false);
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
  const unwritable = useMemo(
    () => (base === entry ? printed.unwritable : printedDraft(section, base, context).unwritable),
    [base, entry, printed, section, context],
  );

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
  const yamlProblem = useMemo(() => {
    if (!asYaml) return null;
    const read = readEntryYaml(section, yamlText, context);
    if (!read.ok) return read.error;
    if (!attempted) return null;
    const checked = entrySchema(section).safeParse(entrySaveBody(section, read.entry, entry));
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
    if (start && name instanceof HTMLInputElement) name.select();
  }, [ready]);

  // --------------------------------------------------------------------- lines

  const write = (id: string, next: readonly WrittenLine[]) => change({ [lineField(id)]: next });
  function begin(line: EntryLine, text: string) {
    const drafts = values ? linesOf(values, line.id) : [];
    const hadRule = !line.repeats && rules.get(line.id)?.length;
    // A line written again keeps the details its rule had.
    write(line.id, [...drafts, hadRule ? { text, from: 0 } : { text }]);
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

  // ------------------------------------------------------------ YAML and lines

  function openYaml() {
    if (!values) return;
    const text = entryText(section, values);
    const read = readEntry(section, { ...text, name: text.name.trim() || 'New' }, context, base);
    if (!read.ok) {
      setAttempted('yaml');
      const first = read.problems[0];
      if (first) goTo(first);
      return;
    }
    setAttempted(null);
    setOpenedYaml(entryYaml(section, { ...base, ...read.body, name: text.name }, context));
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
    setOpenedYaml(null);
  }

  // ---------------------------------------------------------- saving and closing

  const busy = useRef(false);
  async function submit(another: boolean) {
    if (busy.current || !values || (scope && !working.loaded)) return;
    if (working.conflicts.length) {
      root.current?.querySelector<HTMLElement>('[aria-label="Changed elsewhere"] button')?.focus();
      return;
    }
    setFailure(null);
    let body: Record<string, unknown>;
    if (asYaml) {
      const read = readEntryYaml(section, yamlText, context);
      const checked = read.ok
        ? entrySchema(section).safeParse(entrySaveBody(section, read.entry, entry))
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
      body = entrySaveBody(section, read.body, entry);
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
      setOpenedYaml(null);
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
      setOpenedYaml(null);
      setUntouched(false);
      // An abandoned new entry has nothing left to show.
      if (!entry) onClose();
    },
  });

  if (!ready || !values)
    // Reading the stored draft takes a moment; reserve the entry's place.
    return <div aria-busy="true" className="card card-border min-h-96 bg-base-100" />;

  const shownLines = ENTRY_LINES[section].filter(
    ({ id }) => id !== 'access' && (publication || (id !== 'source' && id !== 'edition')),
  );
  const offered = shownLines.filter(
    (line) =>
      line.examples.length > 0 &&
      !unwritable.includes(line.id) &&
      (line.repeats || !linesOf(values, line.id).length),
  );
  const helped =
    shownLines.find((line) => line.id === focused && line.examples.length) ??
    shownLines.find((line) => line.examples.length);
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

  return (
    <article
      ref={root}
      tabIndex={-1}
      aria-label={entry ? `Edit ${working.label}` : `New ${noun}`}
      className={`card card-border @container min-w-0 bg-base-100 outline-none ${draftAccentClass(dirty)}`}
    >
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
        <div className="flex min-w-0 items-start gap-2">
          <input
            type="text"
            aria-label="Name"
            data-entry-field="name"
            placeholder="Name"
            autoComplete="off"
            maxLength={160}
            readOnly={asYaml}
            className="min-w-0 flex-1 border-b border-base-300 bg-transparent px-2 pb-1 font-display text-2xl font-semibold outline-none placeholder:text-base-content/50 focus:border-primary read-only:opacity-70"
            value={asYaml ? yamlName(section, yamlText, context, nameOf(values)) : nameOf(values)}
            onFocus={() => setFocused(null)}
            onChange={(event) => change({ [NAME]: event.target.value })}
          />
          <ActionMenu
            label={`More for ${nameOf(values).trim() || `the new ${noun}`}`}
            actions={[
              ...actions.filter((action) => !action.destructive),
              asYaml
                ? { label: 'Edit as lines', onSelect: openLines }
                : { label: 'Edit as YAML', onSelect: openYaml },
              ...actions.filter((action) => action.destructive),
            ]}
          />
        </div>

        {asYaml ? (
          <YamlEditor
            text={yamlText}
            problem={yamlProblem}
            onChange={(text) => change(editYaml(text, values))}
            onLines={openLines}
            onRestore={() => {
              setOpenedYaml(null);
              change(dropYaml(values, latest));
            }}
          />
        ) : (
          <div className="grid min-w-0 gap-6 @2xl:grid-cols-[minmax(0,1fr)_15rem]">
            <div className="flex min-w-0 flex-col gap-1">
              {shownLines.map((line) => {
                const drafts = linesOf(values, line.id);
                if (!drafts.length)
                  return unwritable.includes(line.id) && base ? (
                    <p key={line.id} className="flex flex-wrap items-baseline gap-x-2 px-2 py-0.5">
                      <b className="font-semibold">{line.label}:</b>
                      <span className="min-w-0 flex-1 basis-48">
                        {unwritableSummary(line, base)}
                      </span>
                      <button type="button" className="link link-primary" onClick={openYaml}>
                        Edit as YAML
                      </button>
                    </p>
                  ) : null;
                const keys = lineKeys.current[line.id] ?? [];
                lineKeys.current[line.id] = keys;
                while (keys.length < drafts.length) keys.push(newEditorId());
                keys.length = drafts.length;
                return drafts.map((draft, index) => {
                  const written = drafts.slice(0, index).filter((item) => item.text.trim()).length;
                  return (
                    <div key={keys[index]}>
                      <EntryLineField
                        line={line}
                        fieldKey={`${line.id}.${index}`}
                        text={draft.text}
                        stored={
                          draft.from === undefined ? undefined : rules.get(line.id)?.[draft.from]
                        }
                        context={context}
                        problem={listed.find(
                          (item) => item.line === line.id && item.index === written,
                        )}
                        suggestions={suggestions.get(line.id) ?? NO_SUGGESTIONS}
                        autoFocus={toFocus === `${line.id}.${index}`}
                        onChange={(text) =>
                          write(
                            line.id,
                            linesOf(now.current ?? values, line.id).map((item, at) =>
                              at === index ? { ...item, text } : item,
                            ),
                          )
                        }
                        onFocus={() => {
                          setFocused(line.id);
                          setToFocus(null);
                        }}
                        onBlur={() => setTimeout(tidy, TIDY_DELAY_MS)}
                        onEnter={() => field('write')?.focus()}
                      />
                      {line.id === 'covers' && focused === 'covers' && index === 0 && (
                        <CoverageFigure
                          text={draft.text}
                          onChange={(text) =>
                            write(line.id, [
                              { ...(linesOf(now.current ?? values, line.id)[0] ?? draft), text },
                            ])
                          }
                        />
                      )}
                    </div>
                  );
                });
              })}
              <WriteRule lines={offered} onStart={begin} />
            </div>
            <aside className="hidden min-w-0 border-l border-base-300 pl-5 @2xl:block">
              {examples}
            </aside>
          </div>
        )}

        {!asYaml && (
          <div data-entry-field="description" className="min-w-0" onFocus={() => setFocused(null)}>
            <RichTextEditor
              aria-label="Description"
              placeholder="What it is and what it does"
              value={String(values[DESCRIPTION] ?? '')}
              onChange={(text) => change({ [DESCRIPTION]: text })}
            />
          </div>
        )}
        {!asYaml && hasAccess && (
          <AccessSentence
            line={linesOf(values, 'access')[0]}
            context={context}
            onChange={(text) => {
              const [current] = linesOf(values, 'access');
              const had = rules.get('access')?.length;
              write('access', text ? [{ ...current, ...(had ? { from: 0 } : {}), text }] : []);
            }}
          />
        )}
      </div>

      <div className="sticky bottom-0 z-10 rounded-b-box border-t border-base-300 bg-base-100 px-4 py-3 sm:px-5">
        {(listed.length > 0 || typeof failure === 'string') && (
          <div role="alert" className="mb-3 max-h-[35dvh] overflow-y-auto text-sm">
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
        )}
        {!asYaml && helped && (
          // Pressing this must not take the caret out of the line it explains.
          <div className="mb-2 @2xl:hidden" onPointerDown={(event) => event.preventDefault()}>
            {examplesOpen && <div className="mb-2 max-h-[40dvh] overflow-y-auto">{examples}</div>}
            <button
              type="button"
              className="link text-sm"
              aria-expanded={examplesOpen}
              onClick={() => setExamplesOpen((open) => !open)}
            >
              {examplesOpen ? 'Hide examples' : `Examples of ${helped.label.toLowerCase()}`}
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <DraftStatus
            draft={{ ...working, status: scope ? working.status : dirty ? 'dirty' : 'clean' }}
            className="mr-auto"
          />
          {scope && dirty && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={discard.requestDiscard}
              disabled={saving}
            >
              {entry ? 'Discard changes' : 'Discard draft'}
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => close(onClose)}>
            {scope ? 'Close' : 'Cancel'}
          </button>
          {!entry && scope && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void submit(true)}
              disabled={saving}
            >
              Add and start another
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void submit(false)}
            disabled={saving}
          >
            {saving ? 'Saving…' : entry ? 'Save changes' : `Add ${noun}`}
          </button>
        </div>
      </div>
      {scope && discard.dialog}
    </article>
  );
}

function EntryLineField({
  line,
  fieldKey,
  text,
  stored,
  context,
  problem,
  ...field
}: {
  line: EntryLine;
  fieldKey: string;
  text: string;
  stored: unknown;
  context: EntryContext;
  /** Found by reading the whole entry, such as a contradiction with another line. */
  problem: EntryProblem | undefined;
  suggestions: readonly RuleSuggestion[];
  autoFocus: boolean;
  onChange: (text: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onEnter: () => void;
}) {
  const own = useMemo(() => {
    if (!text.trim()) return UNREAD;
    const read = line.read(text, context, stored);
    return read.ok ? { ...read, links: linksIn(line, text, context) } : read;
  }, [line, text, context, stored]);
  return (
    <RuleLine
      {...field}
      label={line.label}
      fieldKey={fieldKey}
      text={text}
      rows={line.block ?? false}
      read={own.ok && problem ? { ok: false, problem } : own}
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
