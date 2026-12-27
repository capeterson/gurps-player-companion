import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import {
  COMBAT_OPTIONS,
  type CombatOptionKey,
  type CombatOptionSource,
  type CombatOptions,
  combatOptionCitation,
} from '../../../../../shared/domain/combatOptions.ts';
import {
  canAdoptLibraryEntry,
  canonicalLibraryKey,
} from '../../../../../shared/domain/libraryIdentity.ts';
import { MANEUVER_CATALOG, maneuverByKey } from '../../../../../shared/domain/maneuverCatalog.ts';
import {
  catalogOptionAvailable,
  maneuverProcedures,
} from '../../../../../shared/domain/maneuvers.ts';
import { campaignCombatOptions } from '../../../../../shared/schemas/campaign.ts';
import type { CharacterDetail } from '../../../../../shared/schemas/character.ts';
import type { LibrarySourceOut } from '../../../../../shared/schemas/libraryMetadata.ts';
import {
  type LibraryManeuverOut,
  type ManeuverMechanics,
  type ManeuverProcedure,
  type ManeuverSelection,
  maneuverLabel,
} from '../../../../../shared/schemas/maneuver.ts';
import { QueryReadError } from '../../../../components/ui/QueryReadError.tsx';
import { getLocalDb } from '../../../../db/dexie.ts';
import {
  DraftStatus,
  type WorkingDraft,
  draftAccentClass,
  draftValuesEqual,
  useDiscardDraftConfirmation,
  useDraftSession,
  useWorkingDraft,
} from '../../../../drafts/index.ts';
import { useConnectionStatus } from '../../../../hooks/useConnectionStatus.ts';
import { DRAFT_FIELD_CLASS } from '../../../../hooks/useDraftField.ts';
import { type UseFlashStateReturn, useFlashState } from '../../../../hooks/useFlashState.ts';
import { flashBus, makeFlashKey } from '../../../../sync/flashBus.ts';
import type { ManeuverProposal } from '../../../../sync/localManeuvers.ts';
import { newClientId } from '../../../../sync/outbox.ts';
import { useDeclareManeuver } from '../useCombatPatch.ts';

type WaitResponse = NonNullable<Extract<ManeuverProposal, { kind: 'catalog' }>['wait']>['response'];
const responses: readonly WaitResponse[] = ['attack', 'feint', 'all_out_attack', 'ready'];
type Choice =
  | { kind: 'custom' }
  | { kind: 'campaign'; id: string; revision: number; variant: string | null }
  | {
      kind: 'catalog';
      key: string;
      variant: string | null;
      source?: CombatOptionSource | undefined;
      trigger: string;
      response: WaitResponse | '';
      responseVariant: string | null;
    };
// Only the user's changes persist. The committed choice is read live and is
// the fallback for an empty draft, never a copy of the saved rule or guide.
const emptyDraft = { choice: null as Choice | null, custom: null as string | null };
type SubmittedDraft = typeof emptyDraft & { id: string; queued: boolean };
const draftBaseline = { ...emptyDraft, submitted: null as SubmittedDraft | null };
const catalogChoice = (key: string): Extract<Choice, { kind: 'catalog' }> => ({
  kind: 'catalog',
  key,
  variant: null,
  trigger: '',
  response: '',
  responseVariant: null,
});
function savedChoice(selection: ManeuverSelection | null): Choice | null {
  if (!selection || selection.kind === 'clear') return null;
  if (selection.kind === 'custom') return { kind: 'custom' };
  if (selection.kind === 'campaign')
    return {
      kind: 'campaign',
      id: selection.definitionId,
      revision: selection.definitionRevision,
      variant: selection.variant ?? null,
    };
  return {
    ...catalogChoice(selection.key),
    variant: selection.variant ?? null,
    source: selection.source,
    trigger: selection.wait?.trigger ?? '',
    response: selection.wait?.response ?? '',
    responseVariant: selection.wait?.variant ?? null,
  };
}

interface ManeuverReferenceData {
  policy: CombatOptions | undefined;
  rows: LibraryManeuverOut[];
  sources: Map<string, LibrarySourceOut>;
  pending: Set<string>;
  inaccessible: Set<string>;
}

interface ManeuverChoicesModel {
  draft: WorkingDraft<typeof draftBaseline>;
  edit(patch: Partial<typeof emptyDraft>): void;
  submit(
    proposal: ManeuverProposal,
    submitted: typeof emptyDraft | null,
    close: () => void,
  ): Promise<void>;
  data: ManeuverReferenceData | null;
  campaignId: string | null;
  current: ManeuverSelection | null;
  legacy: string | null;
  summary: string;
  accessibleSummary: string;
  canWrite: boolean;
  saving: boolean;
  defended: boolean | null;
  setDefended(defended: boolean): void;
  resetWaitAnswer(): void;
  online: boolean;
  issue: string | null;
  readError: Error | null | undefined;
  retry(): void;
  flash: UseFlashStateReturn;
  distinct(entry: LibraryManeuverOut): string;
  citationFor(entry: LibraryManeuverOut): string;
}

