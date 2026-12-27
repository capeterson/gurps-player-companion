/**
 * Data-driven warning registry.  Each rule inspects a CharacterSummary and
 * returns zero or more Warning objects.  Rules never block writes — the
 * UI surfaces them as dismissable banners.
 *
 * Warning codes are stable: characters persist a list of dismissed codes,
 * so renaming a code requires a migration.
 */

import { formatSigned } from '../format/number.ts';
import { LANGUAGE_MIN_IQ } from '../schemas/language.ts';
import type { CapUsage, PointBreakdown } from './characterCalc.ts';
import type { EncumbranceResult } from './encumbrance.ts';

export type WarningSeverity = 'warn' | 'note';

export interface Warning {
  readonly code: string;
  readonly severity: WarningSeverity;
  readonly message: string;
}

export interface CampaignCaps {
  readonly pointTarget: number | null;
  readonly disadvantageCap: number | null;
  readonly quirkCap: number | null;
}

export interface WarningInput {
  readonly attrs: {
    st: number;
    dx: number;
    iq: number;
    ht: number;
    hpMod: number;
    fpMod: number;
  };
  readonly points: PointBreakdown;
  readonly capUsage: CapUsage;
  /** IQ including permanent racial adjustments. */
  readonly permanentIq: number;
  readonly languageCount: number;
  readonly encumbrance: EncumbranceResult;
  readonly campaign: CampaignCaps;
}

interface Rule {
  readonly code: string;
  readonly label: string;
  readonly evaluate: (input: WarningInput) => Warning | null;
}

const RULES: Rule[] = [];

function rule(code: string, label: string, evaluate: Rule['evaluate']): void {
  RULES.push({ code, label, evaluate });
}

function attrRule(
  attrName: 'st' | 'dx' | 'iq' | 'ht',
  display: 'ST' | 'DX' | 'IQ' | 'HT',
  warnAbove20 = true,
): void {
  rule(`attr.${attrName}.below_minimum`, `${display} below minimum`, ({ attrs }) =>
    attrs[attrName] < 1
      ? {
          code: `attr.${attrName}.below_minimum`,
          severity: 'warn',
          message: `${display} is below the published minimum (1).`,
        }
      : null,
  );
  // Keep the stable warning code registered even when the canonical rule
  // exempts an attribute (ST). Characters may already have dismissed it.
  rule(`attr.${attrName}.very_high`, `${display} unusually high`, ({ attrs }) =>
    warnAbove20 && attrs[attrName] > 20
      ? {
          code: `attr.${attrName}.very_high`,
          severity: 'note',
          message: `${display} is unusually high (>20). Confirm this is intended.`,
        }
      : null,
  );
}

// B14 explicitly exempts ST from the usual 20 ceiling.
attrRule('st', 'ST', false);
attrRule('dx', 'DX');
attrRule('iq', 'IQ');
attrRule('ht', 'HT');

rule('encumbrance.heavy', 'Heavy encumbrance', ({ encumbrance }) =>
  encumbrance.level === 3
    ? {
        code: 'encumbrance.heavy',
        severity: 'warn',
        message: 'Carrying Heavy encumbrance — Move and Dodge are reduced.',
      }
    : null,
);

rule('encumbrance.x-heavy', 'X-Heavy encumbrance', ({ encumbrance }) =>
  encumbrance.level === 4
    ? {
        code: 'encumbrance.x-heavy',
        severity: 'warn',
        message: 'Carrying X-Heavy encumbrance — significant Move and Dodge penalties.',
      }
    : null,
);

rule('encumbrance.over_carry_cap', 'Carry limit exceeded', ({ encumbrance }) =>
  encumbrance.ratio > 10
    ? {
        code: 'encumbrance.over_carry_cap',
        severity: 'warn',
        message:
          encumbrance.ratio <= 15
            ? 'Above 10× Basic Lift: carrying on the back allows X-Heavy Move, costing 1 FP per second (B353, B426). Confirm the load can be carried on the back.'
            : 'Above 15× Basic Lift: exceeds carrying-on-back capacity. Reduce the load or adjudicate hauling (B353).',
      }
    : null,
);

