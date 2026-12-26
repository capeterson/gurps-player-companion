/**
 * The Plan block: one row per node, two spaces per level.
 *
 *   DX +1 or better
 *   Choose 1 advantage:
 *     Quay Sense (Tides) [HC8]
 *     Sure Footing [HC9]
 *   Spend −5 points on disadvantages:
 *     Night Watch [HC18]
 *
 * The rows are an ordered tree under an unwritten "All". Ids are not shown: a
 * row keeps the id of the stored row it is unambiguously an edit of.
 */
import { type BuildNode, type BuildPlanV1, buildPlan } from '../../../schemas/buildTemplate.ts';
import type { RuleFix, RuleNote, RuleRead } from '../../ruleText.ts';
import { type Breakdown, type Clause, amount, explain, what } from '../clauses.ts';
import type { EntryContext } from '../contract.ts';
import { joined, plainQuotes } from '../words.ts';
import { Refused, refuse, unquotedName } from './entries.ts';
import { type Target, readTarget, targetBreakdown, writeTarget } from './target.ts';
import { INTEGER, bare, integer, sign, splitTop, value as word } from './text.ts';

const MOST_PROBLEMS = 50;
const MAX_NODES = 500;
const MAX_CHILDREN = 200;
const MAX_DEPTH = 12;
const LABEL_MAX = 160;

const NOUN = String.raw`(?:(?:of )?(?:these )?(?:advantages?|disadvantages?|perks?|quirks?|traits?|skills?|spells?|languages?|lenses|lens|options?|packages?)|of these)`;
const ALL = /^all(?: of these)?:$/i;
const CHOOSE = new RegExp(
  String.raw`^choose\s+(?:up to\s+(\d+)|(\d+)(?:\s+to\s+(\d+))?)(?:\s+${NOUN})?:$`,
  'i',
);
const SPEND = new RegExp(
  String.raw`^spend\s+(${INTEGER})\s+points?(?:\s+(?:on|among)\s+${NOUN})?:$`,
  'i',
);
const LENS = /^lens\s+(.+):$/i;
const LOOKS_LIKE_GROUP = /^(?:all of these|choose|spend|lens)\b/i;

// ------------------------------------------------------------------ parsing

type Kind = BuildNode['kind'] | 'bad';
interface Draft {
  kind: Kind;
  label?: string | undefined;
  min?: number;
  max?: number;
  points?: number;
  printedPoints?: number | undefined;
  /** Lens labels this lens may not be taken with, and where each is written. */
  excludes?: { name: string; start: number; end: number }[];
  target?: Target;
  children: Draft[];
  /** Offsets in the whole text: the words of the row, after its indent. */
  start: number;
  end: number;
  indent: number;
  /** Where the row itself begins, its indent included. */
  lineStart: number;
  id?: string;
}

interface Parsed {
  readonly root: Draft;
  readonly rows: readonly { node: Draft; start: number; end: number }[];
  readonly problems: RuleNote[];
}

const note = (message: string, start: number, end: number, fixes: readonly RuleFix[] = []) => ({
  message,
  start,
  end,
  fixes,
});

/** "Trade — Choose 2:" divides into its label and the rest. */
function splitLabel(row: string): { label: string | undefined; rest: string; at: number } {
  const parts = splitTop(row, /\s+(?:—|--)\s+/);
  if (parts.length < 2) return { label: undefined, rest: row, at: 0 };
  const [first, second] = parts as [(typeof parts)[number], (typeof parts)[number]];
  return { label: unquotedName(first.text), rest: row.slice(second.start), at: second.start };
}