export function useManeuverChoices(
  character: CharacterDetail,
  characterWritable: boolean,
  enabled: boolean,
): ManeuverChoicesModel {
  const { guest, accountId: viewerId } = useDraftSession();
  const canWrite = characterWritable && !guest;
  const campaignId = character.campaignId ?? null;
  const assignment = character.maneuverAssignment ?? 0;
  const scopeKey = `${character.id}:${campaignId}:${assignment}`;
  const [readRetry, retry] = useState(0);
  const read = useLiveQuery(async () => {
    if (!campaignId || !enabled) return null;
    try {
      const db = getLocalDb();
      const data = await db.transaction(
        'r',
        [db.campaigns, db.campaignLibraryManeuvers, db.campaignLibrarySources, db.outbox],
        async () => {
          const campaign = await db.campaigns.get(campaignId);
          if (!campaign) return null;
          const rows = await db.campaignLibraryManeuvers
            .where('campaignId')
            .equals(campaignId)
            .toArray();
          const [sources, queued] = await Promise.all([
            rows.some((row) => row.sourceId)
              ? db.campaignLibrarySources.where('campaignId').equals(campaignId).toArray()
              : [],
            rows.length
              ? db.outbox
                  .where('entityId')
                  .anyOf(rows.map(({ id }) => id))
                  .filter(
                    (op) =>
                      op.entityClass === 'campaign_library_maneuver' &&
                      ['pending', 'in_flight', 'transient_retry'].includes(op.status),
                  )
                  .toArray()
              : [],
          ]);
          const deleted = new Set(
            queued.filter((op) => op.command === 'delete').map((op) => op.entityId),
          );
          const inaccessible = new Set<string>();
          if (guest || !viewerId || campaign.ownerId !== viewerId) {
            for (const row of rows) if (row.restricted) inaccessible.add(row.id);
          }
          return {
            inaccessible,
            policy: campaignCombatOptions.safeParse(campaign.houseRules?.combatOptions).data,
            rows: rows
              .filter((entry) => !inaccessible.has(entry.id) && !deleted.has(entry.id))
              .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
            sources: new Map(sources.map((source) => [source.id, source])),
            pending: new Set(queued.map((op) => op.entityId)),
          };
        },
      );
      return { campaignId, viewerId, guest, data, error: null };
    } catch (error) {
      return {
        campaignId,
        viewerId,
        guest,
        data: null,
        error: error instanceof Error ? error : new Error('Please try again.'),
      };
    }
  }, [campaignId, enabled, readRetry, viewerId, guest]);
  const lastRead = useRef<typeof read>(undefined);
  const matchingRead =
    read?.campaignId === campaignId && read.viewerId === viewerId && read.guest === guest
      ? read
      : undefined;
  if (matchingRead && !matchingRead.error) lastRead.current = matchingRead;
  const cached = lastRead.current;
  const data =
    (matchingRead?.error
      ? cached?.campaignId === campaignId && cached.viewerId === viewerId && cached.guest === guest
        ? cached.data
        : null
      : matchingRead?.data) ?? null;
  const { online } = useConnectionStatus();
  const selection = character.combat?.maneuverSelection ?? null;
  const bound =
    selection?.kind === 'campaign'
      ? selection
      : selection?.kind === 'catalog'
        ? selection.scope
        : undefined;
  const scopeMatches =
    !bound || (bound.campaignId === campaignId && bound.assignment === assignment);
  const knownRestrictedWithoutAccess =
    selection?.kind === 'campaign' &&
    (data?.inaccessible.has(selection.definitionId) ||
      (!data &&
        cached?.campaignId === campaignId &&
        cached.data?.rows.some((row) => row.id === selection.definitionId && row.restricted)));
  const current = scopeMatches && !knownRestrictedWithoutAccess ? selection : null;
  const [priorDefense, setPriorDefense] = useState<{
    declarationId: string;
    defended: boolean;
  } | null>(null);
  const legacy = !selection ? (character.combat?.maneuver ?? null) : null;
  const display = current && current.kind !== 'clear' ? current.label : legacy;
  const draft = useWorkingDraft({
    scope: canWrite
      ? {
          characterId: character.id,
          campaignId,
          kind: 'combat.maneuver',
          target: { creationKey: String(assignment) },
        }
      : null,
    latest: draftBaseline,
    label: 'Maneuver',
    persistDelayMs: 0,
  });
  const declare = useDeclareManeuver(character);
  const edits = useRef(0);
  const [issue, setIssue] = useState<{ scopeKey: string; text: string } | null>(null);
  const [savingScope, setSavingScope] = useState<string | null>(null);
  const operation = useRef<{ id: string; scopeKey: string; edit: number; done: boolean } | null>(
    null,
  );
  const latest = useRef({ draft, scopeKey, canWrite });
  latest.current = { draft, scopeKey, canWrite };
  const flashKey = makeFlashKey('character_combat', character.id, 'maneuverSelection');
  const flash = useFlashState(flashKey);
  useEffect(
    () =>
      flashBus.subscribe(flashKey, (event) => {
        const pending = operation.current;
        const active = latest.current;
        if (!active.canWrite) return;
        if (
          pending &&
          event.operationId &&
          (pending.scopeKey !== active.scopeKey || event.operationId !== pending.id)
        )
          return;
        setIssue({ scopeKey: active.scopeKey, text: event.reason });
      }),
    [flashKey],
  );

  // The rejection journal and outbox removal commit together. The working draft
  // carries only this account's choices and raw input, keyed by operation ID,
  // so an offline refusal can be recovered after navigation or browser restart.
  const submittedDraft = canWrite ? draft.values?.submitted : null;
  const submittedId = submittedDraft?.id;
  const outcome = useLiveQuery(async () => {
    if (!submittedId || !viewerId) return null;
    const db = getLocalDb();
    return db
      .transaction('r', [db.outbox, db.rejectionToasts], async () => {
        const [queued, rejected] = await Promise.all([
          db.outbox.get(submittedId),
          db.rejectionToasts.get(submittedId),
        ]);
        const reason =
          rejected?.userId === viewerId &&
          rejected.entityId === character.id &&
          rejected.fieldPath === 'maneuverSelection' &&
          !rejected.redacted
            ? rejected.reason
            : null;
        return { id: submittedId, queued: !!queued, reason };
      })
      .catch(() => null);
  }, [submittedId, viewerId, character.id]);
  const rejection = outcome?.id === submittedId ? outcome?.reason : null;
  useEffect(() => {
    if (savingScope === scopeKey || !submittedDraft || !outcome || outcome.id !== submittedDraft.id)
      return;
    const active = latest.current;
    const values = active.draft.values;
    if (values?.submitted?.id !== submittedDraft.id || !active.canWrite) return;
    if (outcome.reason) {
      if (
        !draftValuesEqual(values.choice, submittedDraft.choice) ||
        values.custom !== submittedDraft.custom
      )
        active.draft.setValues({ choice: submittedDraft.choice, custom: submittedDraft.custom });
    } else if (submittedDraft.queued && !outcome.queued) {
      active.draft.setField('submitted', null);
    }
  }, [outcome, submittedDraft, savingScope, scopeKey]);

  function edit(patch: Partial<typeof emptyDraft>) {
    edits.current++;
    setIssue(null);
    draft.setValues({ ...patch, submitted: null });
  }
  async function submit(
    proposal: ManeuverProposal,
    submitted: typeof emptyDraft | null,
    close: () => void,
  ) {
    if (
      !canWrite ||
      !draft.loaded ||
      (operation.current?.scopeKey === scopeKey && !operation.current.done)
    )
      return;
    const pending = { id: newClientId(), scopeKey, edit: edits.current, done: false };
    const snapshot = submitted && { ...submitted, id: pending.id, queued: false };
    operation.current = pending;
    setSavingScope(scopeKey);
    setIssue(null);
    try {
      if (snapshot) {
        // Do not enqueue ahead of the only durable copy of raw input. If the
        // process stops here, the visible working draft has not been cleared.
        draft.setField('submitted', snapshot);
        let stored = false;
        await draft.closeWhenStored(() => {
          stored = true;
        });
        if (!stored) throw new Error('The declaration draft could not be stored on this device.');
      }
      if (latest.current.scopeKey !== scopeKey || !latest.current.canWrite) return;
      await declare(proposal, pending.id);
      if (latest.current.scopeKey !== scopeKey || !latest.current.canWrite) return;
      if (pending.edit === edits.current) {
        draft.setValues({
          ...(snapshot
            ? { choice: null, ...(proposal.kind === 'custom' ? { custom: null } : {}) }
            : {}),
          submitted: snapshot ? { ...snapshot, queued: true } : null,
        });
        await draft.closeWhenStored(() => {
          if (pending.edit === edits.current && latest.current.scopeKey === scopeKey) close();
        });
      }
    } catch (error) {
      if (latest.current.scopeKey === scopeKey && latest.current.canWrite) {
        if (pending.edit === edits.current) draft.setField('submitted', null);
        setIssue({ scopeKey, text: error instanceof Error ? error.message : 'Please try again.' });
      }
    } finally {
      pending.done = true;
      if (operation.current === pending) setSavingScope(null);
    }
  }
  const known =
    current?.kind === 'campaign'
      ? data?.rows.find((entry) => entry.id === current.definitionId)
      : undefined;
  const distinct = (entry: LibraryManeuverOut) => {
    const duplicates =
      data?.rows.filter(
        (row) => canonicalLibraryKey(row.name) === canonicalLibraryKey(entry.name),
      ) ?? [];
    if (duplicates.length < 2) return '';
    const detail = citationFor(entry);
    const matches = duplicates.filter((row) => citationFor(row) === detail);
    return ` · ${[detail, matches.length > 1 ? `Entry ${matches.findIndex((row) => row.id === entry.id) + 1}` : ''].filter(Boolean).join(' · ')}`;
  };
  function citationFor(entry: LibraryManeuverOut) {
    const source = entry.sourceId ? data?.sources.get(entry.sourceId) : undefined;
    return [entry.sourceLocator || entry.source || source?.abbreviation, source?.edition]
      .filter(Boolean)
      .join(' · ');
  }
  const variant =
    current?.kind === 'catalog' || current?.kind === 'campaign' ? current.variantLabel : null;
  const source =
    current?.kind === 'campaign'
      ? 'Campaign'
      : current?.kind === 'custom'
        ? 'Custom'
        : current?.kind === 'catalog'
          ? current.source
            ? 'Published options'
            : 'Standard'
          : '';
  const summary = display
    ? `${display}${variant ? ` — ${variant}` : ''}${known ? distinct(known) : ''}`
    : 'None';
  return {
    draft,
    edit,
    submit,
    data,
    campaignId,
    current,
    legacy,
    summary,
    accessibleSummary: `${summary}${source ? ` (${source})` : ''}`,
    canWrite,
    saving: savingScope === scopeKey,
    online,
    issue: (issue?.scopeKey === scopeKey ? issue.text : null) ?? rejection ?? null,
    defended:
      current && priorDefense?.declarationId === current.declarationId
        ? priorDefense.defended
        : null,
    setDefended: (defended) => {
      if (current) setPriorDefense({ declarationId: current.declarationId, defended });
    },
    resetWaitAnswer: () => setPriorDefense(null),
    readError: matchingRead?.error,
    retry: () => retry((n) => n + 1),
    flash,
    distinct,
    citationFor,
  };
}

