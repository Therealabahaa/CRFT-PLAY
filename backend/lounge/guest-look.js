'use strict';

/* The look of every page a customer opens on their phone (menu, order tracking, booking): a dark game screen, the four pad shapes, one colour per section. */
const COLORS = { tri: '#3be0ae', cir: '#ff7088', cro: '#74b0ff', squ: '#ff8fdc' };
const SHAPES = { tri: '<path d="M12 4.5 20.5 19h-17z"/>', cir: '<circle cx="12" cy="12" r="8"/>', cro: '<path d="M5 5l14 14M19 5 5 19"/>', squ: '<rect x="4.5" y="4.5" width="15" height="15" rx="1.5"/>' };
const url = svg => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
const shape = k => url(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${COLORS[k]}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${SHAPES[k]}</svg>`);
const wall = url(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" fill="none" stroke="#8fb4ff" stroke-opacity=".085" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">${
  [['tri', 18, 22, -12], ['cir', 146, 8, 0], ['cro', 82, 98, 14], ['squ', 186, 132, 18], ['cir', 14, 172, 0], ['tri', 126, 190, 24]]
    .map(([k, x, y, turn]) => `<g transform="translate(${x} ${y}) rotate(${turn} 18 18) scale(1.5)">${SHAPES[k]}</g>`).join('')}</svg>`);
const nth = (sel, n, k) => `${sel}:nth-of-type(4n+${n}){--c:${COLORS[k]};--sh:${shape(k)}}`;

const LOOK = `:root{color-scheme:dark;--bg:#070b1a;--card:#111831;--ink:#f3f6ff;--mute:#a3afd4;--line:#26305a;--soft:#1b2447;--brand:#74b0ff;--on:#fff;--fill:#1f5eff;
--ok:#3be0ae;--okbg:#0b2b2a;--okline:#1d6b5b;--bad:#ff8d9d;--badbg:#38142a;--shadow:0 10px 26px rgba(0,0,0,.32);--glow:0 0 22px rgba(31,94,255,.5);--c:#74b0ff}
body{background:radial-gradient(120% 420px at 50% -60px,rgba(31,94,255,.42),transparent 72%) no-repeat,${wall},var(--bg)}
${['section', '.cats a'].map(s => nth(s, 1, 'tri') + nth(s, 2, 'cir') + nth(s, 3, 'cro') + nth(s, 4, 'squ')).join('\n')}
.pad{display:flex;direction:ltr;justify-content:center;gap:12px}.pad i{width:16px;height:16px;background:center/contain no-repeat}
.pad i:nth-child(1){background-image:${shape('tri')}}.pad i:nth-child(2){background-image:${shape('cir')}}.pad i:nth-child(3){background-image:${shape('cro')}}.pad i:nth-child(4){background-image:${shape('squ')}}
section h2:before{content:"";display:inline-block;width:.85em;height:.85em;margin-inline-end:.5em;vertical-align:-.06em;background:var(--sh,none) center/contain no-repeat}
@media print{:root{color-scheme:light;--bg:#fff;--card:#fff;--ink:#000;--mute:#444;--line:#bbb;--soft:#fff;--brand:#000;--glow:none}body{background:#fff}.pad{display:none}}`;

module.exports = { LOOK, PAD: '<div class="pad" aria-hidden="true"><i></i><i></i><i></i><i></i></div>', THEME: '#070b1a' };
