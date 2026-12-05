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

One family, two widths, plus a code face:

- **Archivo** (variable, Google Fonts) for all UI text at normal width (`wdth 100`), 13px body, 11–12px labels, sentence case.
- **Archivo Expanded** (`font-display`, `wdth 125`) for the COSMONOVA wordmark and display headings. The wide letterforms match the logo's lettering.
- Numbers use Archivo's tabular figures (`font-mono` is mapped to Archivo with `tnum`), so KPIs and slider values don't shift while dragging.
- **IBM Plex Mono** (`font-code`, `<code>`) only for literal field values and IDs such as `requires_review` or `EPSG:32642`.

No all-caps labels except the COSMONOVA wordmark itself.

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
