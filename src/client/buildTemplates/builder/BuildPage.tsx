/**
 * Overview → Points → Build from template: pick a plan, answer its choices,
 * review the exact price and apply it once, online or offline
 * (docs/proposals/build-templates.md §5–§8).
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { BuildEvaluation } from '../../../shared/domain/buildTemplates/contract.ts';
import {
  canAdoptLibraryEntry,
  canPlayerSelectLibraryEntry,
  preferredLibraryEditions,
} from '../../../shared/domain/libraryIdentity.ts';
import type { BuildReviewV1 } from '../../../shared/schemas/buildTemplate.ts';
import type { CharacterDetail } from '../../../shared/schemas/character.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import {
  DraftStatus,
  draftAccentClass,
  useDiscardDraftConfirmation,
} from '../../drafts/DraftUi.tsx';
import { draftValuesEqual } from '../../drafts/draftValues.ts';
import { useDraftSummaries } from '../../drafts/useDraftIndicators.ts';
import { useWorkingDraft } from '../../drafts/useWorkingDraft.ts';
import { useCharacterAccessLocal } from '../../features/characters/useCharacterAccess.ts';
import { useCharacterDetail } from '../../features/characters/useCharacterDetail.ts';
import { useEntryContext } from '../../features/library/useEntryContext.ts';
import { type LocalLibrary, useLocalLibrary } from '../../features/library/useLocalLibrary.ts';
import { useConnectionStatus } from '../../hooks/useConnectionStatus.ts';
import { DRAFT_FIELD_CLASS } from '../../hooks/useDraftField.ts';
import { useFlashState } from '../../hooks/useFlashState.ts';
import { useToasts } from '../../lib/toast.tsx';
import { readUserIdFromToken } from '../../lib/tokenStore.ts';
import { flashBus, makeFlashKey } from '../../sync/flashBus.ts';
import {
  BUILD_DRAFT_KIND,
  BuildReviewStaleError,
  BuildUnavailableError,
  applyBuild,
  buildDraftScope,
  newApplicationId,
  previewBuild,
} from '../drafts/index.ts';
import { type ReviewLine, printedTarget } from './LineControls.tsx';
import { ISSUE_ATTRIBUTE, PlanChoices, blocking } from './PlanChoices.tsx';
import { ChangeList, CostStrip, ReviewDetail, reductions } from './Review.tsx';
import { planNodes, withLiveClaims, withoutOutdated } from './answers.ts';
import { EMPTY_BUILDER, reviewInputs } from './workingAnswers.ts';

type Template = LocalLibrary['buildTemplates'][number];

export const buildFlashKey = (characterId: string) =>
  makeFlashKey('character_build_application', characterId, 'entry');

/** Restricted entries are the campaign owner's alone. */
function visibleLibrary(library: LocalLibrary, owner: boolean): LocalLibrary {
  if (owner) return library;
  return Object.fromEntries(
    Object.entries(library).map(([section, rows]) => [
      section,
      (rows as readonly { restricted?: boolean | undefined }[]).filter((row) => !row.restricted),
    ]),
  ) as unknown as LocalLibrary;
}

export function BuildPage() {
  const { id = '' } = useParams<{ id: string }>();
  const userId = readUserIdFromToken();
  const character = useCharacterDetail(id);
  const access = useCharacterAccessLocal(character, userId ?? undefined);
  const campaignId = character?.campaignId ?? null;
  const library = useLocalLibrary(campaignId);
  const owner = access.campaign?.ownerId === userId;
  const visible = useMemo(
    () => (library ? visibleLibrary(library, owner) : undefined),
    [library, owner],
  );
  const [search] = useSearchParams();
  const templateId = search.get('template');

  if (
    character === undefined ||
    (character && character.id !== id) ||
    access.accessPending ||
    !visible
  )
    return <p className="text-muted">Loading…</p>;
  const sheet = `/characters/${id}`;
  if (!character || !access.canWrite || access.isMinimal || !campaignId) {
    return (
      <div className="mx-auto max-w-[860px] space-y-3">
        <p role="alert" className="alert alert-warning">
          {!character
            ? 'This character is not available on this device.'
            : !campaignId
              ? 'Build templates come from a campaign. Add this character to one first.'
              : 'You can no longer edit this character.'}
        </p>
        <Link to={character ? sheet : '/characters'} className="btn btn-sm btn-ghost">
          {character ? 'Back to sheet' : 'Back to characters'}
        </Link>
      </div>
    );
  }
  const template = templateId
    ? visible.buildTemplates.find((t) => t.id === templateId && canAdoptLibraryEntry(t))
    : undefined;
  return (
    <div className="mx-auto max-w-[860px]">
      {templateId && template ? (
        <Builder
          key={`${userId}:${campaignId}:${character.id}:${template.id}`}
          character={character}
          campaignId={campaignId}
          campaignTechLevel={access.campaign?.techLevel ?? null}
          template={template}
          library={visible}
        />
      ) : (
        <Picker
          character={character}
          campaignName={access.campaign?.name ?? ''}
          library={visible}
          owner={owner}
          unavailable={templateId !== null}
        />
      )}
    </div>
  );
}