function readHeader(node: Draft, text: string, at: number) {
  const choose = CHOOSE.exec(text);
  const spend = SPEND.exec(text);
  const lens = LENS.exec(text);
  if (ALL.test(text)) {
    node.kind = 'all';
  } else if (choose) {
    node.kind = 'choose';
    node.min = choose[1] !== undefined ? 0 : Number(choose[2]);
    node.max = Number(choose[1] ?? choose[3] ?? choose[2]);
  } else if (spend) {
    node.kind = 'spend';
    node.points = integer(spend[1] as string);
  } else if (lens) {
    node.kind = 'lens';
    const clauses = splitTop(lens[1] as string, /,/);
    const offset = at + text.indexOf(lens[1] as string);
    const name = clauses[0];
    if (!name?.text) refuse('Name the lens.', at, at + text.length);
    node.label = unquotedName((name as (typeof clauses)[number]).text);
    let excluding = false;
    for (const clause of clauses.slice(1)) {
      const points = new RegExp(String.raw`^(${INTEGER})\s+points?$`, 'i').exec(clause.text);
      const not = /^not with\s+/i.exec(clause.text);
      if (points && !excluding && node.printedPoints === undefined) {
        node.printedPoints = integer(points[1] as string);
        continue;
      }
      if (not) excluding = true;
      if (!excluding || !clause.text)
        refuse(
          'After the lens name write its points, then “not with …”.',
          offset + clause.start,
          offset + clause.end,
        );
      const raw = not ? clause.text.slice(not[0].length) : clause.text;
      node.excludes ??= [];
      node.excludes.push({
        name: unquotedName(raw),
        start: offset + clause.end - raw.length,
        end: offset + clause.end,
      });
    }
  } else
    refuse(
      'Start a group with “All of these:”, “Choose 1:”, “Spend −5 points:” or “Lens Name:”.',
      at,
      at + text.length,
    );
}

function parseRows(text: string, context: EntryContext): Parsed {
  const root: Draft = { kind: 'all', children: [], start: 0, end: 0, indent: -2, lineStart: 0 };
  const rows: Parsed['rows'][number][] = [];
  const problems: RuleNote[] = [];
  const stack: Draft[] = [root];
  /** The group whose first row has not been written yet. */
  let opened: Draft | null = null;
  let count = 1;
  let offset = 0;
  for (const raw of text.split('\n')) {
    const at = offset;
    offset += raw.length + 1;
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    if (problems.length >= MOST_PROBLEMS) break;
    const spaces = line.length - line.trimStart().length;
    const lead = line.slice(0, spaces);
    let indent = spaces;
    // A row level with an empty group that has just opened was meant to go in it.
    const forgot = opened !== null && indent === opened.indent;
    const allowed = opened && indent >= opened.indent ? opened.indent + 2 : null;
    while (stack.length > 1 && !forgot && (stack.at(-1) as Draft).indent >= indent) stack.pop();
    const parent = stack.at(-1) as Draft;
    const expected = allowed ?? parent.indent + 2;
    if (lead.includes('\t') || indent !== expected) {
      const right = lead.includes('\t') || allowed !== null || indent > expected ? expected : null;
      problems.push(
        note(
          right === null
            ? 'Indent rows two spaces for each level.'
            : right === 0
              ? 'Start this row at the margin.'
              : `Indent this row ${right} spaces.`,
          at,
          at + spaces,
          right === null ? [] : [{ label: 'Fix the indent', text: ' '.repeat(right) }],
        ),
      );
      indent = expected;
    }
    const start = at + spaces;
    const end = at + line.length;
    const node: Draft = { kind: 'bad', children: [], start, end, indent, lineStart: at };
    const written = plainQuotes(line.slice(spaces));
    count++;
    if (count > MAX_NODES) {
      problems.push(note(`A plan has at most ${MAX_NODES - 1} rows.`, start, end));
      break;
    }
    const holder = stack.at(-1) as Draft;
    holder.children.push(node);
    rows.push({ node, start, end });
    opened = null;
    try {
      const { label, rest, at: labelAt } = splitLabel(written);
      const from = start + labelAt;
      const group = rest.endsWith(':') && !/^check:/i.test(rest);
      const next = text.slice(offset).match(/^[^\n]*/)?.[0] ?? '';
      const indented = next.trim() && next.length - next.trimStart().length > indent;
      if (label !== undefined) node.label = label;
      if (label !== undefined && (!label || label.length > LABEL_MAX))
        refuse(`Label a row with 1 to ${LABEL_MAX} characters.`, start, from);
      if (group) {
        opened = node;
        stack.push(node);
        readHeader(node, rest, from);
        if (node.kind === 'lens' && label !== undefined)
          refuse('A lens is named after “Lens”; leave out the label.', start, from);
      } else if (indented && LOOKS_LIKE_GROUP.test(rest)) {
        opened = node;
        stack.push(node);
        refuse('End a group row with a colon.', from, end, [
          { label: 'Add the colon', text: `${rest}:` },
        ]);
      } else {
        const check = /^check:\s*/i.exec(rest);
        node.kind = check ? 'check' : 'buy';
        const body = check ? rest.slice(check[0].length) : rest;
        const bodyAt = from + (check?.[0].length ?? 0);
        const target = readTarget(body, bodyAt, context);
        if (check && (target.match || target.repeat !== undefined))
          refuse('A check takes no “or better” or “up to”.', bodyAt, end);
        node.target = target;
      }
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      problems.push(error.refusal);
      // A refused header still holds its rows, so they are read in place.
      if (node.kind === 'bad' && written.endsWith(':')) {
        opened = node;
        stack.push(node);
      }
    }
  }
  if (!root.children.length && !problems.length)
    problems.push(note('Write what the plan buys, such as “DX +1”.', 0, text.length));
  checkTree(root, problems);
  return { root, rows, problems };
}

