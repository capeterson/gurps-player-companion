import { createHash } from 'node:crypto';
import { inventoryScript } from './publicCharacterInventoryScript.ts';

/**
 * Section navigation for browsers that support custom-element states. The
 * custom element state is live only, so a saved copy of the page (which no
 * longer runs the script) always shows every section.
 */
const navigationScript = `
(() => {
  if (!globalThis.ElementInternals || !('states' in ElementInternals.prototype)) return;
  const nav = document.getElementById('sheet-navigation');
  const sections = document.querySelector('share-sections');
  const links = nav.querySelectorAll('a[href^="#"]');
  const panels = Array.from(sections.children);
  function select(moveFocus) {
    const target = document.getElementById(location.hash.slice(1));
    const panel = panels.find(section => section.contains(target)) || panels[0];
    for (const section of panels) section.toggleAttribute('data-current', section === panel);
    for (const link of links) {
      if (link.hash === '#' + panel.id) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    if (moveFocus) {
      const destination = panel.contains(target) ? target : panel;
      const heading = destination.matches('h2') ? destination : destination.querySelector('h2');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
      nav.scrollIntoView({ block: 'start' });
    }
  }
  customElements.define('share-sections', class extends HTMLElement {
    constructor() {
      super();
      this.attachInternals().states.add('navigating');
    }
  });
  select(location.hash !== '');
  addEventListener('hashchange', () => select(true));
})();
`;

export const pageScript = navigationScript + inventoryScript;

const scriptHash = createHash('sha256').update(pageScript).digest('base64');

/** The page's only script is authorized by its hash; it has no network access. */
export const publicShareCsp = `default-src 'none'; script-src 'sha256-${scriptHash}'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

/**
 * One reference document, not a read-only app: flat sections, ruled tables and
 * aligned numerals. Below 36rem each table drops its secondary columns and
 * repeats those values on a line under the name, so tables never scroll sideways.
 * Print uses the full columns.
 */
export const styles = `
:root {
  color-scheme: light dark;
  --paper: #f7f5ef; --ink: #20242c; --muted: #4f5563; --rule: #d6d2c8; --rule-strong: #8d8a80;
  --accent: #1d4e78; --code: #ebe7dc; --band: #ebe6d7; --rail: #9c9789;
  font: .9375rem/1.4 system-ui, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #15181e; --ink: #f1eee6; --muted: #bcc1cc; --rule: #3d4452; --rule-strong: #7b8394;
    --accent: #a7d4fd; --code: #232834; --band: #222836; --rail: #6b7385;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); overflow-wrap: anywhere; }
main { max-inline-size: 74rem; margin-inline: auto; padding: clamp(.625rem, 2.5vw, 1.75rem); }
h1, h2, h3, p, dl, ul { margin: 0; }
a { color: var(--accent); text-underline-offset: .18em; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.sr { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.top { display: flex; align-items: center; gap: .9rem; }
.top > div { min-inline-size: 0; }
.portrait { inline-size: 4.5rem; block-size: 4.5rem; flex: none; object-fit: cover; border-radius: .4rem; }
h1 { font-size: clamp(1.5rem, 4.5vw, 2rem); line-height: 1.15; font-weight: 700; }
.kicker, .muted { color: var(--muted); font-size: .8125rem; }
.idfacts { display: flex; flex-wrap: wrap; gap: .1rem .9rem; margin-block-start: .3rem; }
.idfacts div { display: flex; gap: .3rem; }
.idfacts dt { color: var(--muted); }
.idfacts dd { margin: 0; font-weight: 600; }

nav { display: flex; flex-wrap: wrap; gap: 0 .15rem; margin-block: .9rem 0; border-block-end: 1px solid var(--rule-strong); }
nav a { padding: .55rem .6rem; }
nav a[aria-current] { font-weight: 700; text-decoration-thickness: .18em; }

share-sections { display: block; }
section { min-inline-size: 0; margin-block: 1.4rem; }
.sec-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 1rem;
  margin-block-end: .6rem; border-block-end: 1px solid var(--rule-strong); padding-block-end: .2rem; }
h2 { font-size: 1.125rem; font-weight: 650; }
h3 { font-size: .9375rem; font-weight: 650; margin-block-end: .35rem; }
.intro { margin-block-end: .5rem; }

.ov { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr)); gap: 1.1rem 2.25rem; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(5.5rem, 1fr)); gap: .5rem .8rem; }
.stats div { min-inline-size: 0; }
.stats dt { color: var(--muted); font-size: .8125rem; }
.stats dd { margin: 0; font-size: 1.2rem; font-weight: 650; font-variant-numeric: tabular-nums; line-height: 1.25; }
.stats.small dd { font-size: .9375rem; font-weight: 600; }
.stats div:has(.alt) { grid-column: span 2; }
.stats dd .alt { display: block; font-size: .8125rem; font-weight: 500; color: var(--muted); }
.strip { margin-block-start: 1rem; padding-block-start: .65rem; border-block-start: 1px solid var(--rule); }
.strip .stats { margin-block-start: .35rem; }
.status { margin-block-start: .5rem; }

