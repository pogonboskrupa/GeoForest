// Inventura — proračun plohe: koncentrični krugovi po prečniku, N/ha, G/ha, dg, zbir ploha, CSV
const assert = require('assert');
const R = require('../../static/js/inventura-racun.js');
let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; console.log('  ✔ ' + n); } catch (e) { fail++; console.log('  ✘ ' + n + '\n      ' + e.message); } };
const blizu = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, a + ' ≠ ' + b);

t('krugovi: uzlazno, zadani pragovi, pragovi ne smiju padati', () => {
  assert.deepStrictEqual(R.krugovi(25, [], null), [{ r: 25, prag: 5 }]);
  assert.deepStrictEqual(R.krugovi(25, [12.5, 7], null).map(k => [k.r, k.prag]), [[7, 0], [12.5, 5], [25, 10]]);
  assert.deepStrictEqual(R.krugovi(25, [7], [10, 5]).map(k => k.prag), [10, 10], 'prag manji od prethodnog se podiže');
});
t('stablo ide u najveći krug čiji je prag ≤ prečnik; ispod najmanjeg praga se ne broji', () => {
  const kr = R.krugovi(25, [7, 12.5], [5, 10, 30]);
  assert.strictEqual(R.krugZa(4, kr), null); assert.strictEqual(R.krugZa(5, kr).r, 7); assert.strictEqual(R.krugZa(9.9, kr).r, 7);
  assert.strictEqual(R.krugZa(10, kr).r, 12.5); assert.strictEqual(R.krugZa(45, kr).r, 25);
});
t('taksaciona tabela: 0–4,9 → 1,5 m; 5–9,9 → 2,5; 10–19,9 → 4,5; 20–29,9 → 5,5; 30–49,9 → 9; 50–79,9 → 15; ≥ 80 → 25 m', () => {
  const kr = R.krugovi(25, [1.5, 2.5, 4.5, 5.5, 9, 15], null);
  assert.deepStrictEqual(kr.map(k => [k.r, k.prag]), [[1.5, 0], [2.5, 5], [4.5, 10], [5.5, 20], [9, 30], [15, 50], [25, 80]]);
  [[1, 1.5], [4.9, 1.5], [5, 2.5], [9.9, 2.5], [10, 4.5], [19.9, 4.5], [20, 5.5], [29.9, 5.5], [30, 9], [49.9, 9], [50, 15], [79.9, 15], [80, 25], [120, 25]].forEach(([d, r]) => assert.strictEqual(R.krugZa(d, kr).r, r, 'd=' + d));
  const f = x => 10000 / (Math.PI * x * x);
  const p = R.ploha([{ v: 'bu', d: 3 }, { v: 'bu', d: 15 }, { v: 'bu', d: 85 }], kr);
  assert.strictEqual(p.uzeto, 3); blizu(p.nha, f(1.5) + f(4.5) + f(25));
});
t('jedan krug 25 m: N/ha i G/ha', () => {
  const kr = R.krugovi(25, [], [5]), f = 10000 / (Math.PI * 625);
  const r = R.ploha([{ v: 'bu', d: 40 }, { v: 'bu', d: 20 }, { v: 'je', d: 3 }], kr);
  assert.strictEqual(r.n, 3); assert.strictEqual(r.uzeto, 2); assert.strictEqual(r.ispod, 1);
  blizu(r.nha, 2 * f); blizu(r.gha, f * Math.PI * (0.2 ** 2 + 0.1 ** 2));
  blizu(r.dg, Math.sqrt((0.2 ** 2 + 0.1 ** 2) / 2) * 200, 1e-9);
  assert.deepStrictEqual(Object.keys(r.poVrsti), ['bu']);
});
t('koncentrični: tanko stablo u malom krugu ima veći faktor', () => {
  const kr = R.krugovi(25, [7], [5, 20]), r = R.ploha([{ v: 'gr', d: 10 }, { v: 'bu', d: 50 }], kr);
  blizu(r.poVrsti.gr.nha, 10000 / (Math.PI * 49)); blizu(r.poVrsti.bu.nha, 10000 / (Math.PI * 625));
});
t('zbir ploha je prosjek po plohi; prazna ploha se računa kao 0', () => {
  const kr = R.krugovi(25, [], [5]), a = R.ploha([{ v: 'bu', d: 30 }, { v: 'bu', d: 30 }], kr), b = R.ploha([], kr), z = R.zbir([a, b]);
  assert.strictEqual(z.ploha, 2); blizu(z.nha, a.nha / 2); blizu(z.gha, a.gha / 2); assert.strictEqual(z.stabala, 2);
});
t('CSV: zaglavlje, decimalni zarez, navodnici oko ; i oznaka ispod praga', () => {
  const kr = R.krugovi(25, [], [10]), red = [{ skup: 'Skup; A', odjel: 'O1', t: { n: 'P1', br: '3', la: 44.5, lo: 16.3, st: 'snimljeno', nap: 'x', stabla: [{ v: 'bu', d: 32.5, h: 24 }, { v: 'je', d: 6 }] } }];
  const s = R.csvStabla(red, kr).split('\r\n');
  assert.ok(s[0].startsWith('﻿Skup;Ploha')); assert.strictEqual(s.length, 3);
  assert.ok(s[1].startsWith('"Skup; A";P1;3;O1;44,5000000;16,3000000;Bukva;32,5;24,0;25,00;'));
  assert.ok(s[2].includes('ispod praga'));
  const p = R.csvPlohe(red, kr).split('\r\n'); assert.ok(p[1].includes(';snimljeno;1;'));
});
console.log('\n' + pass + ' prošlo, ' + fail + ' palo — inventura-racun'); process.exit(fail ? 1 : 0);