const slots = (node: Draft) =>
  node.children.reduce((sum, child) => sum + (child.target?.repeat ?? 1), 0);

function checkTree(root: Draft, problems: RuleNote[]) {
  const lenses = new Map<string, Draft[]>();
  const collect = (node: Draft) => {
    if (node.kind === 'lens' && node.label)
      lenses.set(node.label.toLowerCase(), [...(lenses.get(node.label.toLowerCase()) ?? []), node]);
    node.children.forEach(collect);
  };
  collect(root);
  const visit = (node: Draft, depth: number, parent: Draft | null) => {
    if (problems.length >= MOST_PROBLEMS) return;
    const add = (message: string, fixes: readonly RuleFix[] = []) =>
      problems.push(note(message, node.start, node.end, fixes));
    const selector = parent?.kind === 'choose' || parent?.kind === 'spend';
    if (depth > MAX_DEPTH) return void add(`Nest at most ${MAX_DEPTH - 1} levels.`);
    const group = ['all', 'choose', 'spend', 'lens'].includes(node.kind);
    if (parent && group && !node.children.length)
      add('Indent the rows of this group two spaces under it.');
    if (node.children.length > MAX_CHILDREN) add(`A group holds at most ${MAX_CHILDREN} rows.`);
    if (node.kind === 'check' && selector) add('A check spends nothing, so it cannot be a choice.');
    if (node.target?.repeat !== undefined && !selector)
      add('“Up to … different” belongs inside Choose or Spend.');
    if (node.target?.repeat !== undefined && node.target.repeat > MAX_CHILDREN)
      add(`Offer at most ${MAX_CHILDREN} different picks.`);
    if (node.kind === 'lens' && parent?.kind !== 'choose')
      add('A lens is one option of a “Choose” group, such as “Choose up to 1 lens:”.');
    if (
      node.kind === 'choose' &&
      node.children.length &&
      node.children.every((child) => child.kind !== 'bad')
    ) {
      const available = slots(node);
      const min = node.min ?? 0;
      const max = node.max ?? 0;
      if (max < 1 || max > MAX_CHILDREN) add('Choose at least one and at most 200.');
      else if (min > max) add('Write the smaller number first.');
      else if (max > available)
        add(
          `Only ${available} can be chosen here.`,
          available
            ? [
                {
                  label: `Choose ${available}`,
                  text: chooseHeader(node, Math.min(min, available), available),
                },
              ]
            : [],
        );
    }
    for (const excluded of node.excludes ?? []) {
      const found = lenses.get(excluded.name.toLowerCase()) ?? [];
      if (found.length !== 1 || found[0] === node)
        problems.push(
          note(
            found[0] === node
              ? 'A lens cannot exclude itself.'
              : found.length
                ? `Several lenses are named ${excluded.name}. Give them different names.`
                : `No lens here is named ${excluded.name}.`,
            excluded.start,
            excluded.end,
          ),
        );
    }
    for (const child of node.children) visit(child, depth + 1, node);
  };
  visit(root, 1, null);
}

const chooseHeader = (node: Draft, min: number, max: number) =>
  `${node.label === undefined ? '' : `${writeLabel(node.label)} — `}${chooseWords(min, max)}:`;

// --------------------------------------------------------------------- ids