.sheet { inline-size: 100%; border-collapse: collapse; font-size: .875rem; line-height: 1.35; }
.sheet caption { text-align: start; font-weight: 650; padding: .3rem .5rem; }
.sheet th, .sheet td { padding: .3125rem .5rem; text-align: start; vertical-align: top; overflow-wrap: anywhere; }
.sheet thead th { font-size: .8125rem; font-weight: 600; color: var(--muted); border-block-end: 1px solid var(--rule-strong); }
.sheet tbody + tbody { border-block-start: 1px solid var(--rule); }
.sheet tbody th[scope="row"] { font-weight: 650; }
.sheet .num { text-align: end; font-variant-numeric: tabular-nums; min-inline-size: 3.25rem; }
.sheet thead .num { text-align: end; }
.sheet .level { font-weight: 650; }
.meta { display: block; font-weight: 400; color: var(--muted); font-size: .8125rem; }
.compact { display: none; }
.detail > td, .detail > th { padding: .0625rem .5rem .5rem 1.25rem; font-size: .8125rem; }
.detail .prose { font-size: .875rem; }
.runs > span + span::before { content: " · "; color: var(--muted); }
.runs .k { color: var(--muted); }
.line { margin-block: .1rem; }
.mod + .mod { margin-block-start: .25rem; }

.inv { table-layout: fixed; }
.inv thead th.num { inline-size: 4.75rem; }
.inv thead th.num:last-child { inline-size: 6.25rem; }
.inv thead { display: table-header-group; }
.inv + .inv { margin-block-start: 1.1rem; }
.inv caption { border-block-end: 1px solid var(--rule-strong); }
.inv .root-start, .inv .type-head { border-block-start: 1px solid var(--rule-strong); }
.inv .type-head th { font-weight: 650; background: var(--code); print-color-adjust: exact; }
.inv .container { background: var(--band); print-color-adjust: exact; }
.inv tbody:target { outline: 3px solid var(--accent); outline-offset: -3px; }

/* One continuous guide per enclosing container, drawn from the row's depth. */
.inv { --step: 20px; --cap: 6; overflow-anchor: none; }
.inv tbody th[scope="row"], .inv .detail > td {
  --levels: min(var(--depth, 0), var(--cap));
  background-image: repeating-linear-gradient(90deg, var(--rail) 0 2px, transparent 2px var(--step));
  background-repeat: no-repeat;
  background-position: 1.3rem 0;
  /* Stops short of the next stripe, so rounding never draws one container too many. */
  background-size: max(0px, var(--levels) * var(--step) - 4px) 100%;
  print-color-adjust: exact;
}
.inv tbody th[scope="row"] { padding-inline-start: calc(.85rem + var(--levels) * var(--step)); }
.inv .detail > td { padding-inline-start: calc(2.45rem + var(--levels) * var(--step)); }
.inv .flat th[scope="row"], .inv .flat .detail > td { --levels: 0; }
.item-line { display: flex; flex-wrap: wrap; align-items: center; gap: .1rem .45rem; }
.item-name { min-inline-size: 0; }
.inv th > .meta { padding-inline-start: 1.6rem; }
.slot { display: inline-flex; align-items: center; justify-content: center; flex: none; inline-size: 1.15rem; block-size: 1.15rem; }
.slot svg { inline-size: 1.05rem; block-size: 1.05rem; fill: none; stroke: currentColor; stroke-width: 1.3; stroke-linejoin: round; }
.count { font-size: .75rem; font-weight: 600; border: 1px solid var(--rail); border-radius: 1rem; padding: 0 .45rem; white-space: nowrap; }
.pill { font-size: .75rem; font-weight: 700; margin-inline-start: auto; padding: 0 .4rem; white-space: nowrap;
  color: var(--paper); background: var(--accent); border: 1.5px solid var(--accent); border-radius: .25rem; print-color-adjust: exact; }
