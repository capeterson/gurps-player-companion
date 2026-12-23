import { useId, useState } from 'react';
import type { HitLocation } from '../../../../../shared/constants/hitLocations.ts';
import type { ArmorFacing, DrByLocationMap } from '../../../../../shared/domain/armorDr.ts';
import { effectiveDrAgainstAttack } from '../../../../../shared/domain/injuryCalc.ts';
import { AppIcon } from '../../../../components/ui/AppIcon.tsx';
import { SituationSign } from '../situations/SituationTag.tsx';
import { locationLabel } from './armorViewOptions.ts';
import './armor.css';

interface Zone {
  id: HitLocation;
  side: 'left' | 'right';
  y: number;
  point: readonly [number, number];
  d: string;
}

/** The reviewed rounded silhouette; left/right are the character's perspective. */
const FRONT: readonly Zone[] = [
  {
    id: 'skull',
    side: 'left',
    y: 56,
    point: [249, 73],
    d: 'M246 84C246 66 257 54 280 54C303 54 314 66 314 84Z',
  },
  {
    id: 'face',
    side: 'right',
    y: 93,
    point: [311, 103],
    d: 'M246 89H314C314 110 300 124 280 124C260 124 246 110 246 89Z',
  },
  {
    id: 'neck',
    side: 'left',
    y: 159,
    point: [264, 143],
    d: 'M264 129H296L300 150L280 161L260 150Z',
  },
  {
    id: 'torso',
    side: 'right',
    y: 223,
    point: [331, 205],
    d: 'M256 154L280 168L304 154L330 167L335 211L323 246L322 309Q280 321 238 309L237 246L225 211L230 167Z',
  },
  {
    id: 'arm_right',
    side: 'left',
    y: 240,
    point: [188, 231],
    d: 'M218 169L204 175Q192 181 188 198L172 246L166 289L158 333L183 341L196 298L201 254L215 212Z',
  },
  {
    id: 'arm_left',
    side: 'right',
    y: 163,
    point: [359, 207],
    d: 'M342 169L356 175Q368 181 372 198L388 246L394 289L402 333L377 341L364 298L359 254L345 212Z',
  },
  {
    id: 'hand_right',
    side: 'left',
    y: 352,
    point: [153, 366],
    d: 'M156 339L182 348L179 369L168 386Q164 390 161 384L157 391Q153 394 150 390L141 380Q138 376 142 366Z',
  },
  {
    id: 'hand_left',
    side: 'right',
    y: 352,
    point: [407, 366],
    d: 'M404 339L378 348L381 369L392 386Q396 390 399 384L403 391Q407 394 410 390L419 380Q422 376 418 366Z',
  },
  {
    id: 'groin',
    side: 'right',
    y: 412,
    point: [306, 359],
    d: 'M238 316Q280 328 322 316L326 355L307 378L280 359L253 378L234 355Z',
  },
  {
    id: 'leg_right',
    side: 'left',
    y: 487,
    point: [225, 482],
    d: 'M234 364L251 386L276 369L273 441L264 497L258 556H227L222 507L220 459L223 410Z',
  },
  {
    id: 'leg_left',
    side: 'right',
    y: 487,
    point: [335, 482],
    d: 'M326 364L309 386L284 369L287 441L296 497L302 556H333L338 507L340 459L337 410Z',
  },
  {
    id: 'foot_right',
    side: 'left',
    y: 583,
    point: [220, 585],
    d: 'M226 563H257L259 590Q259 599 250 601H214Q208 599 211 591Z',
  },
  {
    id: 'foot_left',
    side: 'right',
    y: 583,
    point: [340, 585],
    d: 'M303 563H334L349 591Q352 599 346 601H310Q301 599 301 590Z',
  },
  {
    id: 'vitals',
    side: 'right',
    y: 282,
    point: [295, 236],
    d: 'M265 217Q280 207 295 217V245L280 258L265 245Z',
  },
  // Eyes follow face in paint order so both small shapes remain clickable.
  {
    id: 'eye',
    side: 'left',
    y: 107,
    point: [252, 92],
    d: 'M252 88H273V96H252ZM287 88H308V96H287Z',
  },
];

