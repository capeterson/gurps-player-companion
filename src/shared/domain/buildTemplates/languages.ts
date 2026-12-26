import type { BuildTarget } from '../../schemas/buildTemplate.ts';
import {
  LANGUAGE_MIN_IQ,
  NATIVE_ALLOWANCE_PER_HALF,
  SPOKEN_POINTS,
  WRITTEN_POINTS,
  allowsSplitNativeTongue,
  computeLanguagePoints,
  languageCreate,
  usedNativeAllowance,
} from '../../schemas/language.ts';
import type { CharacterDetailInputLanguage } from '../characterDetail.ts';
import { canonicalLibraryKey as key } from '../libraryIdentity.ts';
import {
  type Buy,
  type Evaluation,
  Problem,
  keep,
  metadata,
  option,
  sameName,
  settle,
} from './context.ts';
import { resolve } from './plan.ts';

function describe(
  r: Pick<CharacterDetailInputLanguage, 'name' | 'spokenFluency' | 'writtenFluency' | 'points'>,
) {
  return `${r.name}: ${r.spokenFluency}/${r.writtenFluency} [${r.points}]`;
}

/** A saved discount is evidence of an allowance, not permission to rewrite
 * that row. Require an explicit assignment for ambiguous half-discounts. */
function native(ctx: Evaluation, buy: Buy, row?: CharacterDetailInputLanguage) {
  const { nativeSpoken, nativeWritten } = ctx.input.answers;
  const rows = ctx.sheet.languages;
  const claims = (claim: typeof nativeSpoken) =>
    !!claim &&
    ('answerId' in claim ? claim.answerId === buy.origin.answerId : claim.ownedId === row?.id);
  const requested = { spoken: claims(nativeSpoken), written: claims(nativeWritten) };
  const used = { spoken: false, written: false };
  const ownerId = (claim: typeof nativeSpoken) => {
    if (!claim) return undefined;
    if ('ownedId' in claim) return claim.ownedId;
    if (claim.answerId === buy.origin.answerId) return row?.id;
    const other = ctx.buys.find((b) => b.origin.answerId === claim.answerId);
    if (other?.target.kind !== 'language') return undefined;
    const ref = other.pick.entry ?? ('key' in other.target.entry ? other.target.entry : null);
    const source =
      ref &&
      ctx.input.catalog.languages.find(
        (l) => sameName(l.key || l.name, ref.key) && (l.sourceId ?? null) === ref.sourceId,
      );
    return other.pick.ownedId ?? rows.find((r) => r.libraryLanguageId === source?.id)?.id;
  };
  const spokenId = ownerId(nativeSpoken);
  const writtenId = ownerId(nativeWritten);
  for (const saved of rows) {
    const discount =
      computeLanguagePoints(saved.spokenFluency, saved.writtenFluency) - saved.points;
    const assigned = { spoken: spokenId === saved.id, written: writtenId === saved.id };
    const assignedAny = assigned.spoken || assigned.written;
    const ambiguous =
      discount !== 0 &&
      discount !== NATIVE_ALLOWANCE_PER_HALF * 2 &&
      (discount !== NATIVE_ALLOWANCE_PER_HALF ||
        (saved.spokenFluency !== 'n/a' && saved.writtenFluency !== 'n/a'));
    if (ambiguous && !assignedAny && (requested.spoken || requested.written || saved === row))
      throw new Problem(`Which native allowance does ${saved.name} use?`, 'unanswered');
    const prior = ambiguous && assignedAny ? assigned : usedNativeAllowance([saved]);
    if (saved === row) {
      used.spoken = prior.spoken;
      used.written = prior.written;
    } else if (
      (requested.spoken && (assigned.spoken || prior.spoken)) ||
      (requested.written && (assigned.written || prior.written))
    )
      throw new Problem(`${saved.name} already uses that native allowance.`);
  }
  return { spoken: requested.spoken || used.spoken, written: requested.written || used.written };
}

