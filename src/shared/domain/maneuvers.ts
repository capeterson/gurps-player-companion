import type {
  LibraryManeuverOut,
  ManeuverIntent,
  ManeuverMechanics,
  ManeuverSelection,
} from '../schemas/maneuver.ts';
import { COMBAT_OPTIONS, type CombatOptions, combatOptionCitation } from './combatOptions.ts';
import { normalizeCondition } from './conditions.ts';
import { canAdoptLibraryEntry } from './libraryIdentity.ts';
import {
  type CatalogManeuver,
  type CatalogVariant,
  DEFENSE_PROCEDURES,
  MANEUVER_PROCEDURES,
  maneuverByKey,
} from './maneuverCatalog.ts';

export class ManeuverDeclarationError extends Error {
  constructor(
    readonly status: 403 | 409 | 422,
    message: string,
    readonly reason?: 'definition_unavailable' | 'intent_scope_mismatch',
  ) {
    super(message);
  }
}

interface DeclarationContext {
  readonly current?: ManeuverSelection | null | undefined;
  readonly campaignId: string | null;
  readonly assignment: number;
  readonly options?: CombatOptions | undefined;
  readonly definition?: LibraryManeuverOut | null | undefined;
}

const noChoice = 'Choose a maneuver variant.';
const changed = 'The maneuver changed. Open the picker and choose again.';

export function maneuverDisplay(selection: ManeuverSelection | null | undefined): string | null {
  return selection && selection.kind !== 'clear' ? selection.label : null;
}

export function catalogScopeRequired(key: string, variant?: string): boolean {
  const entry = maneuverByKey.get(key);
  return !!(entry?.option || entry?.variants?.find((choice) => choice.key === variant)?.option);
}

export function catalogOptionAvailable(
  entry: CatalogManeuver | CatalogVariant,
  policy?: CombatOptions,
) {
  if (!entry.option) return true;
  const source = policy?.[entry.option];
  return !!source && !!combatOptionCitation(entry.option, source);
}

export function maneuverProcedures(key: string, policy?: CombatOptions, variant?: string) {
  if (!policy) return [];
  const entry = maneuverByKey.get(key);
  if (!entry) return [];
  const variantMechanics = entry.variants?.find((item) => item.key === variant)?.mechanics;
  const noDefenses =
    (variantMechanics?.defense ?? entry.mechanics.defense)?.unavailable?.length === 3;
  const rules = MANEUVER_PROCEDURES[key] ?? [];
  const candidates = noDefenses ? rules : [...rules, ...DEFENSE_PROCEDURES];
  return candidates.flatMap(({ variants, martialArtsOnly, ...step }) => {
    if (variant && variants && !variants.includes(variant)) return [];
    if (key === 'committed_attack' && step.option === 'feverish_defense') return [];
    const source = policy[step.option];
    if (martialArtsOnly && source !== 'martial_arts') return [];
    const citation = source && combatOptionCitation(step.option, source);
    return citation
      ? [
          {
            ...step,
            citation: martialArtsOnly ? 'MA108' : citation,
            optionLabel: COMBAT_OPTIONS[step.option].label,
          },
        ]
      : [];
  });
}

function combineMechanics(
  base: ManeuverMechanics | null | undefined,
  variant: ManeuverMechanics | null | undefined,
): ManeuverMechanics {
  if (!variant) return base ?? {};
  const defense =
    variant.defense && base?.defense
      ? { ...base.defense, ...variant.defense }
      : (variant.defense ?? base?.defense);
  return { ...base, ...variant, ...(defense ? { defense } : {}) };
}

