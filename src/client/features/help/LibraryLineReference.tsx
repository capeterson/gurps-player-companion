import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';

const CATEGORIES: readonly (readonly [LibrarySectionKey, string])[] = [
  ['traits', 'Traits'],
  ['skills', 'Skills'],
  ['techniques', 'Techniques'],
  ['maneuvers', 'Maneuvers'],
  ['styles', 'Styles'],
  ['spells', 'Spells'],
  ['items', 'Items'],
  ['enchantments', 'Enchantments'],
  ['modifiers', 'Modifiers'],
  ['races', 'Races'],
  ['languages', 'Languages'],
  ['activeEffects', 'Temporary effects'],
  ['sources', 'Sources'],
];

/** Every line an entry can have, from the same definitions that read them. */
export function LibraryLineReference() {
  return (
    <div className="space-y-2">
      {CATEGORIES.map(([section, title]) => (
        <details key={section} className="collapse collapse-arrow border border-base-300">
          <summary className="collapse-title font-semibold">{title}</summary>
          <div className="collapse-content min-w-0 space-y-4">
            {ENTRY_LINES[section]
              .filter((line) => line.examples.length > 0)
              .map((line) => (
                <dl key={line.id} className="min-w-0 space-y-1">
                  {line.examples.map((example) => (
                    <div key={example.text}>
                      <dt className="whitespace-pre-line break-words">
                        <strong>{line.label}:</strong> {example.text}
                      </dt>
                      <dd className="text-sm text-base-content/70">{example.means}</dd>
                    </div>
                  ))}
                </dl>
              ))}
          </div>
        </details>
      ))}
    </div>
  );
}
