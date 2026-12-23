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
    expect(page).toContain('12 rested');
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

describe('public spell details', () => {
  it('shows class after college and plain resistance wording once after Class in both documents', async () => {
    const spell = {
      id: 'glass-signal',
      characterId: 'c',
      name: 'Glass Signal',
      college: 'Light',
      points: 2,
      baseEnergyCost: 2,
      maintenanceCost: null,
      castingTime: null,
      duration: null,
      prerequisites: null,
      notes: null,
      librarySpellId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const character = sheet({
      more: {
        spells: [
          {
            ...spell,
            spellClasses: ['Information', 'Area'],
            resistedBy: 'Will−2;  **HT** & <b>see text</b>.',
          },
          { ...spell, id: 'glow-mark', name: 'Glow Mark' },
        ],
      },
    });

    for (const plainHtml of [false, true]) {
      const page = await renderPublicCharacter(character, null, plainHtml);
      const glassSignal = page.match(
        /<tbody><tr class="entry"><th scope="row">Glass Signal.*?<\/tbody>/s,
      )?.[0];
      const glowMark = page.match(
        /<tbody><tr class="entry"><th scope="row">Glow Mark.*?<\/tbody>/s,
      )?.[0];
      expect(glassSignal).toContain('Light · Class: Information, Area · IQ/H');
      expect(glassSignal).toContain('Light<span class="meta">Class: Information, Area</span>');
      expect(glowMark).toContain('Light · IQ/H');
      expect(glowMark).not.toContain('Class:');
      expect(glowMark).not.toContain('Resisted by');
      expect(glassSignal?.match(/Resisted by/g)).toEqual(['Resisted by']);
      expect(glassSignal).toMatch(
        /Class: Information, Area.*<\/tr><tr class="detail">.*Resisted by.*Will−2; {2}\*\*HT\*\* &amp; &lt;b&gt;see text&lt;\/b&gt;\./s,
      );
    }
  });
});

describe('public equipment details', () => {
  const gear = {
    characterId: 'c',
    quantity: 1,
    weightLbs: 2,
    cost: 50,
    notes: null,
    parentId: null,
    externalLocation: null,
    worn: false,
    equipped: true,
    isContainer: false,
    hideawayCapacityLbs: 0,
    weightReductionPercent: 0,
    isArmor: false,
    armor: null,
    powerstoneData: null,
    magicItemData: null,
    enchantments: null,
    libraryItemId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  it('prints standalone equipment ratings with the details and suppresses only LC when off', async () => {
    const character = sheet({
      more: {
        inventory: [
          { ...gear, id: 'key', name: 'Window key', weaponData: null, legalityClass: 0 },
          {
            ...gear,
            id: 'coil',
            name: 'Weather coil',
            weaponData: null,
            techLevel: { min: 8, max: 10 },
            superscience: true,
            legalityClass: 4,
          },
        ],
      },
    });

    for (const plainHtml of [false, true]) {
      const page = await renderPublicCharacter(character, null, plainHtml);
      expect(page).toMatch(/Window key.*?<\/tr><tr class="detail">.*?<p class="line">LC 0<\/p>/s);
      expect(page).toContain('<p class="line">TL 8–10 · Superscience · LC 4</p>');

      const off = await renderPublicCharacter(
        { ...character, enforceLegalityClass: false },
        null,
        plainHtml,
      );
      expect(off).toContain('<p class="line">TL 8–10 · Superscience</p>');
      expect(off).not.toContain('LC 0');
      expect(off).not.toContain('LC 4');
    }
  });

  it('shows ammo weight for the recorded attack mode only, in either document', async () => {
    const character = sheet({
      more: {
        inventory: [
          {
            ...gear,
            id: 'launcher',
            name: 'Signal Launcher',
            weaponData: {
              modes: [
                {
                  key: 'signal',
                  name: 'Signal',
                  ranged: { shots: '1(3)' },
                  ammoWeight: { weightLbs: 0.4, per: 'reload' },
                },
                { key: 'marker', name: 'Marker', ranged: { shots: '1(3)' } },
              ],
            },
          },
        ],
      },
    });

    for (const plainHtml of [false, true]) {
      const page = await renderPublicCharacter(character, null, plainHtml);
      const modes = Array.from(page.matchAll(/<div class="mode">(.*?)<\/div>/gs), (m) => m[1]);
      const signal = modes.find((mode) => mode?.includes('<strong>Signal</strong>'));
      const marker = modes.find((mode) => mode?.includes('<strong>Marker</strong>'));
      expect(signal).toContain('0.4 lb per full reload');
      expect(marker).toContain('1(3)');
      expect(marker).not.toContain('Ammo weight');
    }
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
