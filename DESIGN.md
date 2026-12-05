# Design system: COSMONOVA construction change review

The interface belongs to team COSMONOVA. Its look comes from the team logo: a silver ringed globe and a wide wordmark on pure black. The satellite map is the main surface. Everything around it is quiet, monochrome chrome, so the only colour on screen is data.

Tokens live in `frontend/src/index.css` (`@theme` block, used as Tailwind classes such as `bg-panel`, `text-ink-3`, `border-line`). Leaflet and inline SVG cannot read CSS variables, so the same values are mirrored in `frontend/src/brand.ts`. Change both together.

## Colour

Chrome (monochrome, from the logo):

| Token | Hex | Use |
|---|---|---|
| `void` | `#000000` | Page, top bar, footer. Same black as the logo, so the mark sits on it without a box |
| `panel` | `#0c0f13` | Floating panels and the right drawer |
| `raised` / `raised-2` | `#12161b` / `#181d23` | Cards, inputs, selected rows |
| `line` / `line-strong` | `#222830` / `#323a45` | 1px borders and dividers |
| `ink` | `#eceef1` | Primary text |
| `ink-2` | `#b9c0c9` | Secondary text, labels |
| `ink-3` | `#838d99` | Metadata, hints |
| `ink-4` | `#5b6571` | Disabled, axis ticks |

Accent: `glint` `#9cc3ff` (hover `glint-strong` `#c7ddff`), the cool highlight on the logo's ring. Used only for focus rings, the threshold marker and active states. Never as a large fill.

Primary action: `.cn-chrome`, a brushed-silver button with dark text, echoing the logo's chrome ring. Use it for at most one action per view (currently the top-20 CSV export).

Data colours (unchanged meaning from earlier versions, so screenshots in the README stay valid):

| Token | Hex | Meaning |
|---|---|---|
| `review` | `#e5a00d` | `requires_review` sites, tier B |
| `tier-a` | `#3fb96b` | Tier A, supported detections |
| `danger` | `#e5484d` | False positives |
| `info` | `#38bdf8` | Correctly unchanged |
| `uncertain` | `#a78bfa` | Uncertain cases |
| `cadastre` | `#4ea7fc` | Cadastre context badges |

## Type

One family plus a code face (swap them in `index.css` `@theme` and the Google Fonts link in `index.html`):

- **Plus Jakarta Sans** for all UI text and headline numbers: 14px body, 13px labels, nothing below 12px, sentence case. `font-mono` maps to it with tabular figures (`tnum`), so KPIs and slider values don't shift while dragging.
- **IBM Plex Mono** (`font-code`, `<code>`) only for literal field values and IDs such as `requires_review` or `EPSG:32642`.
- The header uses the logo's own wordmark image, not typed text.

No all-caps labels.

## Controls

- Checkboxes are two circles: an outer ring, and an inner dot that grows in when checked (`.cn-check`).
- Segmented controls (view switch, tabs, Split/Before/After) have a sliding indicator (`.cn-tab-indicator`).
- The change threshold is set on the score-distribution chart: drag, arrow keys (Shift for 0.05 steps), or type a value.
- Scale bar: a thin ruler with end ticks and the label above, no box.
- Dropdowns are `SelectMenu` (`components/ModelPicker.tsx`), not native `<select>`: an animated popover with the same two-circle mark, keyboard support, and it opens upward when there is no room below.
- Review tier is a solid keycap (`TierKey`: green A, amber B, outlined C). Cadastre context is a plain phrase in the card's meta line ("Earthworks, no cadastre parcel"), with the full note in the tooltip. No pill badges.
- Triage is a segmented control with a sliding, tinted indicator.

## Motion

- One easing curve everywhere: `--ease` = `cubic-bezier(0.45, 0, 0.55, 1)` (ease-in-out).
- Both panels float over the map and slide in and out as one piece (520 ms) with a handle tab on their outer edge, so the button travels with its panel. The map never resizes; the bottom bar, the AOI badge and Leaflet's controls shift to stay clear of the panels.
- Before / Split / After: the layer clip and opacity glide over 760 ms; the arrow buttons glide the divider the same way. Dragging stays instant.
- Right-drawer tabs: a morph built on the View Transitions API (620 ms; the old list drifts out and blurs while the new one drifts in from the side of the chosen tab). Browsers without it get a plain fade.

## Dashboard

`components/Dashboard.tsx`, opened from the Map / Dashboard switch in the header. It follows the current settings. Chart colours are in `brand.ts` (`VIZ`) and were checked with the dataviz palette validator on the dark panel surface: tiers A/B pass all-pairs, tier C is a deliberate gray and always labelled; the five 26-point categories pass the adjacent check in the order used. Single-series charts are neutral silver with the glint colour on hover. Every chart has hover tooltips and most have a data table.

## Brand assets

`frontend/public/brand/`: `cosmonova-logo.png` (original), `cosmonova-logo-alpha.png` (transparent), `cosmonova-mark.png` (globe and ring only, transparent), `cosmonova-wordmark.png`, `favicon-64.png`, `apple-touch-icon.png`.

## Interaction and accessibility

- Keyboard: `↑` / `↓` move through sites, `←` / `→` move the before/after swipe.
- Visible 2px `glint` focus ring on every interactive element.
- Body text and controls at 12–13px with at least 4.5:1 contrast (`ink` and `ink-2` on `panel`).
- Motion honours `prefers-reduced-motion`.
- Icons from `lucide-react`; decorative icons have `aria-hidden`, icon-only buttons have `aria-label`.

## Product language

- Every flagged site keeps `status = requires_review`. The UI describes physical surface change only, never a permit or legal finding, and never names owners.
- Esri Wayback imagery shows its real capture date and resolution. The 2.5 m layer is labelled AI-enhanced.
