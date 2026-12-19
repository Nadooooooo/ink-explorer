// Ink's palette as rendered: the official brand colours, neutral greys, the
// functional states and the documented /usage series. Shared by the style test
// and by the audit report, so both judge a colour the same way.
export const brand = ['#7132f5', '#9e70ff', '#f2ecff', '#000000', '#ffffff'];
export const functional = {
  light: ['#edf9f2', '#68d6ae', '#187358', '#b32849', '#087a56', '#b82d49', '#fff8f8', '#e0b4ba', '#fff9e9', '#ddc77e', '#725014', '#f47230', '#00b894', '#257de0'],
  dark: ['#68d6ae', '#ff8ba4', '#15382c', '#3c202b', '#382e19', '#f2cf80', '#7f693a', '#774052', '#e76624', '#00a888', '#338ced', '#241b33', '#211b2b'],
};
const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
export const neutral = hex => { const c = channels(hex); return Math.max(...c) - Math.min(...c) <= 6; };
export const inPalette = (hex, theme) => brand.includes(hex) || neutral(hex) || functional[theme].includes(hex);

// Runs inside the page: every painted text, surface, border, gradient stop and
// chart stroke, with one example each. Token logos and identicons are images.
export function collectColours() {
  const found = {};
  const hex = value => { const m = value?.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return a < .05 ? null : '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join(''); };
  const note = (value, role, e) => { const colour = hex(value); if (colour) found[`${colour} ${role}`] ??= `${e.tagName.toLowerCase()}.${typeof e.className === 'string' ? e.className : e.className?.baseVal || ''}`.slice(0, 90); };
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (r.width <= 1 || r.height <= 1 || s.visibility === 'hidden' || parseFloat(s.opacity) <= .05 || e.closest('.liquid-atmosphere,.sr-only,[hidden],.entity-mark')) continue;
    if (e instanceof SVGElement) {
      if (e.matches('path,line,polyline,rect,circle,polygon')) { if (s.stroke !== 'none') note(s.stroke, 'stroke', e); if (s.fill !== 'none') note(s.fill, 'fill', e); }
      continue;
    }
    if ([...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) note(s.color, 'text', e);
    note(s.backgroundColor, 'background', e);
    if (parseFloat(s.borderTopWidth) > 0) note(s.borderTopColor, 'border', e);
    if (s.backgroundImage.includes('gradient(')) for (const stop of s.backgroundImage.match(/rgba?\([^)]+\)/g) || []) note(stop, 'gradient', e);
  }
  return found;
}
