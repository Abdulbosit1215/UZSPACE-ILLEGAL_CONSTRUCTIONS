// Literal colour values for places that cannot read CSS variables
// (Leaflet path styles, inline popup HTML, SVG attributes).
// Keep in step with the @theme block in index.css.
export const C = {
  void: '#000000',
  panel: '#0c0f13',
  line: '#222830',
  lineStrong: '#323a45',
  ink: '#eceef1',
  ink2: '#b9c0c9',
  ink3: '#838d99',
  glint: '#9cc3ff',
  glintStrong: '#c7ddff',
  tierA: '#3fb96b',
  review: '#e5a00d',
  reviewDeep: '#b97d06',
  danger: '#e5484d',
  info: '#38bdf8',
  uncertain: '#a78bfa',
} as const;

// Dashboard chart colours, checked with the dataviz validator on the dark panel surface.
// Tiers: A and B pass all-pairs (CVD dE 8.0, normal 18.9); C is a deliberate gray ("review last")
// and always carries its tier letter. 26-point categories pass the adjacent check in this order.
export const VIZ = {
  series: '#a9b3bf', // single-series marks: neutral silver, glint on hover
  seriesHover: '#c7ddff',
  grid: '#1c2229',
  axis: '#323a45',
  tier: { A: '#3fb96b', B: '#d28e05', C: '#5b6571' },
  diag: {
    'Supported detections': '#3fb96b',
    'Correctly unchanged': '#27a8e0',
    'Missed changes': '#d28e05',
    'Uncertain cases': '#9887ef',
    'False positives': '#eb6263',
  },
  triage: { physical_change_confirmed: '#3fb96b', not_construction: '#eb6263', pending: '#323a45' },
} as const;

export const FONT_CODE = "'IBM Plex Mono', ui-monospace, monospace";