// The far limbs are staggered in profile so they remain selectable. The
// mirrored view swaps anatomical sides, not just the drawing.
const RIGHT: readonly Zone[] = [
  { id: 'skull', side: 'left', y: 56, point: [247, 75], d: 'M246 84Q245 54 277 54Q309 54 310 84Z' },
  {
    id: 'face',
    side: 'right',
    y: 93,
    point: [316, 103],
    d: 'M247 89H309L319 104L310 107L307 121Q299 127 279 119L266 115Z',
  },
  { id: 'eye', side: 'left', y: 116, point: [296, 93], d: 'M294 88H308V96H294Z' },
  { id: 'neck', side: 'left', y: 176, point: [261, 139], d: 'M265 120L292 129L298 152L256 150Z' },
  {
    id: 'arm_left',
    side: 'right',
    y: 157,
    point: [350, 222],
    d: 'M302 167Q320 168 327 187L357 251L374 326L351 332L328 260L300 211Z',
  },
  {
    id: 'hand_left',
    side: 'right',
    y: 350,
    point: [378, 352],
    d: 'M352 338L375 332L385 363L380 377L369 380L360 368Z',
  },
  {
    id: 'leg_left',
    side: 'right',
    y: 487,
    point: [338, 472],
    d: 'M273 368L308 356L341 452L350 555H319L294 460L259 405Z',
  },
  {
    id: 'foot_left',
    side: 'right',
    y: 583,
    point: [377, 588],
    d: 'M320 563H350L385 585Q394 598 382 601H320Z',
  },
  {
    id: 'torso',
    side: 'right',
    y: 220,
    point: [331, 207],
    d: 'M259 156L298 158Q335 179 332 222L317 264L310 311H235L242 254Q220 180 259 156Z',
  },
  {
    id: 'vitals',
    side: 'right',
    y: 282,
    point: [317, 233],
    d: 'M292 216Q308 208 319 217L315 242L301 255L290 243Z',
  },
  {
    id: 'groin',
    side: 'right',
    y: 412,
    point: [310, 351],
    d: 'M233 318H309L313 349L283 379L222 361Q218 338 233 318Z',
  },
  {
    id: 'leg_right',
    side: 'left',
    y: 487,
    point: [216, 482],
    d: 'M222 368L278 385L266 452L233 556H200L215 465Z',
  },
  {
    id: 'foot_right',
    side: 'left',
    y: 583,
    point: [202, 585],
    d: 'M200 563H233L267 586Q277 600 264 601H196Z',
  },
  {
    id: 'arm_right',
    side: 'left',
    y: 240,
    point: [219, 235],
    d: 'M276 178Q252 163 239 191L207 249L174 330L197 340L240 263L281 207Q290 189 276 178Z',
  },
  {
    id: 'hand_right',
    side: 'left',
    y: 352,
    point: [165, 366],
    d: 'M172 336L195 346L186 374L172 387L159 378L158 365Z',
  },
];

const OPPOSITE: Partial<Record<HitLocation, HitLocation>> = {
  arm_left: 'arm_right',
  arm_right: 'arm_left',
  hand_left: 'hand_right',
  hand_right: 'hand_left',
  leg_left: 'leg_right',
  leg_right: 'leg_left',
  foot_left: 'foot_right',
  foot_right: 'foot_left',
};

function mirror(zone: Zone): Zone {
  return {
    ...zone,
    side: zone.side === 'left' ? 'right' : 'left',
    point: [560 - zone.point[0], zone.point[1]],
  };
}

const BACK = FRONT.map((zone): Zone => {
  const rear = mirror(zone);
  switch (zone.id) {
    case 'skull':
      return { ...rear, d: 'M246 85Q246 54 280 54Q314 54 314 85Q314 124 280 124Q246 124 246 85Z' };
    case 'face':
    case 'eye':
      // Occluded anatomy remains available through its named callout.
      return { ...rear, d: '' };
    case 'torso':
      return {
        ...rear,
        d: 'M260 154Q280 170 300 154L333 166L336 201L320 257L324 309Q280 298 236 309L240 257L224 201L227 166Z',
      };
    case 'groin':
      return { ...rear, d: 'M236 316Q280 305 324 316L326 355Q306 378 280 359Q254 378 234 355Z' };
    default:
      return rear;
  }
});

