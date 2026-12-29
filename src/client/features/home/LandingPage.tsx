import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { guestAvailability } from '../../../shared/schemas/auth.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { BrandMark } from '../../components/ui/BrandMark.tsx';
import { modeLabel, oppositeMode, setThemeMode, useThemeState } from '../../lib/theme.ts';

/** Whether this server offers the read-only guest preview. Hidden until confirmed. */
function usePreviewAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/auth/guest', { signal: controller.signal })
      .then(async (response) =>
        response.ok ? guestAvailability.parse(await response.json()).available : false,
      )
      .then(setAvailable)
      .catch(() => setAvailable(false));
    return () => controller.abort();
  }, []);
  return available;
}

export function LandingPage() {
  const { mode } = useThemeState();
  const previewAvailable = usePreviewAvailable();
  return (
    <div className="min-h-dvh bg-base-200 arcane-edge">
      <header className="relative mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-8">
        <Link to="/" className="flex items-center gap-3 no-cap">
          <BrandMark />
          <span className="font-display font-semibold">Sunbolt</span>
        </Link>
        <nav aria-label="Public navigation" className="flex items-center gap-2">
          <button
            type="button"
            className="btn btn-ghost btn-square btn-sm"
            aria-label={`Switch to ${modeLabel(oppositeMode(mode))} mode`}
            onClick={() => setThemeMode(oppositeMode(mode))}
          >
            <AppIcon name={mode === 'dark' ? 'sun' : 'moon'} size={20} />
          </button>
          <Link to="/login" className="btn btn-ghost btn-sm">
            Sign in
          </Link>
        </nav>
      </header>
      <main className="relative mx-auto max-w-6xl px-5 pb-16 sm:px-8">
        <section className="hero py-12 sm:py-20">
          <div className="hero-content w-full flex-col gap-10 p-0 lg:flex-row lg:items-start">
            <div className="max-w-xl flex-1 space-y-6 xl:max-w-3xl">
              <p className="label-eyebrow">For GURPS 4e · At the table and on the go</p>
              <h1 className="font-display text-4xl font-semibold leading-tight sm:text-5xl xl:text-6xl">
                Your next adventure.
                <br />
                All on one sheet.
              </h1>
              <p className="text-lg leading-relaxed text-base-content/75">
                Build a character with your group’s rules, roll straight from the sheet, and see how
                a change of gear affects your next fight. Sunbolt keeps the party’s sheets, shared
                library, and session notes together.
              </p>
              <div className="flex flex-wrap gap-3">
                <Link to="/register" className="btn btn-primary">
                  Create your account
                </Link>
                {previewAvailable && (
                  <Link to="/preview" className="btn btn-outline">
                    Try without an account
                  </Link>
                )}
              </div>
              {previewAvailable && (
                <p className="text-sm text-muted">
                  The lighthouse keeper is missing. Meet the six adventurers searching the Lantern
                  Coast and follow their clues in the adventure log. This preview is read-only.
                </p>
              )}
              <p className="text-sm text-muted">
                Install Sunbolt from your browser on a phone, tablet, or computer. Open your
                characters online once, then keep editing offline.
              </p>
            </div>
            <figure className="w-full max-w-xs shrink-0 overflow-hidden rounded-box border border-base-300 shadow-arcane-lg">
              <img
                src="/screenshots/combat-mobile.png"
                alt="Sunbolt's mobile Combat sheet with HP and FP controls and a weapon attack list."
                width="430"
                height="932"
                fetchPriority="high"
              />
            </figure>
          </div>
        </section>
        <section className="space-y-8">
          <div className="grid gap-4 md:grid-cols-3">
            {[
              [
                'Spend your points',
                'Start from a campaign template or build from scratch. Check the cost of a trait and see how much another point in a skill will buy you.',
              ],
              [
                'Pack for the job',
                'Save a travel loadout and a fighting kit. Compare encumbrance and Move before switching, then restore what you had equipped.',
              ],
              [
                'Share your sheet',
                'Send a read-only link to someone outside the campaign. They can browse your gear, print the sheet, or save a copy without signing in.',
              ],
            ].map(([title, body]) => (
              <article key={title} className="card card-border bg-base-100">
                <div className="card-body">
                  <h2 className="card-title font-display">{title}</h2>
                  <p className="text-muted leading-relaxed">{body}</p>
                </div>
              </article>
            ))}
          </div>
          <figure className="card card-border overflow-hidden bg-base-100">
            <img
              src="/screenshots/skills-desktop.png"
              alt="Kestrel Vale’s skills, with points, governing attributes, and roll targets."
              width="1440"
              height="1370"
              loading="lazy"
            />
            <figcaption className="px-6 py-4 text-sm text-muted">
              Check Kestrel’s Stealth before slipping past a guard. Open a skill to see how it
              works, or roll its level with modifiers for the situation.
            </figcaption>
          </figure>
          <figure className="card card-border overflow-hidden bg-base-100">
            <img
              src="/screenshots/armor-desktop.png"
              alt="Sunbolt Combat section showing armor coverage, active defenses, and damage protection."
              width="1224"
              height="865"
              loading="lazy"
            />
            <figcaption className="px-6 py-4 text-sm text-muted">
              A blade gets past your shield. Choose where it landed and preview the injury after
              armor before you apply it to HP.
            </figcaption>
          </figure>
          <figure className="card card-border overflow-hidden bg-base-100">
            <img
              src="/screenshots/campaign-desktop.png"
              alt="The Lantern Coast campaign with its party roster, rules, and adventure log link."
              width="1440"
              height="920"
              loading="lazy"
            />
            <figcaption className="px-6 py-4 text-sm text-muted">
              Between sessions, add house rules to the library, divide up group gear, and award
              points to the players who joined the adventure.
            </figcaption>
          </figure>
          <p className="text-center">
            <a
              className="link link-hover text-sm"
              href="https://github.com/capeterson/gurps-player-companion"
            >
              Explore the project on GitHub →
            </a>
          </p>
        </section>
      </main>
      <footer className="relative border-t border-base-300 px-5 py-6 text-center text-sm text-muted">
        Sunbolt · A GURPS 4th edition companion. An independent game aid; GURPS is a trademark of
        Steve Jackson Games.
      </footer>
    </div>
  );
}
