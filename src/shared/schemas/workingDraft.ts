import { z } from 'zod';

/**
 * One stored working-draft field value: the plain, structured-cloneable form
 * data that explicit-save editors hold. Values are deliberately loose because a
 * draft is unfinished input; each form re-validates through its own
 * create/update schema on Save. Any number is kept, NaN and Infinity included,
 * because a half-typed numeric field can hold them.
 */
export type WorkingDraftValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | Date
  | WorkingDraftValue[]
  | { [key: string]: WorkingDraftValue };

export const workingDraftValue: z.ZodType<WorkingDraftValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.custom<number>((value) => typeof value === 'number'),
    z.boolean(),
    z.null(),
    z.undefined(),
    z.instanceof(Date),
    z.array(workingDraftValue),
    z.record(z.string(), workingDraftValue),
  ]),
);

/** Field-keyed values (`workingDrafts.changes` / `.base`). */
export const workingDraftValues = z.record(z.string(), workingDraftValue);
export type WorkingDraftValues = z.infer<typeof workingDraftValues>;

/** The stored change state: edited fields and each one's saved base. */
export const workingDraftState = z.object({
  changes: workingDraftValues,
  base: workingDraftValues,
});
