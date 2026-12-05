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

export const FONT_CODE = "'IBM Plex Mono', ui-monospace, monospace";