function Heading({
  back,
  label,
  name,
  closeWhenStored,
}: {
  back: string;
  label: string;
  name: string;
  closeWhenStored?: (close: () => void) => Promise<void>;
}) {
  const navigate = useNavigate();
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <Link
        to={back}
        className="link link-primary flex items-center gap-1 text-sm no-underline"
        onClick={(event) => {
          if (
            !closeWhenStored ||
            event.button !== 0 ||
            event.metaKey ||
            event.altKey ||
            event.ctrlKey ||
            event.shiftKey
          )
            return;
          event.preventDefault();
          void closeWhenStored(() => navigate(back));
        }}
      >
        <AppIcon name="chevronRight" size={16} className="rotate-180" />
        {label}
      </Link>
      <span className="font-name min-w-0 text-right text-xl [overflow-wrap:anywhere]">{name}</span>
    </div>
  );
}

function Picker({
  character,
  campaignName,
  library,
  owner,
  unavailable,
}: {
  character: CharacterDetail;
  campaignName: string;
  library: LocalLibrary;
  owner: boolean;
  unavailable: boolean;
}) {
  const [query, setQuery] = useState('');
  const [allSources, setAllSources] = useState(false);
  const drafts = useDraftSummaries({ characterId: character.id, kind: BUILD_DRAFT_KIND });
  const drafted = new Set(drafts?.map((draft) => draft.entityId));
  const available = library.buildTemplates.filter(
    owner ? canAdoptLibraryEntry : canPlayerSelectLibraryEntry,
  );
  const preferred = preferredLibraryEditions(available, library.sources);
  const needle = query.trim().toLowerCase();
  const shown = (allSources ? available : preferred).filter((t) =>
    t.name.toLowerCase().includes(needle),
  );
  return (
    <>
      <Heading back={`/characters/${character.id}`} label="Overview" name={character.name} />
      <section className="card rounded-box border border-base-300 bg-base-100">
        <header className="stat-band flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 sm:px-5">
          <h1 className="font-display text-xl font-semibold">Build templates</h1>
          <span className="text-sm text-base-content/70">{campaignName}</span>
        </header>
        <div className="card-body gap-3 p-4 sm:p-5">
          {unavailable && (
            <p role="alert" className="alert alert-warning alert-soft">
              This build template is no longer available.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <input
              className="input input-sm min-w-0 flex-1"
              placeholder="Search templates"
              aria-label="Search build templates"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {preferred.length < available.length && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-pressed={allSources}
                onClick={() => setAllSources(!allSources)}
              >
                Other sources
              </button>
            )}
          </div>
          {shown.length === 0 ? (
            <p className="py-3 text-base-content/70">
              {available.length === 0
                ? 'No build templates in this campaign.'
                : 'No templates match your search.'}
            </p>
          ) : (
            <ul className="divide-y divide-base-300 rounded-box border border-base-300">
              {shown.map((template) => {
                const choices = template.plan.nodes.filter(
                  (n) => n.kind === 'choose' || n.kind === 'spend',
                ).length;
                return (
                  <li key={template.id}>
                    <Link
                      to={`?template=${template.id}`}
                      className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-base-200"
                    >
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <span className="font-semibold">{template.name}</span>
                        <span className="block text-sm text-base-content/70">
                          {[
                            choices > 0 && `${choices} ${choices === 1 ? 'choice' : 'choices'}`,
                            template.source,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        {drafted.has(template.id) && (
                          <span className="block text-sm text-primary">Unsaved changes</span>
                        )}
                      </span>
                      <span className="num font-semibold">
                        {template.printedPoints == null
                          ? 'Varies'
                          : `${template.printedPoints} pts`}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}

interface Preview {
  key: string;
  evaluation?: BuildEvaluation;
  unavailable?: string;
}

interface Confirmation {
  review: BuildReviewV1;
  values: typeof EMPTY_BUILDER;
  locationKey: string;
}

function Builder({
  character,
  campaignId,
  campaignTechLevel,
  template,
  library,
}: {
  character: CharacterDetail;
  campaignId: string;
  campaignTechLevel: number | null;
  template: Template;
  library: LocalLibrary;
}) {
  const toasts = useToasts();
  const navigate = useNavigate();
  const location = useLocation();
  const { online } = useConnectionStatus();
  const [search] = useSearchParams();
  const context = useEntryContext(library);
  const draft = useWorkingDraft({
    scope: buildDraftScope(campaignId, character.id, template.id),
    latest: EMPTY_BUILDER,
    label: `Build: ${template.name}`,
  });
  const [editorKey, setEditorKey] = useState(0);
  const discard = useDiscardDraftConfirmation(draft, {
    onDiscarded: () => setEditorKey((key) => key + 1),
  });
  const values = draft.values;
  const answers = values?.answers;
  const inputs = useMemo(
    () => (values ? reviewInputs(template.plan, values) : undefined),
    [template.plan, values],
  );
  const selected = inputs?.selected;
  const unfinished = inputs?.unfinished;
  const reviewing = search.get('step') === 'review';
  // One attempt: it fixes the ids of purchases the review proposes.
  const [applicationId, setApplicationId] = useState(newApplicationId);
  const key = JSON.stringify([applicationId, selected]);
  const preview = useLiveQuery(async (): Promise<Preview> => {
    if (!selected) return { key };
    try {
      return {
        key,
        evaluation: await previewBuild({
          characterId: character.id,
          templateId: template.id,
          answers: selected,
          applicationId,
        }),
      };
    } catch (error) {
      if (!(error instanceof BuildUnavailableError)) throw error;
      return { key, unavailable: error.message };
    }
  }, [key]);
  const review = preview?.evaluation?.review;
  const pending = preview?.key !== key;

  // Consent belongs to the exact review on screen: any change, and leaving, clears it.
  const [confirmed, setConfirmed] = useState<Confirmation | null>(null);
  if (
    confirmed &&
    (!reviewing ||
      unfinished ||
      pending ||
      confirmed.locationKey !== location.key ||
      !draftValuesEqual(confirmed.review, review) ||
      !draftValuesEqual(confirmed.values, values))
  )
    setConfirmed(null);

  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState<BuildReviewV1 | null>(null);
  if (applied && !reviewing) setApplied(null);
  const [stale, setStale] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const { flashProps, trigger } = useFlashState(undefined);
  useEffect(
    () =>
      flashBus.subscribe(buildFlashKey(character.id), (event) => {
        setApplied(null);
        setApplicationId(newApplicationId());
        setRefused(event.reason);
        // The answers are back: show them beside the reason.
        navigate({ search: `?template=${template.id}` }, { replace: true });
        trigger();
      }),
    [character.id, template.id, navigate, trigger],
  );

  const body = useRef<HTMLDivElement>(null);
  const to = (step: 'choices' | 'review') =>
    navigate(
      { search: `?template=${template.id}${step === 'review' ? '&step=review' : ''}` },
      { state: location.state, replace: step === 'choices' && reviewing },
    );
  const problems = review?.issues.filter(blocking) ?? [];
  const deviations = review?.lines.filter((line) => line.deviation).length ?? 0;
  const nodes = planNodes(template.plan);
  const labelOf = (line: ReviewLine) => {
    if (line.label !== line.nodeId) return line.label;
    const node = nodes.get(line.nodeId);
    return node && 'target' in node ? printedTarget(node.target, context) : line.label;
  };

  function toReview() {
    const first = body.current?.querySelector<HTMLElement>(`[${ISSUE_ATTRIBUTE}]`);
    // A problem of the whole build has no line to fix: the review explains it.
    const onLine = problems.some((issue) => issue.nodeId && issue.nodeId !== template.plan.root);
    if (unfinished || (onLine && first)) {
      first?.scrollIntoView({ block: 'center' });
      first?.focus({ preventScroll: true });
      return;
    }
    setStale(false);
    to('review');
    window.scrollTo({ top: 0 });
  }

  async function apply() {
    if (
      !selected ||
      !values ||
      review?.state !== 'ready' ||
      unfinished ||
      pending ||
      applying ||
      (review.creationConfirmationRequired && !confirmed)
    )
      return;
    setApplying(true);
    setStale(false);
    setRefused(null);
    try {
      let stored = false;
      await draft.closeWhenStored(() => {
        stored = true;
      });
      if (!stored) {
        setConfirmed(null);
        return;
      }
      const draftChanges: Record<string, unknown> = {};
      for (const field of draft.dirtyFields)
        draftChanges[field] = values[field as keyof typeof values];
      await applyBuild({
        characterId: character.id,
        templateId: template.id,
        answers: selected,
        draftChanges,
        review,
        applicationId,
        stillBeingCreated: review.creationConfirmationRequired && !!confirmed,
      });
      setApplied(review);
      setApplicationId(newApplicationId());
    } catch (error) {
      setConfirmed(null);
      if (error instanceof BuildReviewStaleError) setStale(true);
      else
        toasts.push(
          `Couldn't apply ${template.name} — ${error instanceof Error ? error.message : 'unknown error'}`,
          { kind: 'error' },
        );
      trigger();
    } finally {
      setApplying(false);
    }
  }

  const list = `/characters/${character.id}/build`;
  const step = applied ? 'Applied' : reviewing ? 'Review' : 'Choices';
  const header = (
    <header className="stat-band flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 sm:px-5">
      <h1 className="font-display text-xl font-semibold [overflow-wrap:anywhere]">
        {template.name}
      </h1>
      <span className="text-sm text-base-content/70">
        {[step, template.source].filter(Boolean).join(' · ')}
      </span>
    </header>
  );

  if (applied) {
    return (
      <>
        <Heading back={list} label="Build templates" name={character.name} />
        <section className="card overflow-hidden rounded-box border border-base-300 bg-base-100">
          {header}
          <div className="card-body gap-3 p-4 sm:p-5">
            <output className={`alert alert-soft ${online ? 'alert-success' : 'alert-info'}`}>
              {online ? (
                <strong>Changes applied.</strong>
              ) : (
                <span>
                  <strong>Offline.</strong> Changes are on this device. They’ll be sent when you
                  reconnect.
                </span>
              )}
            </output>
            <ChangeList review={applied} characterId={character.id} done />
          </div>
          <footer className="flex justify-end border-t border-base-300 px-4 py-3 sm:px-5">
            <Link className="btn btn-sm btn-primary" to={`/characters/${character.id}`}>
              Close
            </Link>
          </footer>
        </section>
      </>
    );
  }

  const unavailable = !pending ? preview?.unavailable : undefined;
  const outdated = answers?.decisions.some((a) => !nodes.has(a.nodeId)) ?? false;
  return (
    <>
      {reviewing ? (
        <Heading back={`${list}?template=${template.id}`} label="Choices" name={character.name} />
      ) : (
        <Heading
          back={list}
          label="Build templates"
          name={character.name}
          closeWhenStored={draft.closeWhenStored}
        />
      )}
      <section
        className={`card overflow-hidden rounded-box border border-base-300 bg-base-100 ${DRAFT_FIELD_CLASS} ${draftAccentClass(draft.dirty)}`}
        {...flashProps}
      >
        {header}
        <CostStrip review={review} />
        <div ref={body} className="card-body gap-3 p-4 sm:p-5">
          {refused && (
            <p role="alert" className="alert alert-soft alert-error">
              <span>
                <strong>Couldn’t apply {template.name}.</strong> {refused} The sheet was restored
                and your choices are kept.
              </span>
            </p>
          )}
          {stale && (
            <p role="alert" className="alert alert-soft alert-warning">
              This build changed since you reviewed it. Check the changes, then apply again.
            </p>
          )}
          {unavailable && (
            <p role="alert" className="alert alert-soft alert-warning">
              {unavailable}
            </p>
          )}
          {!values || !answers || (!review && !unavailable) ? (
            <p className="text-muted">Loading…</p>
          ) : reviewing && unfinished ? (
            <p role="alert" className="alert alert-soft alert-warning">
              Go back to choices to finish or cancel the unfinished purchase.
            </p>
          ) : reviewing && review ? (
            <>
              {review.state === 'unchanged' && (
                <output className="alert alert-soft alert-success">
                  <span>
                    <strong>Already satisfied.</strong> No purchases need to change.
                  </span>
                </output>
              )}
              {review.state === 'blocked' && (
                <div role="alert" className="alert alert-soft alert-error">
                  <ul>
                    {problems.map((issue) => (
                      <li key={`${issue.nodeId}:${issue.message}`}>{issue.message}</li>
                    ))}
                  </ul>
                </div>
              )}
              <ChangeList review={review} characterId={character.id} />
              <ReviewDetail review={review} labelOf={labelOf} />
              {review.state === 'ready' && review.creationConfirmationRequired && (
                <label className="flex items-start gap-3 border-t border-base-300 pt-3">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-primary shrink-0"
                    checked={confirmed !== null}
                    disabled={pending || applying}
                    onChange={(event) =>
                      setConfirmed(
                        event.target.checked ? { review, values, locationKey: location.key } : null,
                      )
                    }
                  />
                  <span className="min-w-0">
                    <span className="font-semibold">This character is still being created</span>
                    <span className="block text-sm text-base-content/70">{reductions(review)}</span>
                  </span>
                </label>
              )}
            </>
          ) : (
            answers && (
              <>
                <label className="flex items-start gap-3 border-b border-base-300 pb-3">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-primary shrink-0"
                    checked={answers.mode === 'combine'}
                    onChange={(event) =>
                      draft.setField('answers', {
                        ...answers,
                        mode: event.target.checked ? 'combine' : 'build',
                      })
                    }
                  />
                  <span>
                    <span className="font-semibold">Combine with current character</span>
                    <span className="block text-sm text-base-content/70">
                      Keep the higher scores and compatible training.
                    </span>
                  </span>
                </label>
                {outdated && (
                  <button
                    type="button"
                    className="btn btn-sm btn-soft self-start"
                    onClick={() =>
                      draft.setValues({
                        answers: withLiveClaims(
                          template.plan,
                          withoutOutdated(answers, template.plan),
                        ),
                        edits: values.edits.filter((edit) => nodes.has(edit.nodeId)),
                        parked: values.parked.filter((answer) => nodes.has(answer.nodeId)),
                      })
                    }
                  >
                    Clear outdated choices
                  </button>
                )}
                <PlanChoices
                  key={editorKey}
                  plan={template.plan}
                  answers={answers}
                  edits={values.edits}
                  setEdits={(edits) => draft.setField('edits', edits)}
                  parked={values.parked}
                  setParked={(parked) => draft.setField('parked', parked)}
                  lines={review?.lines ?? []}
                  changes={review?.changes ?? []}
                  issues={review?.issues ?? []}
                  library={library}
                  context={context}
                  character={character}
                  campaignTechLevel={campaignTechLevel}
                  change={(next) => {
                    setRefused(null);
                    draft.setField('answers', withLiveClaims(template.plan, next));
                  }}
                />
                {template.description && (
                  <p className="border-t border-base-300 pt-3 text-sm whitespace-pre-line">
                    {template.description}
                  </p>
                )}
              </>
            )
          )}
        </div>
        <footer className="flex flex-wrap items-center gap-2 border-t border-base-300 px-4 py-3 sm:px-5">
          <span aria-live="polite" className="min-w-0 flex-1 text-sm">
            {!reviewing && problems.length > 0 && (
              <span className="text-error">
                {problems.length} {problems.length === 1 ? 'problem' : 'problems'}
                {deviations > 0 && ' · '}
              </span>
            )}
            {!reviewing && deviations > 0 && (
              <span className="text-primary">
                {deviations} {deviations === 1 ? 'deviation' : 'deviations'}
              </span>
            )}
            {!reviewing && unfinished && (
              <span className="block text-error">Finish or cancel the unfinished purchase.</span>
            )}
            <DraftStatus draft={draft} />
          </span>
          {draft.dirty && !reviewing && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={discard.requestDiscard}>
              Discard changes
            </button>
          )}
          {!reviewing ? (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!review || pending}
              onClick={toReview}
            >
              {unfinished || review?.state === 'blocked' ? 'Review problems' : 'Review changes'}
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => to('choices')}>
                Back to choices
              </button>
              {review?.state === 'unchanged' && !unfinished ? (
                <Link className="btn btn-sm btn-primary" to={`/characters/${character.id}`}>
                  Close
                </Link>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={
                    review?.state !== 'ready' ||
                    unfinished ||
                    pending ||
                    applying ||
                    (review.creationConfirmationRequired && !confirmed)
                  }
                  onClick={() => void apply()}
                >
                  Apply changes
                </button>
              )}
            </>
          )}
        </footer>
      </section>
      {discard.dialog}
    </>
  );
}
