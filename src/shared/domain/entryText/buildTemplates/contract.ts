import type { BuildPlanV1 } from '../../../schemas/buildTemplate.ts';
import type { EntryLineOf } from '../contract.ts';

/** One required multiline Plan line. Read receives the block without its label;
 * use the stored tree only to retain unambiguous identities. Return RuleRead
 * diagnostics for ambiguous references rather than choosing an edition. */
export type ReadBuildPlan = EntryLineOf<BuildPlanV1>['read'];
/** Print the canonical block without the Plan label; null if not lossless. */
export type WriteBuildPlan = EntryLineOf<BuildPlanV1>['write'];
