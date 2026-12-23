import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import type { SituationSheet } from '../../shared/domain/rollSituations.ts';
import { effect, rules, sheet, sheetInput, skill } from '../../shared/domain/situationFixture.ts';
import type { SummaryInput } from './characterSummary.ts';
import { publicCharacterHtml, renderPublicCharacter } from './publicCharacterPage.tsx';

const when = (label: string, value: object) =>
  effect({ ...value, conditionGroup: label, conditionLabel: label });
const riding = (value: number) => ({ target: 'skill', skillName: 'Riding', value });

afterEach(() => {
  setSystemTime();
});

describe('what the public page says of a situation', () => {
  it('prints no level that the skill’s own rule would not let anyone roll against', async () => {
    const orin = sheet({
      traits: [[when('mounted', riding(1)), when('rested', riding(2))]],
      skills: [skill('Riding', { procedures: rules('mounted: −3 to the roll') })],
    });
    const page = await renderPublicCharacter(orin, null, true);
    expect(page).toContain('Level 10; 12 rested');
    expect(page).not.toContain('11 mounted');
  });
  it('calculates so many sheets and no more, however many situations there are', async () => {
    let builds = 0;
    const many = sheet({
      traits: Array.from({ length: 90 }, (_, at) => [
        when(`s${String(at).padStart(2, '0')}`, { target: 'dodge', value: 1 }),
      ]),
      skills: [skill('Riding')],
    });
    const counted: SituationSheet = {
      ...many,
      rebuild: (state) => {
        builds++;
        return many.rebuild?.(state) ?? many;
      },
    };
    const page = await renderPublicCharacter(counted, null, true);
    expect(builds).toBe(40);
    expect(page).toContain('9 s39');
    expect(page).not.toContain('9 s40');
  });
});

describe('the page kept for one saved state', () => {
  /** As the rows of the database, of which only the revisions are compared. */
  const saved = (id: string, name: string, revision: number, more: object = {}) => {
    const { character, ...rest } = sheetInput({});
    return {
      ...rest,
      character: { ...character, id, name, revision, activeEffects: [], ...more },
    } as unknown as SummaryInput;
  };
  it('is worked out again only when something was saved', async () => {
    const read = (name: string, revision: number, plain = true) =>
      publicCharacterHtml(saved('kept', name, revision), null, plain);
    const first = await read('Orin', 1);
    expect(first).toContain('<h1>Orin</h1>');
    // The same revision cannot hold another name, so this shows it was not worked out again.
    expect(await read('Mara', 1)).toBe(first);
    expect(await read('Mara', 2)).toContain('<h1>Mara</h1>');
    expect(await read('Mara', 1, false)).toContain('<h1>Mara</h1>');
  });
  it('ends with a timed effect, which saves nothing when it runs out', async () => {
    setSystemTime(new Date('2026-01-01T10:00:00Z'));
    const read = (name: string) =>
      publicCharacterHtml(
        saved('timed', name, 1, {
          activeEffects: [
            { state: 'active', expiresAt: '2026-01-01T10:05:00Z', effects: [], capabilities: [] },
          ],
        }),
        null,
        true,
      );
    const first = await read('Orin');
    setSystemTime(new Date('2026-01-01T10:04:59Z'));
    expect(await read('Mara')).toBe(first);
    setSystemTime(new Date('2026-01-01T10:05:00Z'));
    expect(await read('Mara')).toContain('<h1>Mara</h1>');
  });
});
