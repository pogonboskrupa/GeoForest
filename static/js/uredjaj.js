// Slabiji uređaj (≤ 4 jezgre ili ≤ 3 GB RAM-a, ili ručno usf_slab = '1'): manje posla po kadru i manje memorije.
// - KML canvas s manjim rubom (manje piksela za iscrtavanje i manje GPU memorije)
// - Reljef u 1× gustoći i s manjim kešom (reljef.js čita USFUredjaj.slab)
// - bez stalne pulsirajuće animacije oko dugmeta lokacije (html.gf-slab u geoforest.css)
(function (W) {
  'use strict';
  let rucno = null; try { rucno = localStorage.getItem('usf_slab'); } catch (e) {}
  const slab = rucno === '1' ? true : rucno === '0' ? false : ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 3);
  if (slab) {
    document.documentElement.classList.add('gf-slab');
    try { if (typeof _kmlRenderer !== 'undefined' && _kmlRenderer.options) _kmlRenderer.options.padding = 0.15; } catch (e) {}
  }
  W.USFUredjaj = { slab };
})(window);
