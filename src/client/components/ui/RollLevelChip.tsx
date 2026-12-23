/**
 * Tappable skill/spell level for a table row's "Lvl" column. A computed
 * level opens the shared roll sheet for that target (dispatch only —
 * it mutates nothing, so read-only viewers can roll too). A null level
 * (e.g. a 0-point Very Hard skill, which has no attribute default —
 * B173/B170) stays a plain em-dash unless a situation could give one.
 */
interface RollLevelChipProps {
  level: number | null;
  /** The skill/spell name, used to build the "{name} level" / "Roll {name}" labels. */
  name: string;
  /** Overrides the null-level span's title (e.g. an explanatory B173 note). */
  title?: string | undefined;
  /** A missing level still opens the roll, where a situation supplies it. */
  opensWithoutLevel?: boolean;
  onRoll: (level: number | null) => void;
}

export function RollLevelChip({
  level,
  name,
  title,
  opensWithoutLevel = false,
  onRoll,
}: RollLevelChipProps) {
  if (level == null && !opensWithoutLevel) {
    return (
      <span className="num text-right font-medium" aria-label={`${name} level`} title={title}>
        —
      </span>
    );
  }
  return (
    <button
      type="button"
      // A coarse pointer gets a 44px-tall hit area within the cell padding.
      className="num relative rounded-md bg-primary/10 px-2 py-0.5 text-right text-base font-bold text-primary transition hover:bg-primary/20 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-2"
      aria-label={`Roll ${name}`}
      title={`Roll ${name}`}
      onClick={() => onRoll(level)}
    >
      {level ?? '—'}
    </button>
  );
}
