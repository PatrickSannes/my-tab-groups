import { TALEN, kiesTaal } from './talen.js';
import { nieuweKleur } from './vakken.js';

const app = document.getElementById('app');
let T = TALEN[kiesTaal()]; // teksten in de gekozen taal
let staat = null, scherm = 'vakken', bezig = false, fout = '';
const uitgeklapt = new Set(), recentOpen = new Set();
let ingeklapt = new Set(); // open groepen waarvan de paginalijst dicht is; blijft bewaard

async function vraag(type, m = {}) {
  const a = await chrome.runtime.sendMessage({ type, ...m });
  if (!a?.ok) throw new Error(a?.fout || T.geenAntwoord);
  return a.r;
}
async function doe(type, m) {
  if (bezig) return;
  bezig = true; fout = '';
  try { return await vraag(type, m); }
  catch (e) { fout = T.mislukt + e.message; }
  finally { bezig = false; await laad(); }
}
async function laad() {
  try { staat = await vraag('toestand'); T = TALEN[staat.taal]; document.documentElement.lang = staat.taal; document.title = T.app; } catch (e) { fout = T.mislukt + e.message; }
  teken();
}

// Zijbalk vanzelf dicht na een tijdje niets doen. Bij de instellingen niet: daar kan een kleurkiezer open staan.
const RUST = 15000;
let klok;
function wakker() {
  clearTimeout(klok);
  klok = setTimeout(() => { if (scherm === 'instellingen' || bezig) wakker(); else window.close(); }, RUST);
}
for (const e of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'scroll', 'input']) addEventListener(e, wakker, { capture: true, passive: true });
wakker();

// Kleine helper: alles als tekst, nooit als HTML, want titels komen van websites.
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'kleur') { e.style.setProperty('--k', v); e.style.setProperty('--opk', opKleur(v)); e.style.setProperty('--k2', opKleur(opKleur(v))); }
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  return e;
}
function opKleur(hex) {
  const f = i => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
  const L = .2126 * f(1) + .7152 * f(3) + .0722 * f(5);
  return 1.05 / (L + .05) >= (L + .05) / .054 ? '#ffffff' : '#111111';
}
function icoon(pad, t = 16) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', width: t, height: t, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', pad); s.append(p);
  return s;
}
const PIJL = 'M6 3l5 5-5 5', KRUIS = 'M4 4l8 8M12 4l-8 8', VERPLAATS = 'M2 5h11M10 2l3 3-3 3M14 11H3M6 8l-3 3 3 3';
function site(url) { try { return new URL(url).hostname.replace(/^www\./, '') || T.bestand; } catch { return ''; } }

function tabLijst(v, extra = '') {
  if (!v.tabs.length) return el('p', { class: 'leeg' }, T.geenTabs);
  return el('ul', { class: 'tabs ' + extra, kleur: v.kleur }, v.tabs.map((t, i) => el('li', { class: t.actief ? 'hier' : undefined },
    el('button', { class: 'tab', title: t.titel, onclick: () => t.tabId ? doe('toon', { tabId: t.tabId }) : doe('open', { vak: v.id, index: i }) },
      el('b', {}, t.titel || t.url), el('small', {}, site(t.url))),
    el('span', { class: 'mini', title: T.andereGroep }, icoon(VERPLAATS),
      el('select', { 'aria-label': T.verplaats(t.titel), onchange: e => doe('verplaats', { van: v.id, naar: e.target.value, tabId: t.tabId, index: i }) },
        el('option', { value: '' }, T.verplaatsNaar), staat.vakken.filter(x => x.id !== v.id).map(x => el('option', { value: x.id }, x.naam)))),
    el('button', { class: 'mini', 'aria-label': T.sluit(t.titel), title: T.tabSluiten, onclick: () => doe('sluit', { vak: v.id, tabId: t.tabId, index: i }) }, icoon(KRUIS)))));
}
function recentLijst(v) {
  if (!v.recent.length) return null;
  return el('details', { class: 'recent', open: recentOpen.has(v.id), ontoggle: e => { if (e.target.isConnected) e.target.open ? recentOpen.add(v.id) : recentOpen.delete(v.id); } }, el('summary', {}, T.laatstGesloten(v.recent.length)),
    el('ul', { class: 'tabs' }, v.recent.map(t => el('li', {},
      el('button', { class: 'tab', title: T.terugzetten, onclick: () => doe('herstel', { vak: v.id, url: t.url }) }, el('b', {}, t.titel || t.url), el('small', {}, T.klikTerug)),
      el('button', { class: 'mini', 'aria-label': T.vergeet(t.titel || t.url), title: T.uitLijst, onclick: () => doe('vergeet', { vak: v.id, url: t.url }) }, icoon(KRUIS))))));
}