/** JSON with sorted keys: the database and the schema do not keep their order. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );

const signature = (node: Draft) =>
  canonical([
    node.kind,
    node.label ?? null,
    node.min ?? null,
    node.max ?? null,
    node.points ?? null,
    node.printedPoints ?? null,
    (node.excludes ?? []).map(({ name }) => name.toLowerCase()).sort(),
    node.target
      ? [node.target.target, node.target.match ?? null, node.target.repeat ?? null]
      : null,
  ]);

/** What a row is about, whatever its numbers say. */
function subject(node: Draft): string {
  const target = node.target?.target;
  if (!target) return '';
  return canonical([target.kind, target.kind === 'stat' ? target.axis : target.entry]);
}

interface Placed {
  readonly node: Draft;
  readonly parent: Draft | null;
  readonly own: string;
  subtree: string;
}
function placed(root: Draft): Placed[] {
  const all: Placed[] = [];
  const visit = (node: Draft, parent: Draft | null): string => {
    const item: Placed = { node, parent, own: signature(node), subtree: '' };
    all.push(item);
    item.subtree = `${item.own}[${node.children.map((child) => visit(child, node)).join(',')}]`;
    return item.subtree;
  };
  visit(root, null);
  return all;
}

/** A stored plan as the same kind of tree, keeping its ids. */
function storedTree(plan: BuildPlanV1): Draft | null {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const build = (id: string): Draft | null => {
    const node = byId.get(id);
    if (!node || seen.has(id)) return null;
    seen.add(id);
    const draft: Draft = {
      kind: node.kind,
      id,
      children: [],
      start: 0,
      end: 0,
      indent: 0,
      lineStart: 0,
    };
    if (node.label !== undefined) draft.label = node.label;
    if (node.kind === 'choose') {
      draft.min = node.min;
      draft.max = node.max;
    }
    if (node.kind === 'spend') draft.points = node.points;
    if (node.kind === 'lens') {
      draft.printedPoints = node.printedPoints;
      if (node.excludes?.length)
        draft.excludes = node.excludes.map((other) => ({
          name: byId.get(other)?.label ?? other,
          start: 0,
          end: 0,
        }));
    }
    if (node.kind === 'buy' || node.kind === 'check')
      draft.target = {
        target: node.target,
        ...(node.kind === 'buy' && node.match ? { match: node.match } : {}),
        ...(node.kind === 'buy' && node.repeat !== undefined ? { repeat: node.repeat } : {}),
      };
    else {
      for (const child of node.children) {
        const built = build(child);
        if (!built) return null;
        draft.children.push(built);
      }
    }
    return draft;
  };
  return build(plan.root);
}

const hash = (text: string) => {
  let value = 0xcbf29ce484222325n;
  for (let at = 0; at < text.length; at++)
    value = BigInt.asUintN(64, (value ^ BigInt(text.charCodeAt(at))) * 0x100000001b3n);
  return value.toString(36);
};

/** Gives each row the id of the stored row it unambiguously continues, else a new one. */
function assignIds(root: Draft, stored: BuildPlanV1 | undefined) {
  const next = placed(root);
  const before = stored ? storedTree(stored) : null;
  const old = before ? placed(before) : [];
  const used = new Set<Placed>();
  const match = (item: Placed, found: Placed) => {
    item.node.id = found.node.id as string;
    used.add(found);
  };
  if (old[0] && next[0]) match(next[0], old[0]);
  /** Rows with the same words, preferring the same parent and then the stored order. */
  const bySignature = (key: 'subtree' | 'own') => {
    const groups = new Map<string, Placed[]>();
    for (const item of old)
      if (!used.has(item)) groups.set(item[key], [...(groups.get(item[key]) ?? []), item]);
    for (const item of next) {
      if (item.node.id) continue;
      const found = groups.get(item[key])?.filter((other) => !used.has(other));
      if (!found?.length) continue;
      match(
        item,
        found.find((other) => other.parent?.id === item.parent?.id) ?? (found[0] as Placed),
      );
    }
  };
  bySignature('subtree');
  bySignature('own');
  // One edited row among its siblings is still that row, while it buys the same thing.
  for (const item of next) {
    if (item.node.id || !item.parent?.id) continue;
    const alike = (other: Placed) =>
      other.parent?.id === item.parent?.id &&
      other.node.kind === item.node.kind &&
      subject(other.node) === subject(item.node);
    const theirs = old.filter((other) => !used.has(other) && alike(other));
    const ours = next.filter((other) => !other.node.id && alike(other));
    if (theirs.length === 1 && ours.length === 1) match(item, theirs[0] as Placed);
  }
  const taken = new Set([...old, ...next].flatMap(({ node }) => (node.id ? [node.id] : [])));
  for (const item of next) {
    if (item.node.id) continue;
    if (!item.parent && !taken.has('root')) item.node.id = 'root';
    else {
      const base = `n-${hash(item.subtree)}`;
      let id = base;
      for (let copy = 2; taken.has(id); copy++) id = `${base}-${copy}`;
      item.node.id = id;
    }
    taken.add(item.node.id);
  }
}