// HP may be adjusted by no more than ±30% of ST, and FP by no more
// than ±30% of HT (B16-17).  Warn, don't block, per app philosophy.
rule('hp.mod_out_of_range', 'HP modifier out of range', ({ attrs }) => {
  const cap = Math.floor(attrs.st * 0.3);
  return Math.abs(attrs.hpMod) > cap
    ? {
        code: 'hp.mod_out_of_range',
        severity: 'warn',
        message: `HP modifier of ${formatSigned(attrs.hpMod)} exceeds ±30% of ST (±${cap}) allowed by B16.`,
      }
    : null;
});

rule('fp.mod_out_of_range', 'FP modifier out of range', ({ attrs }) => {
  const cap = Math.floor(attrs.ht * 0.3);
  return Math.abs(attrs.fpMod) > cap
    ? {
        code: 'fp.mod_out_of_range',
        severity: 'warn',
        message: `FP modifier of ${formatSigned(attrs.fpMod)} exceeds ±30% of HT (±${cap}) allowed by B16.`,
      }
    : null;
});

rule('disadvantages.over_cap', 'Disadvantage cap exceeded', ({ capUsage, campaign }) => {
  const cap = campaign.disadvantageCap;
  if (cap === null || capUsage.disadvantages <= cap) return null;
  return {
    code: 'disadvantages.over_cap',
    severity: 'warn',
    message: `${capUsage.disadvantages} points count as disadvantages (low attributes and every negative purchase), exceeding the cap of ${cap} (B11). Campaign-required disadvantages can be marked on the trait as not counting.`,
  };
});

// RAW quirks are -1 apiece (B162), so comparing points stays correct even if
// someone records a non-standard quirk value.
rule('quirks.over_cap', 'Quirk cap exceeded', ({ capUsage, campaign }) => {
  const cap = campaign.quirkCap ?? 5;
  if (capUsage.quirks <= cap) return null;
  return {
    code: 'quirks.over_cap',
    severity: 'warn',
    message: `${capUsage.quirks} points of quirks exceed the campaign cap of ${cap}.`,
  };
});

rule('languages.iq_too_low', 'Language needs IQ 6', ({ permanentIq, languageCount }) =>
  permanentIq < LANGUAGE_MIN_IQ && languageCount > 0
    ? {
        code: 'languages.iq_too_low',
        severity: 'warn',
        message: `IQ ${permanentIq} gives no native language and cannot learn one; that takes IQ ${LANGUAGE_MIN_IQ} (B23).`,
      }
    : null,
);

rule('points.over_target', 'Point target exceeded', ({ points, campaign }) => {
  if (campaign.pointTarget === null) return null;
  if (points.total > campaign.pointTarget) {
    return {
      code: 'points.over_target',
      severity: 'warn',
      message: `${points.total} pts spent, ${points.total - campaign.pointTarget} over target.`,
    };
  }
  return null;
});

rule('points.under_target', 'Unspent points', ({ points, campaign }) => {
  if (campaign.pointTarget === null) return null;
  if (points.total < campaign.pointTarget) {
    return {
      code: 'points.under_target',
      severity: 'note',
      message: `${campaign.pointTarget - points.total} pts unspent.`,
    };
  }
  return null;
});

export function evaluateWarnings(
  input: WarningInput,
  dismissed: ReadonlySet<string> = new Set(),
): Warning[] {
  const out: Warning[] = [];
  for (const r of RULES) {
    if (dismissed.has(r.code)) continue;
    const warning = r.evaluate(input);
    if (warning) out.push(warning);
  }
  return out;
}

export function listWarningCodes(): string[] {
  return RULES.map((r) => r.code);
}

/**
 * User-facing title for a stable warning code. Unknown codes can survive in a
 * character's dismissed-warning list after rules change, so keep their UI
 * readable without pretending they are current registry entries.
 */
export function getWarningLabel(code: string): string {
  const registered = RULES.find((r) => r.code === code);
  if (registered) return registered.label;

  return code
    .split('.')
    .map((part) => {
      const words = part.replaceAll(/[_-]+/g, ' ');
      const [first = '', ...rest] = words;
      return `${first.toUpperCase()}${rest.join('')}`;
    })
    .join(': ');
}