export function projectLanguage(
  ctx: Evaluation,
  buy: Buy,
  target: Extract<BuildTarget, { kind: 'language' }>,
) {
  const source = resolve(ctx, buy, target, ctx.input.catalog.languages);
  const { name } = source;
  ctx.claim(buy, 'language', key(source.key || name));
  const rows = ctx.sheet.languages;
  const row = ctx.existing(
    buy,
    rows.filter((r) => r.libraryLanguageId === source.id || sameName(name, r.name)),
    (r) => r.libraryLanguageId === source.id,
  );
  let spoken = option(target.spoken, buy.pick.spoken, 'spoken fluency');
  let written = option(target.written, buy.pick.written, 'written fluency');
  if (source.isSignLanguage && written !== 'n/a') throw new Problem(`${name} has no written half.`);
  if (spoken === 'n/a' && (source.isSignLanguage || written === 'n/a'))
    throw new Problem(`Choose a usable half of ${name}.`);
  if (row && !buy.check && buy.pick.resolution === 'keep_mine') return keep(buy, row.points);
  const allowance = native(ctx, buy, row);
  if ((allowance.spoken && spoken === 'n/a') || (allowance.written && written === 'n/a'))
    throw new Problem(`That half of ${name} cannot claim the native allowance.`);
  buy.funding = computeLanguagePoints(spoken, written, allowance);
  const linked = row?.libraryLanguageId === source.id;
  if (
    row &&
    linked &&
    ((!buy.exact && buy.pick.resolution !== 'use_template') || ctx.input.answers.mode === 'combine')
  ) {
    if (SPOKEN_POINTS[row.spokenFluency] > SPOKEN_POINTS[spoken]) spoken = row.spokenFluency;
    if (WRITTEN_POINTS[row.writtenFluency] > WRITTEN_POINTS[written]) written = row.writtenFluency;
  }
  const points = computeLanguagePoints(spoken, written, allowance);
  const value = languageCreate.parse({
    name,
    spokenFluency: spoken,
    writtenFluency: written,
    points,
    libraryLanguageId: source.id,
    notes: row ? row.notes : source.description,
  });
  buy.line.label = describe(value).slice(0, 160);
  if (
    row &&
    linked &&
    spoken === row.spokenFluency &&
    written === row.writtenFluency &&
    (points === row.points || buy.pick.resolution !== 'use_template')
  ) {
    if (points !== row.points) buy.line.deviation = `Keep saved price [${row.points}]`;
    settle(buy, row.points, row.points);
    return;
  }
  if (buy.check) throw new Problem(`${describe(value)} is required.`);
  if (ctx.sheet.character.iq + (ctx.race.attributeModifiers.iq ?? 0) < LANGUAGE_MIN_IQ)
    throw new Problem(
      `Learning ${name} or claiming a native allowance requires IQ ${LANGUAGE_MIN_IQ}.`,
    );
  const reduction =
    !!row &&
    (!linked ||
      SPOKEN_POINTS[row.spokenFluency] > SPOKEN_POINTS[spoken] ||
      WRITTEN_POINTS[row.writtenFluency] > WRITTEN_POINTS[written]);
  if (reduction && !buy.pick.resolution)
    throw new Problem(`Keep your ${name} or use the template value?`, 'unanswered');
  const id = row?.id ?? ctx.create(buy);
  const delta = points - (row?.points ?? 0);
  settle(buy, points, points - delta);
  ctx.change(
    buy,
    { kind: 'language', id },
    row ? describe(row) : null,
    describe(value),
    delta,
    reduction,
  );
  ctx.writes.push({ kind: 'language', id, operation: row ? 'update' : 'create', value });
  const next = {
    ...metadata(ctx, id),
    ...value,
    notes: value.notes ?? null,
    libraryLanguageId: source.id,
  };
  if (row) rows[rows.indexOf(row)] = next;
  else rows.push(next);
}

export function validateAllowances(ctx: Evaluation) {
  const { homeCulture, nativeSpoken, nativeWritten } = ctx.input.answers;
  const languageOwners = new Set<string>();
  if (
    (nativeSpoken || nativeWritten) &&
    ctx.sheet.character.iq + (ctx.race.attributeModifiers.iq ?? 0) < LANGUAGE_MIN_IQ
  )
    ctx.issue('illegal', `Claiming a native language requires IQ ${LANGUAGE_MIN_IQ}.`);
  for (const claim of [nativeSpoken, nativeWritten, homeCulture]) {
    if (!claim) continue;
    const culture = claim === homeCulture;
    const rows = culture
      ? ctx.sheet.traits.filter((t) => t.kind === 'cultural_familiarity')
      : ctx.sheet.languages;
    const buy =
      'answerId' in claim
        ? ctx.buys.find(
            (b) =>
              b.origin.answerId === claim.answerId &&
              !b.check &&
              b.target.kind === (culture ? 'culture' : 'language'),
          )
        : undefined;
    const id =
      'ownedId' in claim
        ? claim.ownedId
        : (buy?.line.ownedIds[0] ??
          ctx.changes.flatMap((c) =>
            c.answerId === claim.answerId && 'id' in c.subject ? [c.subject.id] : [],
          )[0]);
    if (!id || !rows.some((r) => r.id === id)) {
      ctx.issue(
        'unanswered',
        `Identify the purchase using the ${culture ? 'home culture' : 'native language'} allowance.`,
      );
      continue;
    }
    if (!culture) {
      languageOwners.add(id);
      const saved = ctx.sheet.languages.find((l) => l.id === id);
      if (
        (claim === nativeSpoken && saved?.spokenFluency === 'n/a') ||
        (claim === nativeWritten && saved?.writtenFluency === 'n/a')
      )
        ctx.issue('illegal', 'Choose an applicable half of the native language.');
    } else if (rows.some((r) => r.id !== id && r.points === 0))
      ctx.issue('illegal', 'Only one home culture is free.');
  }
  // Compare claims with discounted rows already owned, not only this plan.
  // Unrelated builds don't reopen previous language pricing decisions.
  if (languageOwners.size) {
    for (const row of ctx.sheet.languages) {
      const used = usedNativeAllowance([row]);
      if (used.spoken || used.written) languageOwners.add(row.id);
    }
  }
  if (
    languageOwners.size > 1 &&
    !allowsSplitNativeTongue(ctx.sheet.traits) &&
    !allowsSplitNativeTongue(ctx.race.traits)
  )
    ctx.issue('illegal', 'Splitting the native tongue requires Deafness or Mute (B25).');
}