function toPlan(root: Draft): BuildPlanV1 {
  const nodes: unknown[] = [];
  const lensIds = new Map<string, string>();
  const collect = (node: Draft) => {
    if (node.kind === 'lens' && node.label)
      lensIds.set(node.label.toLowerCase(), node.id as string);
    node.children.forEach(collect);
  };
  collect(root);
  const visit = (node: Draft) => {
    const shared = {
      id: node.id as string,
      ...(node.label !== undefined ? { label: node.label } : {}),
    };
    const children = node.children.map((child) => child.id as string);
    if (node.kind === 'all') nodes.push({ ...shared, kind: 'all', children });
    else if (node.kind === 'choose')
      nodes.push({ ...shared, kind: 'choose', children, min: node.min, max: node.max });
    else if (node.kind === 'spend')
      nodes.push({ ...shared, kind: 'spend', children, points: node.points });
    else if (node.kind === 'lens')
      nodes.push({
        ...shared,
        kind: 'lens',
        children,
        ...(node.excludes
          ? { excludes: node.excludes.map(({ name }) => lensIds.get(name.toLowerCase())) }
          : {}),
        ...(node.printedPoints !== undefined ? { printedPoints: node.printedPoints } : {}),
      });
    else if (node.target)
      nodes.push({
        ...shared,
        kind: node.kind,
        target: node.target.target,
        ...(node.target.match ? { match: node.target.match } : {}),
        ...(node.target.repeat !== undefined ? { repeat: node.target.repeat } : {}),
      });
    node.children.forEach(visit);
  };
  visit(root);
  return { version: 1, root: root.id as string, nodes: nodes as BuildNode[] };
}

export function readPlan(
  text: string,
  context: EntryContext,
  stored?: BuildPlanV1,
): RuleRead<BuildPlanV1> {
  const { root, problems } = parseRows(text, context);
  const first = problems.sort((a, b) => a.start - b.start)[0];
  if (first) return { ok: false, problem: first };
  assignIds(root, stored);
  const checked = buildPlan.safeParse(toPlan(root));
  if (!checked.success)
    return {
      ok: false,
      problem: note(
        checked.error.issues[0]?.message ?? 'This plan is not allowed.',
        0,
        text.length,
      ),
    };
  return { ok: true, value: checked.data, links: [] };
}

// ------------------------------------------------------------------- write

