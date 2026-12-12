import { useId } from 'react';

interface Props {
  kind: 'portrait' | 'cover';
  /** Small thumbnails keep less blur so the bust stays recognizable. */
  compact?: boolean;
  label: string;
  className?: string;
}

/**
 * A blurred silhouette shown while an image's bytes or URL metadata are still
 * arriving. Vector art with blur in viewBox units, so it stays smooth at any
 * size and device pixel ratio.
 */
export function MediaLoadingPlaceholder({ kind, compact = false, label, className = '' }: Props) {
  const filterId = `media-loading-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const cover = kind === 'cover';
  return (
    <span
      role="img"
      aria-label={label}
      className={`media-loading block size-full bg-linear-to-b from-base-200 to-base-300 text-base-content/25 ${className}`}
    >
      <svg
        aria-hidden="true"
        viewBox={cover ? '0 0 1200 400' : '0 0 400 400'}
        preserveAspectRatio="xMidYMid slice"
        className="block size-full fill-current"
      >
        <defs>
          <filter
            id={filterId}
            filterUnits="userSpaceOnUse"
            x={cover ? -200 : -100}
            y={-100}
            width={cover ? 1600 : 600}
            height={600}
          >
            <feGaussianBlur stdDeviation={cover ? 12 : compact ? 7 : 11} />
          </filter>
        </defs>
        {cover ? (
          <g filter={`url(#${filterId})`}>
            <circle cx="820" cy="128" r="118" opacity=".22" />
            <circle cx="820" cy="128" r="54" opacity=".9" />
            <path
              opacity=".35"
              d="M-80 272 L40 214 L130 242 L250 168 L370 226 L470 186 L590 238 L700 178 L820 236 L930 192 L1050 228 L1150 172 L1280 220 V440 H-80 Z"
            />
            <path
              opacity=".6"
              d="M-80 304 C90 236 250 246 420 282 S740 306 900 260 S1130 236 1280 268 V440 H-80 Z"
            />
            <path d="M-80 350 C130 304 340 318 560 340 S920 364 1280 318 V440 H-80 Z" />
          </g>
        ) : (
          <g filter={`url(#${filterId})`}>
            <circle cx="200" cy="180" r="150" opacity=".2" />
            <path d="M28 440 V378 C28 304 88 266 164 252 Q200 274 236 252 C312 266 372 304 372 378 V440 Z" />
            <path d="M172 200 V250 Q200 266 228 250 V200 Z" />
            <ellipse cx="200" cy="152" rx="58" ry="70" />
            <path
              opacity=".8"
              d="M136 160 C128 96 162 64 204 64 C250 64 276 100 266 160 C256 124 234 106 200 106 C166 106 146 124 136 160 Z"
            />
          </g>
        )}
      </svg>
    </span>
  );
}
