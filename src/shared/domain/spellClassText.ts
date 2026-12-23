import { SPELL_CLASSES, type SpellClasses } from '../schemas/spellClasses.ts';

const classByName = new Map(SPELL_CLASSES.map((label) => [label.toLowerCase(), label]));

export function parseSpellClassText(text: string): SpellClasses | null {
  if (!text.trim()) return null;
  const classes: SpellClasses = [];
  for (const part of text.split(',')) {
    const name = part.trim();
    const label = classByName.get(name.toLowerCase());
    if (!label)
      throw new Error(
        name
          ? `Unknown spell class “${name}”. Use ${SPELL_CLASSES.join(', ')}.`
          : 'Write a class after each comma, or remove the extra comma.',
      );
    if (classes.includes(label)) throw new Error(`List ${label} only once.`);
    classes.push(label);
  }
  return classes;
}

export function formatSpellClasses(classes?: readonly SpellClasses[number][] | null): string {
  return classes?.join(', ') ?? '';
}