/** Verified on both doors. Intent contains only choices and prior observation, never mechanics. */
export function resolveManeuverIntent(
  intent: ManeuverIntent,
  context: DeclarationContext,
): ManeuverSelection {
  const { current, campaignId, assignment, options, definition } = context;
  if (intent.assignment !== assignment)
    throw new ManeuverDeclarationError(
      409,
      'The character changed campaigns. Choose a maneuver again.',
    );
  if (intent.kind !== 'trigger_wait' && current?.declarationId === intent.declarationId)
    return current;
  if (intent.previousId !== (current?.declarationId ?? null))
    throw new ManeuverDeclarationError(409, changed);
  const declarationId = intent.declarationId;
  switch (intent.kind) {
    case 'clear':
      return { kind: 'clear', declarationId };
    case 'custom':
      return { kind: 'custom', declarationId, label: intent.label };
    case 'campaign': {
      if (!campaignId || campaignId !== intent.campaignId)
        throw new ManeuverDeclarationError(
          403,
          'The campaign maneuver is unavailable.',
          'intent_scope_mismatch',
        );
      // The caller must pass only a definition visible to the declaring actor.
      if (
        !definition ||
        definition.id !== intent.definitionId ||
        definition.campaignId !== campaignId ||
        !canAdoptLibraryEntry(definition)
      )
        throw new ManeuverDeclarationError(
          422,
          'The campaign maneuver is unavailable.',
          'definition_unavailable',
        );
      if (definition.revision !== intent.definitionRevision)
        throw new ManeuverDeclarationError(
          409,
          'The campaign maneuver was edited. Choose its new version.',
        );
      const variant = definition.variants?.find((choice) => choice.key === intent.variant);
      if ((intent.variant || definition.variants?.length) && !variant)
        throw new ManeuverDeclarationError(422, noChoice);
      return {
        kind: 'campaign',
        declarationId,
        campaignId,
        assignment,
        definitionId: definition.id,
        definitionRevision: definition.revision,
        label: definition.name,
        ...(variant ? { variant: variant.key, variantLabel: variant.name } : {}),
        mechanics: combineMechanics(definition.mechanics, variant?.mechanics),
      };
    }
    case 'catalog': {
      const entry = maneuverByKey.get(intent.key);
      if (!entry) throw new ManeuverDeclarationError(422, 'Choose a published maneuver.');
      const variant = entry.variants?.find((choice) => choice.key === intent.variant);
      if ((intent.variant || entry.requiredVariant) && !variant)
        throw new ManeuverDeclarationError(422, noChoice);
      const option = variant?.option ?? entry.option;
      const source = option ? options?.[option] : undefined;
      if (
        (option && intent.scope?.campaignId !== campaignId) ||
        (intent.scope && intent.scope.campaignId !== campaignId)
      )
        throw new ManeuverDeclarationError(
          403,
          'This combat option is no longer available.',
          'intent_scope_mismatch',
        );
      if (option && (!campaignId || !source || !combatOptionCitation(option, source)))
        throw new ManeuverDeclarationError(422, 'This combat option is no longer enabled.');
      if (source && source !== intent.scope?.source)
        throw new ManeuverDeclarationError(
          422,
          'This combat option’s rules source changed. Choose it again.',
        );
      if (entry.key === 'wait') {
        if (!intent.wait)
          throw new ManeuverDeclarationError(422, 'Enter a trigger and choose a Wait response.');
        const response = maneuverByKey.get(intent.wait.response);
        const responseVariant = response?.variants?.find(
          (choice) => choice.key === intent.wait?.variant,
        );
        if (
          (intent.wait.variant || response?.requiredVariant) &&
          (!responseVariant || responseVariant.option)
        )
          throw new ManeuverDeclarationError(
            422,
            'Choose a standard option for the Wait response.',
          );
      } else if (intent.wait) {
        throw new ManeuverDeclarationError(422, 'Only Wait can have a trigger and response.');
      }
      return {
        kind: 'catalog',
        key: entry.key,
        label: entry.name,
        declarationId,
        ...(variant ? { variant: variant.key, variantLabel: variant.name } : {}),
        ...(source && campaignId ? { scope: { campaignId, assignment }, source } : {}),
        ...(intent.wait ? { wait: intent.wait } : {}),
        mechanics: combineMechanics(entry.mechanics, variant?.mechanics),
      };
    }
    case 'trigger_wait': {
      if (current?.kind !== 'catalog' || current.key !== 'wait' || !current.wait)
        throw new ManeuverDeclarationError(422, 'Declare Wait before triggering it.');
      if (current.wait.triggerId === declarationId) return current;
      if (current.wait.triggerId)
        throw new ManeuverDeclarationError(409, 'This Wait was already triggered.');
      if (current.wait.response === 'all_out_attack' && intent.defended)
        throw new ManeuverDeclarationError(
          422,
          'After an active defense, Wait cannot become All-Out Attack.',
        );
      const response = maneuverByKey.get(current.wait.response);
      const variant = response?.variants?.find((choice) => choice.key === current.wait?.variant);
      const mechanics = combineMechanics(response?.mechanics, variant?.mechanics);
      // A prior defense may have used an unbalanced weapon. The sheet does not
      // know which weapon defended: don't permit a guessed ordinary attack.
      return {
        ...current,
        wait: { ...current.wait, triggerId: declarationId },
        mechanics:
          intent.defended && mechanics.attack?.mode !== 'none'
            ? { ...mechanics, attack: { mode: 'table' } }
            : mechanics,
      };
    }
  }
}

export interface ResolvedManeuver {
  readonly kind: 'untracked' | 'legacy' | ManeuverSelection['kind'];
  readonly label: string | null;
  readonly key?: string | undefined;
  readonly variant?: string | undefined;
  readonly mechanics: ManeuverMechanics;
}

export function resolveManeuver(
  display: string | null | undefined,
  selection?: ManeuverSelection | null,
): ResolvedManeuver {
  if (selection?.kind === 'clear') return { kind: 'clear', label: null, mechanics: {} };
  if (selection?.kind === 'custom')
    return { kind: 'custom', label: selection.label, mechanics: {} };
  if (selection?.kind === 'campaign')
    return {
      kind: 'campaign',
      label: selection.label,
      variant: selection.variant,
      mechanics: selection.mechanics,
    };
  if (selection?.kind === 'catalog')
    return {
      kind: 'catalog',
      label: selection.label,
      key: selection.key,
      variant: selection.variant,
      mechanics: selection.mechanics,
    };
  if (!display) return { kind: 'untracked', label: null, mechanics: {} };
  const key = normalizeCondition(display).replaceAll('-', '_');
  const entry = maneuverByKey.get(key);
  // Old text was only coupled to the standard catalog. Newly added options
  // never become legal because a legacy value happens to have the same name.
  return entry && !entry.option
    ? { kind: 'legacy', label: entry.name, key: entry.key, mechanics: entry.mechanics }
    : { kind: 'legacy', label: display, mechanics: {} };
}

export function maneuverIdentity(
  maneuver: string | null | undefined,
  selection?: ManeuverSelection | null,
) {
  if (!selection) return maneuver == null ? null : `legacy:${maneuver}`;
  return selection.kind === 'catalog' && selection.wait?.triggerId
    ? `trigger:${selection.wait.triggerId}`
    : `declaration:${selection.declarationId}`;
}