.pill.blocked { color: var(--ink); background: transparent; border: 1.5px dashed var(--ink); }
/* Read by screen readers; shown where indentation alone no longer says which container. */
.inside { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.inv .flat .inside, .inv .deep .inside { position: static; inline-size: auto; block-size: auto; clip-path: none; white-space: normal;
  font-weight: 400; color: var(--muted); font-size: .8125rem; }

.eq-index { margin-block: .6rem .8rem; }
.eq-index h3 { margin-block-end: .1rem; }
.eq-index ul { display: flex; flex-wrap: wrap; gap: .15rem 1.1rem; padding: 0; list-style: none; }

/* Controls work only with the script, so they read as plain text or stay away without it. */
.inv button, .inv-tools button, .inv-tools input, .inv-tools select { font: inherit; color: inherit; }
.inv button { background: none; border: 0; padding: 0; font-weight: inherit; text-align: inherit; }
.inv button:enabled, .inv-tools button { cursor: pointer; }
.inv .fold { position: relative; }
.inv .fold:enabled::after { content: ""; position: absolute; inset: -.5rem -.25rem -.5rem -.75rem; }
.chevron { display: none; inline-size: .4rem; block-size: .4rem; flex: none;
  border-inline-end: 2px solid currentColor; border-block-end: 2px solid currentColor; }
.fold .chevron { position: absolute; inset-inline-start: -.6rem; inset-block-start: .3rem; }
button:enabled > .chevron { display: inline-block; transform: rotate(45deg); }
button:enabled[aria-expanded="false"] > .chevron { transform: rotate(-45deg); }
.fold-group, .fold-type { display: inline-flex; align-items: center; gap: .5rem; }
[aria-sort="ascending"] > button:enabled::after { content: " \\2191"; }
[aria-sort="descending"] > button:enabled::after { content: " \\2193"; }
.inv-none { display: none; }
.inv-tools { display: none; flex-wrap: wrap; align-items: center; gap: .5rem .9rem; margin-block: .6rem; }
.inv-tools input[type="search"] { flex: 1 1 12rem; max-inline-size: 20rem; }
.inv-tools input[type="search"], .inv-tools select, .inv-tools button {
  min-block-size: 2.25rem; padding: .25rem .6rem; background: var(--paper); border: 1px solid var(--rule-strong); border-radius: .35rem; }
.inv-tools label { display: inline-flex; align-items: center; gap: .35rem; min-block-size: 2.25rem; }
.inv-tools button:disabled { cursor: default; opacity: .55; }
.inv-tools input[type="checkbox"] { inline-size: 1.05rem; block-size: 1.05rem; margin: 0; }

.prose { max-inline-size: 80ch; min-inline-size: 0; line-height: 1.45; overflow-wrap: anywhere; }
.prose > * { margin-block: .35em; }
.prose > :first-child { margin-block-start: 0; }
.prose > :last-child { margin-block-end: 0; }
.prose :is(h1, h2, h3, h4, h5, h6) { font-size: 1em; font-weight: 650; }
.prose :is(ul, ol) { padding-inline-start: 1.4em; }
.prose pre { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--code); padding: .4rem .6rem; border-radius: .3rem; }
.prose code { font-size: .95em; background: var(--code); padding: 0 .2em; border-radius: .2rem; }
.prose pre code { background: none; padding: 0; }
.prose blockquote { margin-inline: 0; padding-inline-start: .8rem; border-inline-start: 3px solid var(--rule-strong); color: var(--muted); }
.prose-table { max-inline-size: 100%; overflow-x: auto; }
.prose table { border-collapse: collapse; font-size: .8125rem; }
.prose th, .prose td { border: 1px solid var(--rule); padding: .2rem .45rem; }
.prose hr { border: 0; border-block-start: 1px solid var(--rule); }

@media screen {
  share-sections:state(navigating) > :not([data-current]) { display: none; }
  share-sections:state(navigating) .inv-tools { display: flex; }
  /* The Equipped only filter does this here; print and the plain view list them. */
  share-sections:state(navigating) .eq-index { display: none; }
  /* Screen only and only while the script runs: paper and saved copies get every item. */
  share-sections:state(navigating) .inv[data-hidden],
  share-sections:state(navigating) .inv [data-hidden] { display: none; }
  share-sections:state(navigating) .inv-none[data-shown] { display: block; }
}
@media screen and (max-width: 35.99rem) {
  .portrait { inline-size: 3.5rem; block-size: 3.5rem; }
  .wide { display: none; }
  .compact { display: block; }
  /* Fixed columns would keep the hidden numbers' width through the spanning detail cells. */
  .inv { table-layout: auto; --cap: 4; --step: 13px; }
  .inv .deep-narrow .inside { position: static; inline-size: auto; block-size: auto; clip-path: none; white-space: normal;
    font-weight: 400; color: var(--muted); font-size: .8125rem; }
  share-sections:state(navigating) .inv thead tr { display: flex; justify-content: space-between;
    border-block-end: 1px solid var(--rule-strong); }
  share-sections:state(navigating) .inv thead th { border: 0; }
  share-sections:state(navigating) .inv thead th.wide { display: block; inline-size: auto; }
  .inv thead button { min-block-size: 2rem; }
  .sheet th, .sheet td { padding-inline: .35rem; }
}
@page { margin: 12mm; }
@media print {
  :root { color-scheme: light; --paper: #fff; --ink: #000; --muted: #000; --rule: #aaa; --rule-strong: #666;
    --accent: #000; --code: #eee; --band: #eee; --rail: #777; font-size: 10pt; }
  main { max-inline-size: none; padding: 0; }
  nav { display: none; }
  section { margin-block: .9rem; }
  thead { display: table-header-group; }
  h1, h2, h3, caption, .has-detail { break-after: avoid; }
  .sheet tbody { break-inside: auto; }
  .inv-tools, .chevron, .inv button::after { display: none !important; }
  .pill, .pill.blocked { color: #000; background: transparent; border-color: #000; }
  .sheet tr.entry { break-inside: avoid; }
  .prose-table { overflow: visible; }
  .prose table { table-layout: fixed; }
  p, li { orphans: 2; widows: 2; }
}
`;