// Een open groep: gekleurd blok met de pagina's eronder.
function blokOpen(v, nieuwHier) {
  const dicht = ingeklapt.has(v.id);
  return [
    el('section', { class: 'nu', kleur: v.kleur },
      el('div', { class: 'titel' }, el('h1', {}, v.naam),
        el('button', { class: 'vouw', 'aria-expanded': String(!dicht), 'aria-label': dicht ? T.paginasTonenVan(v.naam) : T.paginasInklappenVan(v.naam), title: dicht ? T.paginasTonen : T.paginasInklappen, onclick: () => {
          dicht ? ingeklapt.delete(v.id) : ingeklapt.add(v.id);
          chrome.storage.local.set({ ingeklapt: [...ingeklapt] }); teken();
        } }, icoon(PIJL, 18))),
      el('div', { class: 'rij' },
        el('span', {}, T.tabsOpen(v.tabs.length), nieuwHier && el('small', {}, T.nieuweHier)),
        el('button', { 'aria-label': T.parkeer(v.naam), onclick: () => doe('parkeer', { vak: v.id }) }, T.parkeren))),
    !dicht && el('div', { class: 'nuTabs' }, tabLijst(v), recentLijst(v))
  ];
}
// Een geparkeerde groep: één regel, uit te klappen.
function regelDicht(v) {
  const uitgevouwen = uitgeklapt.has(v.id);
  return el('section', { class: 'vak', kleur: v.kleur },
    el('div', { class: 'kop' },
      el('button', { class: 'hoofd', onclick: () => doe('open', { vak: v.id }) },
        el('span', { class: 'blok' }, String(v.tabs.length)), el('span', { class: 'naam' }, v.naam),
        el('span', { class: 'staat' }, T.openen)),
      el('button', { class: 'uitklap', 'aria-expanded': String(uitgevouwen), 'aria-label': T.bekijk(v.naam), title: T.tabsBekijken,
        onclick: () => { uitgevouwen ? uitgeklapt.delete(v.id) : uitgeklapt.add(v.id); teken(); } }, icoon(PIJL))),
    uitgevouwen && tabLijst(v), uitgevouwen && recentLijst(v));
}

function schermVakken() {
  const open = staat.vakken.filter(v => v.open), n = staat.normaal;
  const blok = v => blokOpen(v, open.length > 1 && v.id === staat.huidig);
  const rest = staat.vakken.filter(v => !v.open && !v.boven);
  return [
    // Bovenaan: alles voor de normale tabs.
    open.length
      ? el('button', { class: 'knop', title: T.naarNormaalUitleg, onclick: () => doe('normaal') }, T.naarNormaal)
      : el('section', { class: 'nu geen' }, el('h1', {}, T.normaal), el('p', {}, T.normaalUitleg)),
    n.open > 0 && el('button', { class: 'knop', title: T.verbergUitleg, onclick: () => doe('verberg') }, T.verberg(n.open)),
    n.verborgen > 0 && el('button', { class: 'knop', title: T.toonUitleg, onclick: () => doe('toonNormaal') }, T.toon(n.verborgen)),
    // Dan de groepen met 'altijd bovenaan', open of dicht, en daarna de andere open groepen.
    staat.vakken.filter(v => v.boven).map(v => v.open ? blok(v) : regelDicht(v)),
    open.filter(v => !v.boven).sort((a, b) => (b.id === staat.huidig) - (a.id === staat.huidig)).map(blok),
    rest.length > 0 && el('h2', {}, open.length ? T.andereGroepen : T.groepen),
    el('div', { class: 'vakken' }, rest.map(regelDicht)),
    el('button', { class: 'knop', onclick: () => { scherm = 'instellingen'; teken(); scrollTo(0, 0); } }, T.aanpassen)
  ].flat(2).filter(Boolean);
}

// ---- Instellingen: elke wijziging wordt meteen bewaard, zonder het scherm te hertekenen ----
let straks = null, straksKlok;
function later(fn) { clearTimeout(straksKlok); straks = fn; straksKlok = setTimeout(nu, 250); }
function nu() { clearTimeout(straksKlok); const fn = straks; straks = null; return fn?.(); }
addEventListener('pagehide', nu);

