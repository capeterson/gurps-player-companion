/** "Benefit: Practiced net mending: at attribute+2 or better; gives +1 to Net Mending". */
import {
  type RelativeLevelBenefit,
  relativeLevelBenefit,
} from '../../../schemas/skillProcedures.ts';
import type { RuleRead } from '../../ruleText.ts';
import type { EntryContext } from '../contract.ts';
import { quote, readGives, signed, writeGives } from '../effects.ts';
import {
  DIGITS,
  NUMBER,
  QUOTED,
  SIGNED,
  type Span,
  checked,
  fail,
  failWith,
  group,
  outsideQuotes,
  plain,
  readLine,
  readTitle,
  span,
  split,
  titleText,
  toNumber,
  unquoted,
  writeLine,
} from './phrases.ts';

type Threshold = RelativeLevelBenefit['when'];
const BARE_SPECIALTY = /^[\p{L}\p{N}][^"“”,;:]*$/u;
function thresholdText(when: Threshold, quoted: boolean) {
  const { specialization: specialty } = when;
  const parts = [
    ...(when.minimumRelativeLevel === undefined
      ? []
      : [`at attribute${signed(when.minimumRelativeLevel)} or better`]),
    ...(when.minimumAbsoluteLevel === undefined
      ? []
      : [`at level ${plain(when.minimumAbsoluteLevel)} or better`]),
    ...(when.minimumPoints === undefined ? [] : [`with ${when.minimumPoints} points or more`]),
    ...(specialty === undefined
      ? []
      : [
          `for the ${quoted || !BARE_SPECIALTY.test(specialty) ? quote(specialty) : specialty} specialty`,
        ]),
  ];
  return parts.join(' and ') || 'always';
}

const OR_BETTER = '(?:\\s+or\\s+(?:better|more|higher|above)|\\+)?';
const RELATIVE = new RegExp(
  `^(?:at\\s+)?(?:attribute|relative\\s+level)\\s*(${SIGNED})${OR_BETTER}$`,
  'i',
);
const ABSOLUTE = new RegExp(`^(?:at\\s+)?(?:skill\\s+)?level\\s+(${NUMBER})${OR_BETTER}$`, 'i');
const POINTS = new RegExp(
  `^(?:with\\s+)?(${DIGITS})\\s+points?(?:\\s+or\\s+more)?(?:\\s+in\\s+(?:the|this)\\s+skill)?$`,
  'i',
);
const SPECIALTY = new RegExp(`^(?:for|in)\\s+the\\s+(${QUOTED}|.*\\S)\\s+specialty$`, 'diu');
const ATTRIBUTE = new RegExp(
  `^(?:at\\s+)?(?:ST|DX|IQ|HT|Will|Per|Perception)\\s*(${SIGNED})\\b.*$`,
  'i',
);

function readThreshold(part: Span): Threshold {
  const when: Threshold = {};
  if (/^always$/i.test(part.text)) return when;
  for (const item of split(part, '\\s*,\\s*(?:and\\s+)?|\\s+and\\s+')) {
    const relative = RELATIVE.exec(item.text);
    const absolute = ABSOLUTE.exec(item.text);
    const points = POINTS.exec(item.text);
    const specialty = SPECIALTY.exec(item.text);
    const attribute = ATTRIBUTE.exec(item.text);
    if (attribute) {
      const text = `at attribute${signed(toNumber(attribute[1] ?? ''))} or better`;
      fail(item, `Write “${text}”, meaning the skill’s own attribute.`, [
        { label: `Use “${text}”`, text },
      ]);
    }
    const next: Threshold = relative
      ? { minimumRelativeLevel: toNumber(relative[1] ?? '') }
      : absolute
        ? { minimumAbsoluteLevel: toNumber(absolute[1] ?? '') }
        : points
          ? { minimumPoints: toNumber(points[1] ?? '') }
          : specialty
            ? { specialization: readSpecialty(group(item, specialty, 1)) }
            : fail(
                item,
                'Write “at attribute+2 or better”, “at level 14 or better”, “with 8 points or more” or “for the Desert specialty”.',
              );
    if (Object.keys(next).some((key) => key in when))
      fail(item, 'This is said twice. Keep one of them.');
    Object.assign(when, next);
  }
  return when;
}
function readSpecialty(part: Span): string {
  const exact = unquoted(part.text);
  if (exact !== undefined) return exact.trim() || fail(part, 'Name the specialty.');
  return BARE_SPECIALTY.test(part.text)
    ? part.text
    : fail(part, 'Put this specialty in double quotes.');
}

export function readBenefit(
  text: string,
  context: EntryContext,
  stored: RelativeLevelBenefit | undefined,
): RuleRead<RelativeLevelBenefit> {
  return readLine(context, [], (reading) => {
    const line = span(text);
    const { name, rest } = readTitle(line, 'benefit');
    const gives = outsideQuotes(rest.text, '(?:^|;)\\s*gives\\b\\s*')[0];
    const threshold = span(rest.text.slice(0, gives?.index), rest.at);
    const when = readThreshold(
      gives ? threshold : span(threshold.text.replace(/\s*[;.]$/, ''), threshold.at),
    );
    let effects: RelativeLevelBenefit['effects'] = [];
    if (gives) {
      const from = gives.index + gives[0].length;
      const part = span(rest.text.slice(from), rest.at + from);
      const read = readGives(part.text, context, stored?.effects);
      if (!read.ok) {
        const { start, end, ...problem } = read.problem;
        return failWith({ ...problem, start: part.at + start, end: part.at + end });
      }
      effects = [...read.value];
      for (const link of read.links)
        reading.links.push({ ...link, start: part.at + link.start, end: part.at + link.end });
    }
    const written = { label: name, when, effects };
    checked(relativeLevelBenefit, { id: 'new', ...written }, line);
    return {
      id: stored?.id ?? '',
      ...written,
      ...(stored?.sourceText === undefined ? {} : { sourceText: stored.sourceText }),
    };
  });
}
export const writeBenefit = (benefit: RelativeLevelBenefit, context: EntryContext): string | null =>
  writeLine(
    benefit,
    (quoted) => {
      const gives = benefit.effects.length ? writeGives(benefit.effects, context) : '';
      return gives === null
        ? null
        : `${titleText(benefit.label, quoted)}: ${thresholdText(benefit.when, quoted)}${gives && `; gives ${gives}`}`;
    },
    (text) => readBenefit(text, context, undefined),
  );
