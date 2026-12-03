#!/usr/bin/env node
// Checks every text/surface colour pair in public/assets/css/app.css against
// WCAG 2.2 AA (4.5:1 for text, 3:1 for controls and chart marks), in both the
// light and the dark theme. Run after changing any colour token:
//
//   npm run check:contrast

import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/assets/css/app.css', import.meta.url), 'utf8');

function tokens(selectorPattern) {
  const m = selectorPattern.exec(css);
  if (!m) throw new Error(`Token block not found: ${selectorPattern}`);
  const out = {};
  for (const [, name, value] of m[1].matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[name] = value;
  return out;
}

const themes = {
  light: tokens(/:root\s*\{([^}]+)\}/),
  dark: tokens(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/),
};
const mediaDark = tokens(/:root:not\(\[data-theme="light"\]\)\s*\{([^}]+)\}/);

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [foreground, background, minimum ratio, what it is]
const PAIRS = [
  ['ink', 'bg', 4.5, 'body text on the page'],
  ['ink', 'surface', 4.5, 'body text on panels'],
  ['ink', 'surface-2', 4.5, 'text on table headers and hovered rows'],
  ['ink-2', 'bg', 4.5, 'secondary text on the page'],
  ['ink-2', 'surface', 4.5, 'secondary text on panels'],
  ['ink-2', 'surface-2', 4.5, 'table header labels'],
  ['ink-2', 'neutral-soft', 4.5, 'neutral tags and badges'],
  ['ink-3', 'bg', 4.5, 'tertiary text on the page'],
  ['ink-3', 'surface', 4.5, 'tertiary text on panels'],
  ['ink-3', 'surface-2', 4.5, 'tertiary text on table headers'],
  ['accent', 'bg', 4.5, 'links on the page'],
  ['accent', 'surface', 4.5, 'links on panels'],
  ['accent', 'surface-2', 4.5, 'links in hovered rows'],
  ['accent', 'accent-soft', 4.5, 'current navigation item'],
  ['on-accent', 'accent', 4.5, 'selected filter button'],
  ['pos', 'surface', 4.5, 'green figures on panels'],
  ['pos', 'surface-2', 4.5, 'green figures in hovered rows'],
  ['pos', 'pos-soft', 4.5, '"Added" and "Buy" badges'],
  ['neg', 'surface', 4.5, 'red figures on panels'],
  ['neg', 'surface-2', 4.5, 'red figures in hovered rows'],
  ['neg', 'neg-soft', 4.5, '"Reduced" and "Sell" badges'],
  ['on-fill', 'pos-fill', 4.5, '"New" badge'],
  ['on-fill', 'neg-fill', 4.5, '"Sold out" badge'],
  ['warn-ink', 'warn-soft', 4.5, 'sample-data banner and warnings'],
  ['bg', 'ink', 4.5, 'tooltip text'],
  ['rule-strong', 'surface', 3, 'input and button borders'],
  ['rule-strong', 'bg', 3, 'input borders on the page'],
  ['accent', 'surface', 3, 'focus ring on panels'],
  ['accent', 'bg', 3, 'focus ring on the page'],
  ['series-1', 'surface', 3, 'price line and weight bars'],
  ['age-lag', 'surface', 3, 'data-age bar: reporting lag'],
  ['age-since', 'surface', 3, 'data-age bar: time since disclosure'],
  ['warn-rule', 'warn-soft', 1.3, 'banner outline (decorative)'],
];

let failures = 0;
for (const [name, t] of Object.entries(themes)) {
  console.log(`\n${name} theme`);
  for (const [fg, bg, min, what] of PAIRS) {
    if (!t[fg] || !t[bg]) { console.log(`  MISSING token ${fg} or ${bg}`); failures += 1; continue; }
    const ratio = contrast(t[fg], t[bg]);
    const ok = ratio >= min;
    if (!ok) failures += 1;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${ratio.toFixed(2).padStart(5)}:1  (needs ${min})  ${what}  [${fg} ${t[fg]} on ${bg} ${t[bg]}]`);
  }
}

// The dark values appear twice in the stylesheet (system setting and manual toggle); they must match.
const drift = Object.keys(themes.dark).filter((k) => themes.dark[k] !== mediaDark[k]);
if (drift.length) { console.log(`\nFAIL: dark tokens differ between the two dark blocks: ${drift.join(', ')}`); failures += 1; }

console.log(failures ? `\n${failures} problem(s).` : '\nAll colour pairs pass.');
process.exitCode = failures ? 1 : 0;