// Space labels evenly down each side, independent of anatomical paint order.
function layout(zones: readonly Zone[]) {
  const rows = { left: 0, right: 0 };
  const labels = [...zones]
    .sort((a, b) => a.y - b.y)
    .map((zone) => {
      const row = zone.id.startsWith('foot_') ? 8 : ++rows[zone.side];
      return { ...zone, row, y: 20 + ((row - 0.5) * 610) / 8 };
    });
  return { zones, labels };
}

const VIEWS = {
  front: layout(FRONT),
  right: layout(RIGHT),
  back: layout(BACK),
  left: layout(RIGHT.map((zone) => ({ ...mirror(zone), id: OPPOSITE[zone.id] ?? zone.id }))),
};
const TURNS: Record<ArmorFacing, [ArmorFacing, ArmorFacing]> = {
  front: ['left', 'right'],
  right: ['front', 'back'],
  back: ['right', 'left'],
  left: ['back', 'front'],
};

function Orientation({
  facing,
  onTurn,
}: { facing: ArmorFacing; onTurn: (next: ArmorFacing) => void }) {
  const turn = (index: 0 | 1) => {
    const next = TURNS[facing][index];
    return (
      <button
        type="button"
        className="btn btn-ghost btn-square h-11 w-11"
        aria-label={`Rotate to ${next} view`}
        onClick={() => onTurn(next)}
      >
        <span className={index === 0 ? 'rotate-180' : ''}>
          <AppIcon name="chevronRight" size={18} />
        </span>
      </button>
    );
  };
  return (
    <fieldset aria-label="Armor facing" className="flex items-center justify-center">
      {turn(0)}
      <span className="w-24 text-center text-sm font-medium" aria-live="polite">
        {locationLabel(facing)} view
      </span>
      {turn(1)}
    </fieldset>
  );
}

/** The switch is beside the selected location's DR; on the figure it is only a sign. */
function CalloutValue({ value, sign }: { value: string; sign?: LocationSign | null | undefined }) {
  return (
    <b
      className={`inline-flex shrink-0 items-center gap-1 ${sign?.raised ? 'situation-raised font-bold!' : ''}`}
    >
      {sign && (
        <span className={sign.on ? '' : 'text-muted'}>
          <SituationSign on={sign.on} />
        </span>
      )}
      {value}
    </b>
  );
}

export interface LocationSign {
  readonly on: boolean;
  readonly raised: boolean;
}