function Mechanics({ mechanics }: { mechanics?: ManeuverMechanics | null | undefined }) {
  if (!mechanics) return null;
  const { movement, defense, attack } = mechanics;
  const attackSummary =
    attack &&
    [
      {
        none: 'None',
        any: 'Any ready attack',
        melee: 'Melee',
        ranged: 'Ranged',
        move_and_attack: 'Use Move and Attack limits',
        table: 'Resolve at the table',
      }[attack.mode],
      attack.skillBonus === undefined
        ? ''
        : `${attack.skillBonus > 0 ? '+' : ''}${attack.skillBonus} to skill`,
      attack.swingThrustBonus &&
        {
          all_out_strong: 'Strong damage',
          committed_strong: 'Committed Strong damage',
          defensive: 'Reduced damage',
        }[attack.swingThrustBonus],
    ]
      .filter(Boolean)
      .join('; ');
  const defenses = [
    defense?.unavailable?.length ? `No ${defense.unavailable.join(', ')}` : '',
    defense?.bonus
      ? `${defense.bonus.amount > 0 ? '+' : ''}${defense.bonus.amount} ${defense.bonus.kind}`
      : '',
    defense?.penalty ? `${defense.penalty} to defenses` : '',
    defense?.retreat === false ? 'No retreat' : '',
    defense?.source &&
      {
        not_attacking_source: 'Check the attacking weapon or limb',
        parry_not_attacking_source: 'No Parry with the attacking weapon or limb',
        committed_attack: 'Check the attacking weapon, limb, or kick',
        expanded_move_and_attack: 'Check the attacking arm, shield, cloak, or other body part',
        table: 'Resolve the defending source at the table',
      }[defense.source],
  ]
    .filter(Boolean)
    .join('; ');
  return (
    <dl className="space-y-1 text-xs">
      {movement && (
        <div>
          <dt className="inline font-semibold">Movement: </dt>
          <dd className="inline">
            {
              {
                none: 'None',
                step: 'Step',
                two_steps: 'Two Steps',
                half: 'Half Move',
                full: 'Full Move',
              }[movement.allowance]
            }
            {movement.forwardOnly ? ', forward only' : ''}
          </dd>
        </div>
      )}
      {attackSummary && (
        <div>
          <dt className="inline font-semibold">Attack: </dt>
          <dd className="inline">{attackSummary}</dd>
        </div>
      )}
      {defenses && (
        <div>
          <dt className="inline font-semibold">Defenses: </dt>
          <dd className="inline">{defenses}</dd>
        </div>
      )}
    </dl>
  );
}