function instGroep(v, i, vakken) {
  const melding = el('p', { class: 'veldfout breed', role: 'alert', hidden: true });
  const zeg = tekst => { melding.textContent = tekst || ''; melding.hidden = !tekst; };
  const wijzig = velden => vraag('wijzig', { vak: v.id, velden }).then(goed => { if (goed) Object.assign(v, velden); return goed; }, e => { zeg(T.mislukt + e.message); return true; });
  const hex = el('input', { type: 'text', value: v.kleur, maxlength: 7, spellcheck: 'false', 'aria-label': T.hexcode(v.naam), onchange: e => {
    const h = e.target.value.trim().replace(/^#?/, '#').toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(h)) return zeg(T.hexFout);
    zeg(); hex.value = kleur.value = h; wijzig({ kleur: h });
  } });
  const kleur = el('input', { type: 'color', value: v.kleur, title: T.kleurKiezen, 'aria-label': T.kleurkiezer(v.naam), oninput: e => { hex.value = e.target.value.toUpperCase(); }, onchange: e => { zeg(); wijzig({ kleur: e.target.value.toUpperCase() }); } });
  const groep = el('select', { 'aria-label': T.kleurTabbalk(v.naam), onchange: e => wijzig({ chrome: e.target.value }) },
    Object.entries(T.kleuren).map(([k, n]) => el('option', { value: k }, n)));
  groep.value = v.chrome;
  const vol = staat.vakken[i].tabs.length || staat.vakken[i].open;
  const weg = !vol && v.id !== 'algemeen' && el('button', { class: 'knop breed', onclick: () => { nu(); vakken.splice(i, 1); doe('vakken', { vakken }); } }, T.verwijder(v.naam));
  // Bewaart al tijdens het typen, zodat een naam niet verloren gaat als de zijbalk dichtgaat.
  const bewaarNaam = async af => {
    const n = naam.value.trim();
    if (n === v.naam) return zeg();
    const goed = n && await wijzig({ naam: n });
    if (goed) { zeg(); if (weg) weg.textContent = T.verwijder(n); }
    else if (af) { zeg(n ? T.naamDubbel : T.naamLeeg); if (v.naam !== begin) await wijzig({ naam: begin }); } // geen half getypte naam laten staan
    if (af) begin = v.naam;
  };
  let begin = v.naam;
  const naam = el('input', { type: 'text', value: v.naam, class: 'breed', maxlength: 30, 'aria-label': T.naamGroep, oninput: () => later(() => bewaarNaam(false)), onchange: () => { straks = null; bewaarNaam(true); } });
  return el('section', { class: 'inst' }, kleur, naam, hex, groep, melding,
    ['altijd', 'boven'].map(k => el('label', { class: 'open breed' },
      el('input', { type: 'checkbox', checked: !!v[k], 'aria-label': `${v.naam}: ${T[k].toLowerCase()}`, onchange: e => wijzig({ [k]: e.target.checked }) }), T[k])),
    weg);
}

function schermInstellingen() {
  const vakken = staat.vakken.map(({ id, naam, kleur, chrome, altijd, boven }) => ({ id, naam, kleur, chrome, ...(altijd && { altijd }), ...(boven && { boven }) }));
  const taal = el('select', { onchange: async e => { const t = e.target.value; await nu(); doe('taal', { taal: t }); } },
    el('option', { value: 'nl' }, 'Nederlands'), el('option', { value: 'en' }, 'English'));
  taal.value = staat.taal;
  return [
    el('h1', {}, T.instKop),
    el('label', { class: 'taal' }, el('span', {}, 'Taal / Language'), taal),
    el('p', { class: 'zacht' }, T.instKleur),
    el('p', { class: 'zacht' }, T.instVinkjes),
    ...vakken.map((v, i) => instGroep(v, i, vakken)),
    el('button', { class: 'knop', onclick: async () => {
      await nu();
      let n = 1; while (vakken.some(x => x.naam === T.nieuweGroep(n))) n++;
      vakken.push({ id: 'vak' + Date.now(), naam: T.nieuweGroep(n), ...nieuweKleur(vakken) }); doe('vakken', { vakken });
    } }, T.toevoegen),
    el('section', { class: 'melding' }, el('label', { class: 'schakel' },
      el('input', { type: 'checkbox', checked: !!staat.inst.icoontjes, onchange: async e => {
        const aan = e.target.checked;
        const mag = !aan || await chrome.permissions.request({ origins: ['https://*/*', 'http://*/*'] }).catch(() => false);
        await doe('icoontjes', { aan: aan && mag });
      } }),
      el('span', {}, el('b', {}, T.icoontjes), el('br'), el('span', { class: 'zacht' }, T.icoontjesUitleg)))),
    el('div', { class: 'onder' }, el('button', { class: 'knop vol', onclick: async () => { await nu(); scherm = 'vakken'; await laad(); scrollTo(0, 0); } }, T.klaar))
  ];
}

function teken() {
  if (!staat) { if (fout) app.replaceChildren(el('p', { class: 'fout', role: 'alert' }, fout)); return; }
  const y = scrollY;
  const inhoud = { vakken: schermVakken, instellingen: schermInstellingen }[scherm]();
  app.replaceChildren(...(fout ? [el('p', { class: 'fout', role: 'alert' }, fout)] : []), ...inhoud);
  scrollTo(0, y);
}

let wacht;
chrome.runtime.onMessage.addListener(m => {
  if (m?.type !== 'ververs' || bezig || scherm === 'instellingen') return; // een open kleurkiezer niet onderbreken
  // Niet hertekenen terwijl er een keuzelijst of tekstveld in gebruik is.
  clearTimeout(wacht);
  wacht = setTimeout(function probeer() {
    if (/^(SELECT|INPUT)$/.test(document.activeElement?.tagName) && document.hasFocus()) { wacht = setTimeout(probeer, 1000); return; }
    laad();
  }, 150);
});
chrome.storage.local.get({ ingeklapt: [] }).then(d => { ingeklapt = new Set(d.ingeklapt); }).catch(() => {}).then(laad);
