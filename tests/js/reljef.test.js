// Reljef (3D izgled): izbor izvornih pločica, šavovi između pločica, izohipse, sjenčenje, pločice AOI-ja
const assert = require('assert');
global.window = global;
const C = require('../../static/js/reljef-core.js');
const O = require('../../static/js/reljef-offline.js');
let pass = 0, fail = 0;
const t = (ime, fn) => { try { fn(); pass++; console.log('  ✔ ' + ime); } catch (e) { fail++; console.log('  ✘ ' + ime + '\n      ' + e.message); } };

// kontinuirano brdo + valovi u globalnim koordinatama piksela zoom-a zs
const polje = (zs) => (gx, gy) => { const k = Math.pow(2, 13 - zs); return 1200 * Math.exp(-(((gx * k - 1400) / 420) ** 2 + ((gy * k - 1100) / 420) ** 2)) + 70 * Math.sin(gx * k / 37) + 45 * Math.cos(gy * k / 51) + 500; };
function mreza(zs, tx, ty) { const f = polje(zs), g = new Float32Array(65536); for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) g[r * 256 + c] = f(tx * 256 + c, ty * 256 + r); return g; }
function sve(zs, x0, x1, y0, y1) { const g = {}; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) g[zs + '/' + x + '/' + y] = mreza(zs, x, y); return g; }