/** Callouts own keyboard focus; the artwork provides larger pointer targets. */
export function HitLocationMap({
  selected,
  onSelect,
  valueFor,
  signFor,
  ariaFor,
  title,
  className = '',
  inherited = [],
  facing = 'front',
  onTurn,
  custom = [],
  disabled = () => false,
  hatch = () => false,
}: {
  selected: string | readonly string[];
  inherited?: readonly string[];
  facing?: ArmorFacing;
  onTurn?: (next: ArmorFacing) => void;
  custom?: readonly string[];
  onSelect: (location: string) => void;
  valueFor?: (location: string) => string;
  /** Whether a situation could change this value, does now, and raises it. */
  signFor?: ((location: string) => LocationSign | null) | undefined;
  ariaFor?: (location: string) => string;
  title: string;
  className?: string;
  disabled?: (location: string) => boolean;
  hatch?: (location: string) => boolean;
}) {
  const id = useId();
  const [hovered, setHovered] = useState<string | null>(null);
  const { zones, labels } = VIEWS[facing];
  const isSelected = (key: string) =>
    typeof selected === 'string' ? selected === key : selected.includes(key);
  const mirrored = facing === 'back' || facing === 'left';
  return (
    <fieldset aria-label={title} className={`armor-map-container ${className}`}>
      {onTurn && <Orientation facing={facing} onTurn={onTurn} />}
      <div className="armor-map">
        <svg viewBox="0 20 560 610" aria-hidden="true">
          <defs>
            <pattern
              id={`${id}-open`}
              patternUnits="userSpaceOnUse"
              width="7"
              height="7"
              patternTransform="rotate(40)"
            >
              <rect width="7" height="7" fill="var(--color-base-200)" />
              <path d="M0 0V7" stroke="var(--color-base-300)" strokeWidth="2" />
            </pattern>
          </defs>
          <g className="armor-leaders">
            {labels.map((zone) => (
              <path
                key={zone.id}
                d={`M${zone.side === 'left' ? 120 : 440} ${zone.y}L${zone.point.join(' ')}`}
              />
            ))}
          </g>
          <g transform={mirrored ? 'translate(560 0) scale(-1 1)' : undefined}>
            {zones.map(
              ({ id: key, d }) =>
                d && (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: each path has a corresponding native button below.
                  <path
                    key={key}
                    d={d}
                    data-location={key}
                    className={`armor-zone ${isSelected(key) ? 'is-selected' : ''} ${inherited.includes(key) ? 'is-inherited' : ''} ${hovered === key ? 'is-hovered' : ''}`}
                    style={hatch(key) ? { fill: `url(#${id}-open)` } : undefined}
                    aria-disabled={disabled(key)}
                    onClick={(event) =>
                      event.currentTarget.ownerDocument.getElementById(`${id}-${key}`)?.click()
                    }
                    onPointerEnter={() => setHovered(key)}
                    onPointerLeave={() => setHovered(null)}
                  />
                ),
            )}
            {facing === 'back' && (
              <path
                className="armor-back"
                d="M280 176V287M239 183Q242 217 266 218M321 183Q318 217 294 218M280 328V355"
              />
            )}
          </g>
        </svg>
        {labels.map((zone) => (
          <button
            key={zone.id}
            id={`${id}-${zone.id}`}
            type="button"
            className={`armor-callout ${zone.side} ${hovered === zone.id ? 'is-hovered' : ''} ${inherited.includes(zone.id) ? 'is-inherited' : ''}`}
            style={{ gridRow: zone.row }}
            aria-label={ariaFor?.(zone.id)}
            aria-pressed={isSelected(zone.id)}
            disabled={disabled(zone.id)}
            onClick={() => onSelect(zone.id)}
            onFocus={() => setHovered(zone.id)}
            onBlur={() => setHovered(null)}
            onPointerEnter={() => setHovered(zone.id)}
            onPointerLeave={() => setHovered(null)}
          >
            <span>{locationLabel(zone.id)}</span>
            {valueFor && <CalloutValue value={valueFor(zone.id)} sign={signFor?.(zone.id)} />}
          </button>
        ))}
      </div>
      {custom.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {custom.map((key) => (
            <button
              type="button"
              key={key}
              className={`btn h-auto min-h-11 max-w-full [overflow-wrap:anywhere] ${isSelected(key) ? 'btn-primary' : 'btn-outline'}`}
              aria-label={ariaFor?.(key)}
              aria-pressed={isSelected(key)}
              onClick={() => onSelect(key)}
            >
              {locationLabel(key)}{' '}
              {valueFor && <CalloutValue value={valueFor(key)} sign={signFor?.(key)} />}
            </button>
          ))}
        </div>
      )}
    </fieldset>
  );
}

export function ArmorLocationMap({
  facing,
  onTurn,
  custom,
  map,
  type,
  divisor,
  known,
  protectNaturalDr = false,
  selected,
  onSelect,
  signFor,
}: {
  signFor?: ((location: string) => LocationSign | null) | undefined;
  facing: ArmorFacing;
  onTurn: (next: ArmorFacing) => void;
  custom: readonly string[];
  map: DrByLocationMap;
  type: string;
  divisor: string;
  known: boolean;
  protectNaturalDr?: boolean;
  selected: string;
  onSelect: (location: string) => void;
}) {
  const dr = (location: string) =>
    effectiveDrAgainstAttack(type, map.get(location), divisor, protectNaturalDr);
  return (
    <HitLocationMap
      facing={facing}
      onTurn={onTurn}
      custom={custom}
      selected={selected}
      onSelect={onSelect}
      title="Armor locations — select a zone or its label"
      valueFor={(location) => (known ? String(dr(location)) : '—')}
      signFor={signFor}
      ariaFor={(location) =>
        `${locationLabel(location)}, ${known ? `DR ${dr(location)}` : 'DR unavailable'}`
      }
      hatch={(location) => known && dr(location) === 0}
    />
  );
}