const procedureTiming = {
  declaration: 'At declaration',
  action: 'During the action',
  defense: 'When defending',
  carryover: 'Follow-up',
  trigger: 'On trigger',
} satisfies Record<ManeuverProcedure['phase'], string>;
const procedureOrder = {
  next: 'Next',
  simultaneous: 'At the same time',
  substitution: 'In place of another action',
  on_success: 'On success',
  on_failure: 'On failure',
} satisfies Record<NonNullable<ManeuverProcedure['relation']>, string>;

type CitedProcedure = ManeuverProcedure & { option?: CombatOptionKey; citation?: string };

function ProcedureList({ title, steps }: { title?: string; steps: readonly CitedProcedure[] }) {
  if (!steps.length) return null;
  const repeated = new Map<string, number>();
  return (
    <div className="space-y-1">
      {title && <h4 className="font-semibold">{title}</h4>}
      <ol className="list-decimal space-y-2 pl-5">
        {steps.map((step) => {
          const identity = JSON.stringify(step);
          const occurrence = (repeated.get(identity) ?? 0) + 1;
          repeated.set(identity, occurrence);
          const qualifiers = [
            step.relation && procedureOrder[step.relation],
            step.target && `Target: ${step.target}`,
            step.inputs?.length && `Inputs: ${step.inputs.join(', ')}`,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li key={`${identity}:${occurrence}`}>
              {step.option && (
                <p className="font-semibold">
                  {COMBAT_OPTIONS[step.option].label}
                  {step.citation && ` (${step.citation})`}
                </p>
              )}
              <p className="text-xs font-semibold">
                {procedureTiming[step.phase]} — {step.operation}
              </p>
              {qualifiers && <p className="text-xs">{qualifiers}</p>}
              <p className="whitespace-pre-wrap">{step.guidance}</p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function ManeuverChoices({
  id: uid,
  model,
  close,
}: { id: string; model: ManeuverChoicesModel; close: () => void }) {
  const { draft, current, legacy, data, canWrite, saving, defended, setDefended, edit, submit } =
    model;
  const [reference, setReference] = useState<Choice | null>(null);
  const [validation, setValidation] = useState(false);
  const currentWait = current?.kind === 'catalog' ? current.wait : undefined;
  const waitFinished = !!currentWait?.triggerId;
  const waitResponse = currentWait && maneuverByKey.get(currentWait.response);
  const waitResponseVariant = waitResponse?.variants?.find(
    ({ key }) => key === currentWait?.variant,
  );
  const waitResponseName = waitResponse
    ? `${waitResponse.name}${waitResponseVariant ? ` — ${waitResponseVariant.name}` : ''}`
    : null;
  const accepted = savedChoice(current);
  const choice = reference ?? (canWrite ? draft.values?.choice : null) ?? accepted;
  const custom = draft.values?.custom ?? (current?.kind === 'custom' ? current.label : '');
  const dirty = draft.dirtyFields.has('choice') || draft.dirtyFields.has('custom');
  const discard = useDiscardDraftConfirmation(
    { ...draft, dirty },
    { onDiscarded: () => setValidation(false) },
  );
  const entry = choice?.kind === 'catalog' ? maneuverByKey.get(choice.key) : undefined;
  const policy = data?.policy;
  const campaign =
    data && choice?.kind === 'campaign'
      ? data.rows.find(
          (row) =>
            row.id === choice.id &&
            row.revision === choice.revision &&
            (draft.values?.choice || reference || !data.pending.has(row.id)),
        )
      : undefined;
  const catalogVariants =
    entry?.variants?.filter((item) => catalogOptionAvailable(item, policy)) ?? [];
  const catalogVariant =
    choice?.kind === 'catalog'
      ? catalogVariants.find(({ key }) => key === choice.variant)
      : undefined;
  const publishedProcedures = entry
    ? maneuverProcedures(entry.key, policy, catalogVariant?.key)
    : [];
  const variantOption = catalogVariant?.option ?? entry?.option;
  const staleSource =
    choice?.kind === 'catalog' &&
    (variantOption ? !choice.source || choice.source !== policy?.[variantOption] : !!choice.source);
  const campaignVariant =
    choice?.kind === 'campaign'
      ? campaign?.variants?.find(({ key }) => key === choice.variant)
      : undefined;
  const currentDefinition =
    data && current?.kind === 'campaign'
      ? data.rows.find(
          (row) =>
            row.id === current.definitionId &&
            row.revision === current.definitionRevision &&
            !data.pending.has(row.id),
        )
      : undefined;
  const currentCatalog = current?.kind === 'catalog' ? maneuverByKey.get(current.key) : undefined;
  const currentVariant =
    current?.kind === 'catalog'
      ? currentCatalog?.variants?.find((item) => item.key === current.variant)
      : undefined;
  const currentOption = currentVariant?.option ?? currentCatalog?.option;
  const matchingSource =
    !currentOption || (current?.kind === 'catalog' && policy?.[currentOption] === current.source);
  const currentCampaignChoice =
    current?.kind === 'campaign' &&
    data?.rows.some(
      (row) =>
        row.id === current.definitionId &&
        row.revision === current.definitionRevision &&
        canAdoptLibraryEntry(row),
    );
  const responseVariants =
    choice?.kind === 'catalog' && choice.response === 'all_out_attack'
      ? (maneuverByKey.get(choice.response)?.variants?.filter(({ option }) => !option) ?? [])
      : [];
  const variantRequired = !!(entry?.requiredVariant || campaign?.variants?.length);
  const staleVariant = choice?.kind === 'catalog' && !!choice.variant && !catalogVariant;
  const unavailable =
    choice?.kind === 'campaign'
      ? !campaign || !canAdoptLibraryEntry(campaign)
      : choice?.kind === 'catalog' &&
        (!entry || !catalogOptionAvailable(entry, policy) || staleVariant || staleSource);
  const customResult = maneuverLabel.safeParse(custom);
  const customError = !customResult.success
    ? custom.trim()
      ? 'Use 80 characters or fewer.'
      : 'Enter a maneuver.'
    : null;
  const waitError =
    choice?.kind === 'catalog' && choice.key === 'wait'
      ? !choice.trigger.trim()
        ? 'Enter a Wait trigger.'
        : choice.trigger.trim().length > 500
          ? 'Use 500 characters or fewer.'
          : !choice.response
            ? 'Choose a Wait response.'
            : responseVariants.length && !choice.responseVariant
              ? 'Choose a Wait response variant.'
              : null
      : null;
  const missingVariant = variantRequired && !(catalogVariant || campaignVariant);
  const proposal: ManeuverProposal | null =
    unavailable || missingVariant || waitError
      ? null
      : choice?.kind === 'custom' && customResult.success
        ? { kind: 'custom', label: customResult.data }
        : choice?.kind === 'campaign' && campaign
          ? {
              kind: 'campaign',
              definition: campaign,
              ...(campaignVariant ? { variant: campaignVariant.key } : {}),
            }
          : choice?.kind === 'catalog'
            ? {
                kind: 'catalog',
                key: choice.key,
                ...(catalogVariant ? { variant: catalogVariant.key } : {}),
                ...(choice.source ? { source: choice.source } : {}),
                ...(choice.key === 'wait' && choice.response
                  ? {
                      wait: {
                        trigger: choice.trigger.trim(),
                        response: choice.response,
                        ...(choice.responseVariant ? { variant: choice.responseVariant } : {}),
                      },
                    }
                  : {}),
              }
            : null;
  const redeclare =
    !!proposal &&
    !!accepted &&
    !!choice &&
    choice.kind === accepted.kind &&
    ((proposal.kind === 'custom' &&
      current?.kind === 'custom' &&
      proposal.label === current.label) ||
      (proposal.kind === 'campaign' &&
        current?.kind === 'campaign' &&
        proposal.definition.id === current.definitionId &&
        proposal.definition.revision === current.definitionRevision &&
        proposal.variant === current.variant) ||
      (proposal.kind === 'catalog' &&
        current?.kind === 'catalog' &&
        proposal.key === current.key &&
        proposal.variant === current.variant &&
        matchingSource &&
        proposal.wait?.trigger === currentWait?.trigger &&
        proposal.wait?.response === currentWait?.response &&
        proposal.wait?.variant === currentWait?.variant));
  const choose = (next: Choice, referenceOnly = false) => {
    setValidation(false);
    if (canWrite && !referenceOnly) {
      setReference(null);
      edit({ choice: draftValuesEqual(next, accepted) ? null : next });
    } else setReference(next);
  };
  const name = (key: string) => maneuverByKey.get(key)?.name ?? '';
  const chooseCatalog = (key: string) => {
    const option = maneuverByKey.get(key)?.option;
    choose(
      accepted?.kind === 'catalog' &&
        accepted.key === key &&
        matchingSource &&
        (!currentVariant || catalogOptionAvailable(currentVariant, policy))
        ? accepted
        : { ...catalogChoice(key), source: option ? policy?.[option] : undefined },
    );
  };
  const button = (
    label: string,
    selected: boolean,
    onClick: () => void,
    description?: string,
    accessibleLabel?: string,
  ) => (
    <button
      type="button"
      className={`btn btn-sm min-h-11 h-auto max-w-full py-1 text-left [overflow-wrap:anywhere] ${selected ? 'btn-primary' : 'btn-outline'}`}
      aria-current={selected ? 'true' : undefined}
      aria-label={accessibleLabel}
      onClick={onClick}
    >
      <span>
        {label}
        {description && <span className="block text-xs font-normal">{description}</span>}
      </span>
    </button>
  );
  const variants = (
    items: readonly { key: string; name: string }[],
    value: string | null,
    onChange: (key: string) => void,
    label: string,
    base?: string,
    referenceOnly = !canWrite,
  ) =>
    referenceOnly ? (
      <div className="space-y-1">
        <p className="font-semibold">{label}</p>
        <div className="flex flex-wrap gap-2">
          {base && button(base, value === null, () => onChange(''))}
          {items.map((item) => (
            <div key={item.key}>
              {button(item.name, value === item.key, () => onChange(item.key))}
            </div>
          ))}
        </div>
      </div>
    ) : (
      <fieldset
        className="space-y-1"
        data-maneuver-validation={label}
        tabIndex={-1}
        aria-describedby={validation && missingVariant ? `${uid}-validation` : undefined}
      >
        <legend className="font-semibold">{label}</legend>
        <div className="flex flex-wrap gap-x-3">
          {base && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                className="radio radio-primary radio-sm"
                name={`${uid}-${label}`}
                checked={value === null}
                onChange={() => onChange('')}
              />
              {base}
            </label>
          )}
          {items.map((item) => (
            <label key={item.key} className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                className="radio radio-primary radio-sm"
                name={`${uid}-${label}`}
                checked={value === item.key}
                onChange={() => onChange(item.key)}
              />
              {item.name}
            </label>
          ))}
        </div>
      </fieldset>
    );
  function declareChoice() {
    setValidation(true);
    if (!proposal) {
      const target =
        choice?.kind === 'custom'
          ? 'Custom maneuver'
          : missingVariant
            ? 'Variant'
            : waitError?.includes('trigger') || waitError?.includes('500')
              ? 'Wait trigger'
              : waitError?.includes('variant')
                ? 'Response variant'
                : 'Wait response';
      document
        .getElementById(uid)
        ?.querySelector<HTMLElement>(`[data-maneuver-validation="${target}"]`)
        ?.focus();
      return;
    }
    void submit(
      proposal,
      { choice, custom: proposal.kind === 'custom' ? custom : (draft.values?.custom ?? null) },
      close,
    );
  }
  const baseMechanics = campaign?.mechanics ?? entry?.mechanics;
  const variantMechanics = campaignVariant?.mechanics ?? catalogVariant?.mechanics;
  const mechanics = {
    ...baseMechanics,
    ...variantMechanics,
    ...(baseMechanics?.defense && variantMechanics?.defense
      ? { defense: { ...baseMechanics.defense, ...variantMechanics.defense } }
      : {}),
  };
  const selectedCatalogGuide = entry && (!entry.option || catalogOptionAvailable(entry, policy));
  const variantSource = choice?.kind === 'catalog' && choice.source;
  const publishedCitation =
    variantOption && variantSource ? combatOptionCitation(variantOption, variantSource) : null;
  return (
    <div
      id={uid}
      className={`space-y-3 text-sm [overflow-wrap:anywhere] ${draftAccentClass(canWrite && dirty)}`}
    >
      <div>
        <p>
          <strong>Current:</strong> {model.accessibleSummary}
        </p>
        {legacy && (
          <p className="text-xs text-base-content/70">
            Legacy declaration.{' '}
            {legacy.trim().toLowerCase() === 'wait'
              ? 'Enter a trigger and response to declare again.'
              : /^all-out (attack|defense)$/i.test(legacy.trim())
                ? 'Choose a variant to declare again.'
                : 'Choose a maneuver to record a new declaration.'}
          </p>
        )}
        {current?.kind === 'campaign' && !currentDefinition && (
          <p className="text-xs">Guidance for this declaration is unavailable.</p>
        )}
        {((current?.kind === 'catalog' && !matchingSource) ||
          (current?.kind === 'campaign' && data && !currentCampaignChoice)) && (
          <p className="text-xs">No longer available for a new declaration.</p>
        )}
        {current?.kind === 'campaign' &&
          (!campaign ||
            current.definitionId !== campaign.id ||
            current.definitionRevision !== campaign.revision) && (
            <Mechanics mechanics={current.mechanics} />
          )}
        {current?.kind === 'catalog' && !matchingSource && (
          <Mechanics mechanics={current.mechanics} />
        )}
      </div>
      {currentWait && (
        <div className="space-y-2 border-b border-base-300 pb-3">
          <p>
            <strong>{waitFinished ? 'Wait triggered:' : 'Waiting for:'}</strong>{' '}
            {currentWait.trigger}
          </p>
          {waitFinished && current?.kind === 'catalog' ? (
            <section className="space-y-1" aria-labelledby={`${uid}-active-response`}>
              <h3 id={`${uid}-active-response`} className="font-semibold">
                Active response: {waitResponseName}
              </h3>
              <Mechanics mechanics={current.mechanics} />
            </section>
          ) : (
            <p>Response: {waitResponseName}</p>
          )}
          {canWrite && current && !waitFinished && (
            <>
              <fieldset>
                <legend className="font-semibold">
                  Did you use an active defense while waiting?
                </legend>
                <div className="flex flex-wrap gap-x-4">
                  <label className="flex min-h-11 items-center gap-2">
                    <input
                      className="radio radio-primary radio-sm"
                      type="radio"
                      name={`${uid}-prior-defense`}
                      checked={defended === true}
                      onChange={() => setDefended(true)}
                    />
                    Yes
                  </label>
                  <label className="flex min-h-11 items-center gap-2">
                    <input
                      className="radio radio-primary radio-sm"
                      type="radio"
                      name={`${uid}-prior-defense`}
                      checked={defended === false}
                      onChange={() => setDefended(false)}
                    />
                    No
                  </label>
                </div>
              </fieldset>
              {defended && currentWait.response === 'all_out_attack' && (
                <p>After an active defense, Wait cannot become All-Out Attack.</p>
              )}
              <button
                type="button"
                className="btn btn-sm min-h-11"
                disabled={
                  saving ||
                  !draft.loaded ||
                  defended === null ||
                  (defended && currentWait.response === 'all_out_attack')
                }
                onClick={() => {
                  if (defended !== null)
                    void submit(
                      { kind: 'trigger_wait', defended, expectedId: current.declarationId },
                      null,
                      close,
                    );
                }}
              >
                Trigger Wait
              </button>
            </>
          )}
        </div>
      )}
      <fieldset className="space-y-2">
        <legend className="font-semibold">Standard</legend>
        <div className="flex flex-wrap gap-2">
          {MANEUVER_CATALOG.filter((item) => !item.option).map((item) => (
            <div key={item.key}>
              {button(item.name, entry?.key === item.key, () => chooseCatalog(item.key))}
            </div>
          ))}
        </div>
      </fieldset>
      {MANEUVER_CATALOG.some((item) => item.option && catalogOptionAvailable(item, policy)) && (
        <fieldset className="space-y-2">
          <legend className="font-semibold">Published options</legend>
          <div className="flex flex-wrap gap-2">
            {MANEUVER_CATALOG.filter(
              (item) => item.option && catalogOptionAvailable(item, policy),
            ).map((item) => (
              <div key={item.key}>
                {button(item.name, entry?.key === item.key, () => chooseCatalog(item.key))}
              </div>
            ))}
          </div>
        </fieldset>
      )}
      {!!data?.rows.length && (
        <fieldset className="space-y-2">
          <legend className="font-semibold">Campaign</legend>
          <div className="flex flex-wrap gap-2">
            {data.rows.map((row) => {
              const distinction = model.distinct(row);
              const collides = MANEUVER_CATALOG.some(
                (item) => canonicalLibraryKey(item.name) === canonicalLibraryKey(row.name),
              );
              return (
                <div key={row.id} className="min-w-0 max-w-full">
                  {button(
                    row.name,
                    campaign?.id === row.id,
                    () =>
                      choose(
                        accepted?.kind === 'campaign' &&
                          accepted.id === row.id &&
                          accepted.revision === row.revision &&
                          !data.pending.has(row.id)
                          ? accepted
                          : { kind: 'campaign', id: row.id, revision: row.revision, variant: null },
                        !canAdoptLibraryEntry(row),
                      ),
                    distinction.slice(3) || undefined,
                    collides ? `${row.name}${distinction} (Campaign)` : undefined,
                  )}
                </div>
              );
            })}
          </div>
        </fieldset>
      )}
      {model.readError ? (
        <QueryReadError label="campaign maneuvers" error={model.readError} onRetry={model.retry} />
      ) : (
        model.campaignId &&
        !data &&
        !model.online && <p>Campaign maneuvers aren’t available offline.</p>
      )}
      {canWrite && button('Custom', choice?.kind === 'custom', () => choose({ kind: 'custom' }))}
      {canWrite && choice?.kind === 'custom' && (
        <div className="space-y-1">
          <label className="block font-semibold" htmlFor={`${uid}-custom`}>
            Custom maneuver
          </label>
          <input
            id={`${uid}-custom`}
            data-maneuver-validation="Custom maneuver"
            className={`${DRAFT_FIELD_CLASS} input w-full max-[1279px]:text-base`}
            {...model.flash.flashProps}
            value={custom}
            aria-invalid={!!customError && (validation || !!custom)}
            aria-describedby={
              customError && (validation || custom) ? `${uid}-custom-error` : undefined
            }
            onChange={(event) =>
              edit({
                choice: accepted?.kind === 'custom' ? null : { kind: 'custom' },
                custom:
                  current?.kind === 'custom' && event.target.value === current.label
                    ? null
                    : event.target.value,
              })
            }
          />
          {customError && (validation || custom) && (
            <p id={`${uid}-custom-error`} className="text-error">
              {customError}
            </p>
          )}
        </div>
      )}
      {(entry || campaign) && (
        <section
          className="space-y-2 border-t border-base-300 pt-3"
          aria-labelledby={`${uid}-candidate`}
        >
          <h3 id={`${uid}-candidate`} className="font-semibold">
            {waitFinished && entry?.key === 'wait'
              ? 'Next Wait declaration'
              : (entry?.name ?? campaign?.name)}
            {entry && (
              <span className="ml-2 text-xs font-normal">
                {publishedCitation ?? entry.citation}
              </span>
            )}
            {campaign && model.citationFor(campaign) && (
              <span className="ml-2 text-xs font-normal">{model.citationFor(campaign)}</span>
            )}
          </h3>
          {choice?.kind === 'catalog' &&
            catalogVariants.length > 0 &&
            variants(
              catalogVariants,
              choice.variant,
              (key) => {
                const option =
                  catalogVariants.find((item) => item.key === key)?.option ?? entry?.option;
                choose({
                  ...choice,
                  variant: key || null,
                  source: option ? policy?.[option] : undefined,
                });
              },
              'Variant',
              !entry?.requiredVariant ? entry?.name : undefined,
            )}
          {choice?.kind === 'campaign' && campaign?.variants?.length
            ? variants(
                campaign.variants,
                choice.variant,
                (key) => choose({ ...choice, variant: key }, !canAdoptLibraryEntry(campaign)),
                'Variant',
                undefined,
                !canWrite || !canAdoptLibraryEntry(campaign),
              )
            : null}
          {entry && selectedCatalogGuide && <p>{entry.guidance}</p>}
          {campaign?.eligibility && <p>{campaign.eligibility}</p>}
          {!unavailable || campaign ? <Mechanics mechanics={mechanics} /> : null}
          {catalogVariant?.procedure && (
            <p>
              <strong>{catalogVariant.name} — resolve at the table:</strong>{' '}
              {catalogVariant.procedure}
            </p>
          )}
          {campaign?.procedures && (
            <ProcedureList title="Resolve at the table" steps={campaign.procedures} />
          )}
          {campaignVariant?.procedures && (
            <ProcedureList
              title={`${campaignVariant.name} procedure`}
              steps={campaignVariant.procedures}
            />
          )}
          {publishedProcedures.length > 0 && (
            <details>
              <summary className="cursor-pointer font-semibold">Optional procedures</summary>
              <ProcedureList steps={publishedProcedures} />
            </details>
          )}
          {campaign?.description && (
            <details>
              <summary className="cursor-pointer font-semibold">Guidance</summary>
              <p className="mt-2 whitespace-pre-wrap">{campaign.description}</p>
            </details>
          )}
          {campaign && !canAdoptLibraryEntry(campaign) && <p>Reference only.</p>}
        </section>
      )}
      {canWrite &&
        choice?.kind === 'campaign' &&
        draft.values?.choice === choice &&
        !campaign &&
        data && (
          <output>That campaign choice is no longer available. Choose a maneuver again.</output>
        )}
      {canWrite && draft.values?.choice === choice && (staleSource || staleVariant) && (
        <output>This combat option changed. Choose the maneuver or variant again.</output>
      )}
      {canWrite && choice?.kind === 'catalog' && choice.key === 'wait' && (
        <div className="space-y-2">
          <label className="block font-semibold" htmlFor={`${uid}-trigger`}>
            Wait trigger
          </label>
          <input
            id={`${uid}-trigger`}
            data-maneuver-validation="Wait trigger"
            className={`${DRAFT_FIELD_CLASS} input w-full`}
            {...model.flash.flashProps}
            value={choice.trigger}
            aria-invalid={
              validation &&
              !!waitError &&
              (!choice.trigger.trim() || choice.trigger.trim().length > 500)
            }
            aria-describedby={validation && waitError ? `${uid}-validation` : undefined}
            onChange={(event) => edit({ choice: { ...choice, trigger: event.target.value } })}
          />
          <label className="block font-semibold" htmlFor={`${uid}-response`}>
            Wait response
          </label>
          <select
            id={`${uid}-response`}
            data-maneuver-validation="Wait response"
            className="select w-full"
            value={choice.response}
            aria-describedby={validation && waitError ? `${uid}-validation` : undefined}
            onChange={(event) =>
              choose({
                ...choice,
                response: responses.find((response) => response === event.target.value) ?? '',
                responseVariant: null,
              })
            }
          >
            <option value="">Choose a response</option>
            {responses.map((response) => (
              <option key={response} value={response}>
                {name(response)}
              </option>
            ))}
          </select>
          {responseVariants.length > 0 &&
            variants(
              responseVariants,
              choice.responseVariant,
              (key) => choose({ ...choice, responseVariant: key }),
              'Response variant',
            )}
        </div>
      )}
      {canWrite && (
        <>
          {validation && (waitError || missingVariant) && (
            <p id={`${uid}-validation`} className="text-error">
              {waitError ?? 'Choose a maneuver variant.'}
            </p>
          )}
          {model.issue && (
            <p role="alert" className="text-error">
              Couldn’t save Maneuver — {model.issue}
            </p>
          )}
          <DraftStatus
            draft={{ status: dirty ? draft.status : 'clean', storageFailed: draft.storageFailed }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {(legacy || (current && current.kind !== 'clear')) && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost min-h-11"
                  disabled={saving || !draft.loaded}
                  onClick={() => void submit({ kind: 'clear' }, null, close)}
                >
                  Clear
                </button>
              )}
              {dirty && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost min-h-11"
                  disabled={saving}
                  onClick={discard.requestDiscard}
                >
                  Discard changes
                </button>
              )}
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm min-h-11"
              disabled={!choice || saving || !draft.loaded || !!unavailable}
              onClick={declareChoice}
            >
              {redeclare ? 'Declare again' : 'Declare'}
            </button>
          </div>
          {discard.dialog}
        </>
      )}
    </div>
  );
}