t('izvorne pločice: z ≤ 13 isti zoom, z > 13 se uvećava iz z13 (nikad se ne traži viši zoom)', () => {
  const p = C.plan(11, 5, 7); assert.strictEqual(p.zs, 11); assert.strictEqual(p.tiles.length, 9);
  const q = C.plan(17, 16 * 100 + 3, 16 * 80 + 9); assert.strictEqual(q.zs, 13); assert.ok(q.tiles.every(x => x.z === 13)); assert.ok(q.tiles.length <= 4);
  const r = C.plan(18, 32 * 100 + 31, 32 * 80); assert.ok(r.tiles.length >= 1 && r.tiles.every(x => x.z === 13));
  const w = C.plan(9, 0, 0); assert.ok(w.tiles.every(x => x.x >= 0 && x.y >= 0), 'rub svijeta: x se omotava, y se ne traži izvan');
});
t('bez ijedne izvorne pločice nema rezultata', () => { assert.strictEqual(C.renderiraj(12, 10, 10, {}, {}), null); });
t('šav: izohipse susjednih pločica se poklapaju na zajedničkoj ivici (z12)', () => {
  const g = sve(12, 3, 6, 3, 6), A = C.renderiraj(12, 4, 4, g, {}), B = C.renderiraj(12, 5, 4, g, {});
  // segment koji siječe x = 256 u A mora imati isti par u B pomaknut za −256
  const kraj = (arr, dx) => { const out = new Set(); for (let i = 0; i < arr.length; i += 4) { const a = [arr[i] - dx, arr[i + 1]], b = [arr[i + 2] - dx, arr[i + 3]]; out.add([a, b].map(p => p.map(v => v.toFixed(3)).join(',')).sort().join('|')); } return out; };
  const sa = [...kraj(A.tanke, 0), ...kraj(A.debele, 0)], sb = kraj(B.tanke, -256); const sbb = kraj(B.debele, -256);
  const preko = sa.filter(s => s.split('|').some(p => { const x = +p.split(',')[0]; return x > 256 && x < 258; }));
  assert.ok(preko.length > 3, 'ima izohipsi preko ivice: ' + preko.length);
  preko.forEach(s => assert.ok(sb.has(s) || sbb.has(s), 'nedostaje segment u susjednoj pločici: ' + s));
});
t('šav: sjenčenje je neprekidno preko ivice pločice (z12 i z15 uvećano)', () => {
  const lum = (r, i, j) => r.rgba[((j + C.OFF) * C.OUT + (i + C.OFF)) * 4];
  for (const [z, x, y, zs] of [[12, 4, 4, 12], [15, 17, 16, 13]]) {
    const g = sve(zs, 2, 8, 2, 8), A = C.renderiraj(z, x, y, g, { boja: false, izohipse: false }), B = C.renderiraj(z, x + 1, y, g, { boja: false, izohipse: false });
    let maxUnutra = 0, maxSav = 0;
    for (let j = 0; j < 256; j++) { for (let i = 1; i < 256; i++) maxUnutra = Math.max(maxUnutra, Math.abs(lum(A, i, j) - lum(A, i - 1, j))); maxSav = Math.max(maxSav, Math.abs(lum(B, 0, j) - lum(A, 255, j))); }
    for (let j = 0; j < 256; j += 7) { assert.strictEqual(lum(A, 256, j), lum(B, 0, j), 'isti globalni piksel u obje pločice'); assert.strictEqual(lum(A, 257, j), lum(B, 1, j)); }
    assert.ok(maxSav <= maxUnutra + 3, `z${z}: skok na šavu ${maxSav} > najveći unutar pločice ${maxUnutra}`);
  }
});
t('izohipse: interval po zoomu, debele svakih 5 intervala, natpisi samo od z12, ništa ispod z10', () => {
  assert.deepStrictEqual([8, 11, 12, 13, 16].map(C.intervalZa), [50, 50, 20, 10, 10]);
  const g12 = sve(12, 3, 6, 3, 6), r12 = C.renderiraj(12, 4, 4, g12, {});
  assert.ok(r12.debele.length > 0 && r12.tanke.length > 0 && r12.natpisi.length > 0);
  r12.natpisi.forEach(n => assert.strictEqual(+n.t % 100, 0, 'natpis je višekratnik 100 m (5 × 20 m)'));
  const g11 = sve(11, 1, 4, 1, 4), r11 = C.renderiraj(11, 2, 2, g11, {});
  assert.strictEqual(r11.natpisi.length, 0);
  const g9 = sve(9, 0, 2, 0, 2), r9 = C.renderiraj(9, 1, 1, g9, {}); assert.strictEqual(r9.tanke.length + r9.debele.length, 0);
  const bez = C.renderiraj(12, 4, 4, g12, { izohipse: false }); assert.strictEqual(bez.tanke.length + bez.debele.length, 0);
});
t('sjenčenje: ravan teren je jednako osvijetljen, strana prema suncu svjetlija od strane od sunca', () => {
  const ravan = {}; for (let ty = 2; ty <= 4; ty++) for (let tx = 2; tx <= 4; tx++) ravan['10/' + tx + '/' + ty] = new Float32Array(65536).fill(500);
  const r = C.renderiraj(10, 3, 3, ravan, { boja: false, izohipse: false }); const v = r.rgba[0]; for (let i = 0; i < 65536; i += 997) assert.strictEqual(r.rgba[i * 4], v);
  // padina koja raste prema istoku (okrenuta zapadu) vs prema zapadu; sunce NW (292°)
  const nagib = sm => { const g = {}; for (let ty = 2; ty <= 4; ty++) for (let tx = 2; tx <= 4; tx++) { const a = new Float32Array(65536); for (let r2 = 0; r2 < 256; r2++) for (let c = 0; c < 256; c++) a[r2 * 256 + c] = 500 + sm * ((tx * 256 + c) * 25); g['10/' + tx + '/' + ty] = a; } return g; };
  const lijevo = C.renderiraj(10, 3, 3, nagib(+0.5), { boja: false, izohipse: false }).rgba[((128 + C.OFF) * C.OUT + 128 + C.OFF) * 4];  // visoko na istoku → strana okrenuta zapadu (prema suncu)
  const desno = C.renderiraj(10, 3, 3, nagib(-0.5), { boja: false, izohipse: false }).rgba[((128 + C.OFF) * C.OUT + 128 + C.OFF) * 4]; // okrenuta istoku (u sjeni)
  assert.ok(lijevo > desno + 20, `zapadna strana ${lijevo} treba biti svjetlija od istočne ${desno}`);
});
t('boja visina i nagibi mijenjaju izlaz; pomak sunca i uveličanje mijenjaju sjenčenje', () => {
  const g = sve(12, 3, 6, 3, 6), a = C.renderiraj(12, 4, 4, g, { izohipse: false, boja: false }), b = C.renderiraj(12, 4, 4, g, { izohipse: false, boja: true });
  assert.notDeepStrictEqual(Array.from(a.rgba.slice(0, 400)), Array.from(b.rgba.slice(0, 400)));
  const n = C.renderiraj(12, 4, 4, g, { izohipse: false, nagibi: true }); assert.notDeepStrictEqual(Array.from(n.rgba.slice(0, 4000)), Array.from(b.rgba.slice(0, 4000)));
  const s = C.renderiraj(12, 4, 4, g, { izohipse: false, azimut: 120 }), e = C.renderiraj(12, 4, 4, g, { izohipse: false, egz: 3 });
  assert.notDeepStrictEqual(Array.from(s.rgba.slice(0, 4000)), Array.from(b.rgba.slice(0, 4000))); assert.notDeepStrictEqual(Array.from(e.rgba.slice(0, 4000)), Array.from(b.rgba.slice(0, 4000)));
});
t('nedostajuća susjedna pločica ne ruši crtanje (rub se popunjava), vrijednosti su konačne', () => {
  const g = sve(12, 4, 4, 4, 4), r = C.renderiraj(12, 4, 4, g, {}); assert.ok(r && r.rgba.every(v => v === v));
});
t('pločice AOI-ja: broj po zoomu, poligon izbacuje pločice izvan, procjena i granica', () => {
  const bb = [17.0, 44.3, 17.6, 44.9], sve13 = C.plociceAoi(bb, 13, 13, null), n = C.brojPlocica(bb, 8, 13, null);
  assert.ok(sve13.length > 100 && n > sve13.length);
  assert.ok(sve13.every(p => p[0] === 13));
  const trougao = [[44.3, 17.0], [44.9, 17.0], [44.3, 17.6]], tr = C.plociceAoi(bb, 13, 13, trougao);
  assert.ok(tr.length < sve13.length * 0.7 && tr.length > sve13.length * 0.3, 'oko pola: ' + tr.length + '/' + sve13.length);
  const p = O.procjena(bb, 8, 13, null); assert.strictEqual(p.n, n); assert.strictEqual(p.bajtova, n * O.PROSJEK_B); assert.strictEqual(p.preveliko, false);
  assert.strictEqual(O.procjena([10, 40, 20, 50], 8, 13, null).preveliko, true, 'veliko područje je preko granice');
});
console.log('\n' + pass + ' prošlo, ' + fail + ' palo — reljef'); process.exit(fail ? 1 : 0);