const writeLabel = (label: string) => (/—|\s--\s|^"|^\s|\s$|:$/.test(label) ? word(label) : label);
const chooseWords = (min: number, max: number) =>
  min === max ? `Choose ${max}` : min === 0 ? `Choose up to ${max}` : `Choose ${min} to ${max}`;

/** "advantage" or "disadvantages" when every option is of that one kind. */
function nounOf(children: readonly BuildNode[], many: boolean): string | null {
  const kinds = new Set(
    children.map((child) =>
      child.kind === 'lens'
        ? 'lens'
        : child.kind === 'buy' && child.target.kind === 'trait'
          ? child.target.traitKind
          : child.kind === 'buy' && (child.target.kind === 'skill' || child.target.kind === 'spell')
            ? child.target.kind
            : null,
    ),
  );
  const [only] = kinds;
  if (kinds.size !== 1 || !only) return null;
  return many ? (only === 'lens' ? 'lenses' : `${only}s`) : only;
}

/** The canonical block without the "Plan:" label, or null if not lossless. */
export function writePlan(plan: BuildPlanV1, context: EntryContext): string | null {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const root = byId.get(plan.root);
  if (!root || root.kind !== 'all' || root.label !== undefined) return null;
  const rows: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string, depth: number): boolean => {
    const node = byId.get(id);
    if (!node || seen.has(id) || depth >= MAX_DEPTH) return false;
    seen.add(id);
    const indent = '  '.repeat(depth);
    const label =
      node.label === undefined || node.kind === 'lens' ? '' : `${writeLabel(node.label)} — `;
    if (node.kind === 'buy' || node.kind === 'check') {
      const text = writeTarget(
        {
          target: node.target,
          ...(node.kind === 'buy' ? { match: node.match, repeat: node.repeat } : {}),
        },
        context,
      );
      if (text === null) return false;
      rows.push(`${indent}${label}${node.kind === 'check' ? 'Check: ' : ''}${text}`);
      return true;
    }
    const children = node.children.map((child) => byId.get(child));
    if (children.includes(undefined)) return false;
    const options = children as BuildNode[];
    let header: string;
    if (node.kind === 'all') header = 'All of these';
    else if (node.kind === 'choose') {
      const noun = nounOf(options, node.max !== 1);
      header = `${chooseWords(node.min, node.max)}${noun ? ` ${noun}` : ''}`;
    } else if (node.kind === 'spend') {
      const noun = nounOf(options, true);
      header = `Spend ${node.points < 0 ? sign(node.points) : bare(node.points)} point${Math.abs(node.points) === 1 ? '' : 's'}${noun ? ` on ${noun}` : ''}`;
    } else {
      const names = (node.excludes ?? []).map((other) => byId.get(other)?.label);
      if (names.includes(undefined)) return false;
      header = [
        `Lens ${word(node.label)}`,
        ...(node.printedPoints !== undefined ? [`${sign(node.printedPoints)} points`] : []),
        ...(names.length ? [`not with ${(names as string[]).map(word).join(', ')}`] : []),
      ].join(', ');
    }
    rows.push(`${indent}${label}${header}:`);
    return node.children.every((child) => visit(child, depth + 1));
  };
  if (!root.children.every((child) => visit(child, 0))) return null;
  // A plan that opens with a group starts on the next row, so that a document,
  // which takes its indent from the first continued row, keeps the nesting.
  const nested = rows[0]?.endsWith(':') ? '\n' : '';
  return `${nested}${rows.join('\n')}`;
}

/** The plan as a tree, for comparing: the wire order of nodes says nothing. */
export function planTree(plan: BuildPlanV1): unknown {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const visit = (id: string, depth: number): unknown => {
    const node = byId.get(id);
    if (!node || depth > MAX_DEPTH) return id;
    return 'children' in node
      ? { ...node, children: node.children.map((child) => visit(child, depth + 1)) }
      : node;
  };
  return visit(plan.root, 1);
}

// ------------------------------------------------------------------- marks

function breakdownOf(node: Draft, context: EntryContext): Breakdown | null {
  if (node.target) return targetBreakdown(node.target, context, node.kind === 'check');
  const label =
    node.label === undefined ? [] : [what(node.label, node.kind === 'lens' ? 'lens' : 'label')];
  if (node.kind === 'choose') {
    const min = node.min ?? 0;
    const max = node.max ?? 0;
    return explain([
      [...label, what('Choose', 'choice'), amount(min === max ? max : `${min} to ${max}`, 'picks')],
    ]);
  }
  if (node.kind === 'spend')
    return explain([[...label, what('Spend', 'pool'), amount(sign(node.points ?? 0), 'points')]]);
  if (node.kind === 'all') return explain([[...label, what('All of these', 'package')]]);
  if (node.kind === 'lens') {
    const not = node.excludes?.map(({ name }) => name) ?? [];
    return explain(
      [[...label, ...(not.length ? [what(joined(not, 'and'), 'not with')] : [])]],
      node.printedPoints === undefined ? [] : [`printed ${sign(node.printedPoints)} points`],
    );
  }
  return null;
}

/** One mark per row, so that one mistake leaves the other rows readable. */
export function markPlan(text: string, context: EntryContext): readonly Clause[] {
  const { rows, problems } = parseRows(text, context);
  const clauses: Clause[] = rows.map(({ node, start, end }) => {
    const inside = problems.find(
      (problem) => problem.start >= node.lineStart && problem.start <= end,
    );
    return inside
      ? { start, end, problem: inside }
      : { start, end, breakdown: breakdownOf(node, context) };
  });
  // Indent and whole-plan problems stand on their own words.
  for (const problem of problems)
    if (!clauses.some((clause) => clause.problem === problem))
      clauses.push({ start: problem.start, end: problem.end, problem });
  return clauses.sort((a, b) => a.start - b.start);
}
