import { STANDAARD_VAKKEN, standaardNaam } from './vakken.js';
import { TALEN, kiesTaal } from './talen.js';

const lokaal = chrome.storage.local;
const sessie = chrome.storage.session;
const MAX_RECENT = 20;

// ---- Alles na elkaar uitvoeren, zodat bewaren en openen elkaar nooit kruisen ----
let keten = Promise.resolve();
function naElkaar(fn) {
  const p = keten.then(fn, fn);
  keten = p.catch(e => console.error('Tabgroepen', e));
  return p;
}

// ---- Opslag ----
async function data() {
  const d = await lokaal.get({ vakken: null, bewaard: {}, recent: {}, inst: {} });
  if (!d.vakken) { d.vakken = STANDAARD_VAKKEN.map(v => ({ ...v, naam: standaardNaam(v.id, kiesTaal(d.inst)) })); await lokaal.set({ vakken: d.vakken }); }
  return d;
}
const sess = () => sessie.get({ groepen: {}, info: {}, actief: null, sluit: {} });
// Bij het opstarten zet Chrome oude tabs terug. Die zijn niet nieuw en blijven waar ze stonden.
const gestart = sessie.get('gestart').then(async ({ gestart }) => {
  if (!gestart) await sessie.set({ gestart: gestart = Date.now() });
  return gestart;
});

const isLeeg = url => !url || /^(chrome:\/\/(newtab|new-tab-page)|about:blank|edge:\/\/newtab)/.test(url);
const kanTerug = url => /^(https?|file|chrome|ftp):/.test(url || '');
// Een verlopen sessie stuurt door naar een inlogpagina. Dan blijft het oude adres bewaard.
function isInlog(url) {
  try {
    const u = new URL(url);
    if (/^(login|accounts|adfs|sts|sso|idp|signin|auth)\./.test(u.hostname)) return true;
    if (/entree\.kennisnet\.nl$|login\.microsoftonline\.com$|login\.live\.com$/.test(u.hostname)) return true;
    return /\/(login|signin|sign-in|inloggen|saml2?|oauth2?|authorize)(\/|$|\.)/i.test(u.pathname);
  } catch { return false; }
}

// ---- Welke groepen horen bij welk vak ----
async function openVakken(vakken) {
  const s = await sess();
  const groepen = {}, uit = {};
  for (const g of await chrome.tabGroups.query({})) {
    let id = s.groepen[g.id];
    if (!id || !vakken.some(v => v.id === id)) id = vakken.find(v => v.naam === g.title)?.id;
    if (!id) continue;
    groepen[g.id] = id;
    if (!uit[id]) uit[id] = { groepId: g.id, vensterId: g.windowId };
  }
  await sessie.set({ groepen });
  return uit;
}

function kiesHuidig(open, actief, vakken, vensterId) {
  const hier = id => open[id] && (vensterId === undefined || open[id].vensterId === vensterId);
  if (actief && hier(actief)) return actief;
  const vak = vakken.find(v => !v.altijd && hier(v.id));
  return vak ? vak.id : (vakken.find(v => v.altijd && hier(v.id))?.id || null);
}

// ---- Bewaren ----
const gaatDicht = new Set(); // tabs die net gesloten zijn, maar die Chrome nog even meldt
async function sluitTab(t) {
  if ((await zichtbaar(t.windowId)).every(x => x.id === t.id)) await chrome.tabs.create({ windowId: t.windowId });
  gaatDicht.add(t.id);
  // Als een pagina het sluiten tegenhoudt, telt de tab na een paar tellen weer gewoon mee.
  setTimeout(() => { if (gaatDicht.delete(t.id)) plan(); }, 5000);
  await chrome.tabs.remove(t.id);
}
// Een groep die helemaal weg is, telt als geparkeerd: de laatst bewaarde lijst blijft staan.
async function bewaar() {
  const s = await sess();
  const d = await data();
  const open = await openVakken(d.vakken);
  await neemNamenOver(d.vakken, open);
  const info = {};
  for (const [id, o] of Object.entries(open)) {
    if (Date.now() < (s.sluit[o.vensterId] || 0)) { plan(1500); continue; } // dit venster is aan het sluiten
    const tabs = (await chrome.tabs.query({ groupId: o.groepId })).filter(t => !gaatDicht.has(t.id)).sort((a, b) => a.index - b.index);
    const lijst = [];
    for (const t of tabs) {
      const oud = s.info[t.id];
      let url = t.pendingUrl || t.url, titel = t.title;
      if (isLeeg(url)) { if (oud && t.status === 'loading' && !isLeeg(oud.url)) { url = oud.url; titel = oud.titel; } else { info[t.id] = { vak: id, url: '', titel: '' }; continue; } }
      if (isInlog(url) && oud?.url && !isInlog(oud.url)) { url = oud.url; titel = oud.titel; }
      else if ((t.status === 'loading' || !titel) && oud?.url === url && oud.titel) titel = oud.titel;
      info[t.id] = { vak: id, url, titel: titel || url };
      lijst.push({ url, titel: titel || url, laatst: t.active || undefined });
    }
    if (!lijst.some(x => x.laatst)) {
      const was = (d.bewaard[id] || []).find(x => x.laatst);
      const nu = was && lijst.find(x => x.url === was.url);
      if (nu) nu.laatst = true;
    }
    d.bewaard[id] = lijst;
  }
  await lokaal.set({ bewaard: d.bewaard });
  await sessie.set({ info });
  meld();
}

// Naam of kleur gewijzigd in de tabbalk van Chrome zelf: die gaat ook in de plugin gelden.
async function neemNamenOver(vakken, open) {
  let anders = false;
  for (const [id, o] of Object.entries(open)) {
    const g = await chrome.tabGroups.get(o.groepId).catch(() => null), v = vakken.find(v => v.id === id);
    if (!g || !v) continue;
    const naam = (g.title || '').trim();
    if (naam && naam !== v.naam && !NORMAAL.includes(naam) && !vakken.some(x => x !== v && x.naam === naam)) { v.naam = naam; anders = true; }
    if (g.color !== v.chrome) { v.chrome = g.color; anders = true; }
  }
  if (anders) await lokaal.set({ vakken });
}

let timer = null;
function plan(ms = 700) {
  clearTimeout(timer);
  timer = setTimeout(() => naElkaar(bewaar), ms);
}
function meld() { chrome.runtime.sendMessage({ type: 'ververs' }).catch(() => {}); }

// ---- Openen en parkeren ----
async function openVak(id, naarIndex) {
  const d = await data();
  const vak = d.vakken.find(v => v.id === id);
  if (!vak) return;
  let open = await openVakken(d.vakken);
  const venster = await gewoonVenster(open[id]?.vensterId);

  if (!open[id]) {
    const lijst = (d.bewaard[id] || []).filter(x => kanTerug(x.url));
    const ids = [], s = await sess();
    for (const x of lijst) {
      try {
        const t = await chrome.tabs.create({ windowId: venster, url: x.url, active: false });
        ids.push(t.id);
        s.info[t.id] = { vak: id, url: x.url, titel: x.titel };
      } catch (e) { console.warn('Kon niet openen', x.url, e); await naarRecent(id, x); }
    }
    if (!ids.length) ids.push((await chrome.tabs.create({ windowId: venster, active: true })).id);
    const groepId = await chrome.tabs.group({ createProperties: { windowId: venster }, tabIds: ids });
    await chrome.tabGroups.update(groepId, { title: vak.naam, color: vak.chrome, collapsed: false });
    s.groepen[groepId] = id;
    await sessie.set({ info: s.info, groepen: s.groepen });
    const i = naarIndex ?? Math.max(0, lijst.findIndex(x => x.laatst));
    await chrome.tabs.update(ids[Math.min(i, ids.length - 1)], { active: true });
  } else {
    await chrome.tabGroups.update(open[id].groepId, { collapsed: false });
    const tabs = await chrome.tabs.query({ groupId: open[id].groepId });
    const doel = naarIndex !== undefined ? tabs[naarIndex] : tabs.find(t => t.active) || tabs[laatsteIndex(d.bewaard[id], tabs)];
    if (doel) await chrome.tabs.update(doel.id, { active: true });
  }
  await sessie.set({ actief: id });

  // Eén vak tegelijk: de andere vakken gaan bewaard en wel dicht. Groepen met 'mag open blijven' (altijd) blijven staan.
  if (!vak.altijd) {
    open = await openVakken(d.vakken);
    for (const v of d.vakken) if (v.id !== id && !v.altijd && open[v.id]) await parkeer(v.id);
  }
  await ruimLegeTabsOp(venster);
  await bewaar();
}

function laatsteIndex(lijst, tabs) {
  const l = (lijst || []).find(x => x.laatst);
  return Math.max(0, tabs.findIndex(t => l && t.url === l.url));
}

async function parkeer(id) {
  const d = await data();
  const open = await openVakken(d.vakken);
  if (!open[id]) return { bleven: 0 };
  await bewaar();
  const { groepId, vensterId } = open[id];
  const tabs = await chrome.tabs.query({ groupId: groepId });
  const weg = tabs.filter(t => isLeeg(t.pendingUrl || t.url) || kanTerug(t.pendingUrl || t.url)).map(t => t.id);
  const alle = await zichtbaar(vensterId); // verborgen tabs blijven verborgen
  const rest = alle.filter(t => !weg.includes(t.id));
  if (!rest.length) await chrome.tabs.create({ windowId: vensterId, active: true });
  else if (tabs.some(t => t.active)) {
    const alg = d.vakken.find(v => v.id !== id && open[v.id]); // liever naar een andere open groep dan naar een losse tab
    await chrome.tabs.update((rest.find(t => alg && t.groupId === open[alg.id].groepId) || rest[0]).id, { active: true });
  }
  const s = await sess();
  for (const t of tabs) delete s.info[t.id];
  delete s.groepen[groepId];
  await sessie.set({ info: s.info, groepen: s.groepen, actief: s.actief === id ? null : s.actief });
  // Eerst uit de groep halen, dan sluiten: zo blijft er geen lege opgeslagen groep in Chrome achter.
  await chrome.tabs.ungroup(tabs.map(t => t.id));
  if (weg.length) await chrome.tabs.remove(weg);
  meld();
  return { bleven: tabs.length - weg.length };
}

async function gewoonVenster(voorkeur) {
  if (voorkeur) return voorkeur;
  const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (w?.type === 'normal') return w.id;
  const alle = await chrome.windows.getAll({ windowTypes: ['normal'] });
  return alle.length ? alle[0].id : (await chrome.windows.create({})).id;
}

async function ruimLegeTabsOp(vensterId) {
  const tabs = await chrome.tabs.query({ windowId: vensterId });
  const leeg = tabs.filter(t => t.groupId === -1 && !t.pinned && !t.active && isLeeg(t.pendingUrl || t.url));
  if (leeg.length && leeg.length < tabs.length) await chrome.tabs.remove(leeg.map(t => t.id));
}

// ---- Normale tabs verbergen: ze gaan samen in een dichtgeklapte groep en blijven gewoon geladen ----
const NORMAAL = Object.values(TALEN).map(t => t.normaleTabs);
const normaleGroepen = async () => (await chrome.tabGroups.query({})).filter(g => NORMAAL.includes(g.title));
async function zichtbaar(vensterId) {
  const dicht = (await normaleGroepen()).filter(g => g.collapsed).map(g => g.id);
  return (await chrome.tabs.query({ windowId: vensterId })).filter(t => !dicht.includes(t.groupId));
}
const isLos = t => t.groupId === -1 && !t.pinned && !gaatDicht.has(t.id) && !isLeeg(t.pendingUrl || t.url);

async function verberg() {
  const d = await data(), s = await sess(), open = await openVakken(d.vakken);
  const groepen = await normaleGroepen();
  for (const w of await chrome.windows.getAll({ windowTypes: ['normal'] })) {
    const tabs = await chrome.tabs.query({ windowId: w.id });
    const los = tabs.filter(isLos).map(t => t.id);
    let groepId = groepen.find(g => g.windowId === w.id)?.id;
    if (!los.length && groepId === undefined) continue;
    const actief = tabs.find(t => t.active);
    if (actief && (los.includes(actief.id) || actief.groupId === groepId)) {
      // Chrome kan de tab die je bekijkt niet verbergen, dus eerst naar de open groep of een lege tab.
      const id = kiesHuidig(open, s.actief, d.vakken, w.id);
      const erin = id ? tabs.filter(t => t.groupId === open[id].groepId) : [];
      const doel = erin[laatsteIndex(d.bewaard[id], erin)] || tabs.find(t => t.groupId === -1 && !t.pinned && isLeeg(t.pendingUrl || t.url));
      if (doel) await chrome.tabs.update(doel.id, { active: true });
      else await chrome.tabs.create({ windowId: w.id, active: true });
    }
    if (los.length) groepId = await chrome.tabs.group(groepId === undefined
      ? { createProperties: { windowId: w.id }, tabIds: los } : { groupId: groepId, tabIds: los });
    await chrome.tabGroups.update(groepId, { title: TALEN[kiesTaal(d.inst)].normaleTabs, color: 'grey', collapsed: true });
    await ruimLegeTabsOp(w.id);
  }
  meld();
}

async function toonNormaal() {
  for (const g of await normaleGroepen()) {
    const tabs = await chrome.tabs.query({ groupId: g.id });
    if (tabs.length) await chrome.tabs.ungroup(tabs.map(t => t.id));
    // Stond er alleen een lege tab voor, dan terug naar de tab die ze het laatst bekeek.
    const [voor] = await chrome.tabs.query({ windowId: g.windowId, active: true });
    if (tabs.length && voor && voor.groupId === -1 && isLeeg(voor.pendingUrl || voor.url)) {
      await chrome.tabs.update(tabs.reduce((a, b) => (b.lastAccessed || 0) > (a.lastAccessed || 0) ? b : a).id, { active: true });
      await ruimLegeTabsOp(g.windowId);
    }
  }
  meld();
}

async function naarRecent(vak, x) {
  if (!x?.url || isLeeg(x.url)) return;
  const { recent } = await lokaal.get({ recent: {} });
  recent[vak] = [{ url: x.url, titel: x.titel }, ...(recent[vak] || []).filter(r => r.url !== x.url)].slice(0, MAX_RECENT);
  await lokaal.set({ recent });
}

// ---- Nieuwe tab: hoort bij het vak dat open is ----
async function nieuweTab(tabId) {
  if (Date.now() - await gestart < 5000) return;
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t || t.groupId !== -1 || t.pinned) return;
  const url = t.pendingUrl || t.url || '';
  if (/^(chrome|chrome-extension|devtools):/.test(url) && !isLeeg(url)) return;
  const w = await chrome.windows.get(t.windowId).catch(() => null);
  if (w?.type !== 'normal') return;
  const d = await data(), s = await sess();
  const open = await openVakken(d.vakken);
  const id = kiesHuidig(open, s.actief, d.vakken, t.windowId);
  if (!id) return;
  await chrome.tabs.group({ groupId: open[id].groepId, tabIds: [tabId] });
  plan();
}

// ---- Gekleurde icoontjes (alleen als dat is aangezet) ----
const geverfd = new Map();
async function verf(tab) {
  if (!/^https?:/.test(tab.url || '') || tab.groupId === -1) return;
  const d = await data();
  if (!d.inst.icoontjes || !(await chrome.permissions.contains({ origins: ['https://*/*', 'http://*/*'] }))) return;
  const s = await sess();
  const vak = d.vakken.find(v => v.id === s.groepen[tab.groupId]);
  if (!vak) return;
  const sleutel = tab.url + vak.kleur, g = geverfd.get(tab.id);
  const n = g?.sleutel === sleutel ? g.n + 1 : 1;
  if (n > 4) return; // sommige sites zetten hun icoon steeds terug
  geverfd.set(tab.id, { sleutel, n });
  const doek = new OffscreenCanvas(64, 64), c = doek.getContext('2d');
  c.fillStyle = vak.kleur;
  c.beginPath(); c.roundRect(0, 0, 64, 64, 14); c.fill();
  let plaatje = null;
  if (/^https?:/.test(tab.favIconUrl || '')) {
    plaatje = await fetch(tab.favIconUrl).then(r => r.ok ? r.blob() : null).then(b => b && createImageBitmap(b)).catch(() => null);
  }
  if (plaatje) {
    c.fillStyle = '#fff'; c.beginPath(); c.roundRect(11, 11, 42, 42, 7); c.fill();
    c.drawImage(plaatje, 15, 15, 34, 34);
  } else {
    c.fillStyle = licht(vak.kleur) ? '#111' : '#fff';
    c.font = 'bold 42px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(vak.naam[0], 32, 35);
  }
  const bytes = new Uint8Array(await (await doek.convertToBlob()).arrayBuffer());
  const src = 'data:image/png;base64,' + btoa(String.fromCharCode(...bytes));
  await chrome.scripting.executeScript({
    target: { tabId: tab.id }, args: [src],
    func: src => {
      document.querySelectorAll('link[rel~="icon"]').forEach(l => l.remove());
      const l = document.createElement('link');
      l.rel = 'icon'; l.href = src;
      (document.head || document.documentElement).append(l);
    }
  }).catch(() => {});
}
function licht(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 150;
}

// ---- Gebeurtenissen in Chrome ----
chrome.tabs.onCreated.addListener(t => {
  setTimeout(() => naElkaar(() => nieuweTab(t.id)), 250);
  plan();
});
chrome.tabs.onUpdated.addListener((id, wat, tab) => {
  if (wat.url || wat.title || wat.groupId !== undefined || wat.status === 'complete') plan();
  if (wat.status === 'complete' || (wat.favIconUrl && !wat.favIconUrl.startsWith('data:'))) verf(tab).catch(() => {});
});
chrome.tabs.onRemoved.addListener((id, i) => {
  geverfd.delete(id); gaatDicht.delete(id);
  if (i.isWindowClosing) { sessie.set({ sluit: { [i.windowId]: Date.now() + 3000 } }); return; }
  naElkaar(async () => {
    const s = await sess(), x = s.info[id];
    if (x) { await naarRecent(x.vak, x); }
  });
  plan();
});
chrome.tabs.onMoved.addListener(() => plan());
chrome.tabs.onAttached.addListener(() => plan());
chrome.tabs.onReplaced.addListener(() => plan());
chrome.tabs.onActivated.addListener(({ tabId }) => {
  naElkaar(async () => {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t || t.groupId === -1) return;
    const s = await sess(), id = s.groepen[t.groupId];
    if (id && id !== s.actief) {
      const d = await data();
      // Even naar een groep kijken die open mag blijven, verandert het open vak niet.
      const alg = d.vakken.find(v => v.id === id)?.altijd;
      const open = await openVakken(d.vakken);
      if (!alg || !d.vakken.some(v => !v.altijd && open[v.id])) await sessie.set({ actief: id });
    }
  });
  plan();
});
chrome.tabGroups.onCreated.addListener(() => plan());
chrome.tabGroups.onUpdated.addListener(() => plan());
chrome.tabGroups.onRemoved.addListener(() => plan());
async function knopTitel() { await chrome.action.setTitle({ title: TALEN[kiesTaal((await lokaal.get({ inst: {} })).inst)].actie }); }
knopTitel().catch(() => {});
chrome.runtime.onInstalled.addListener(() => naElkaar(data));
chrome.runtime.onStartup.addListener(() => plan(3000));
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ---- Vragen van de zijbalk ----
async function toestand() {
  const d = await data(), s = await sess(), open = await openVakken(d.vakken);
  const alle = await chrome.tabs.query({ windowType: 'normal' });
  const vakken = [];
  for (const v of d.vakken) {
    let tabs = d.bewaard[v.id] || [];
    if (open[v.id]) {
      tabs = alle.filter(t => t.groupId === open[v.id].groepId && !gaatDicht.has(t.id)).sort((a, b) => a.index - b.index)
        .map(t => ({ tabId: t.id, url: s.info[t.id]?.url || t.url, titel: s.info[t.id]?.titel || t.title || TALEN[kiesTaal(d.inst)].nieuweTab, actief: t.active }));
    }
    vakken.push({ ...v, open: !!open[v.id], tabs, recent: d.recent[v.id] || [] });
  }
  const dicht = {};
  for (const g of await normaleGroepen()) dicht[g.id] = g.collapsed;
  const normaal = {
    open: alle.filter(t => isLos(t) || dicht[t.groupId] === false).length,
    verborgen: alle.filter(t => dicht[t.groupId]).length
  };
  return { vakken, huidig: kiesHuidig(open, s.actief, d.vakken), normaal, inst: d.inst, taal: kiesTaal(d.inst) };
}

async function verplaats({ van, naar, tabId, index }) {
  if (van === naar) return;
  const d = await data(), open = await openVakken(d.vakken);
  let x;
  if (tabId) {
    const t = await chrome.tabs.get(tabId);
    if (open[naar]) { await chrome.tabs.group({ groupId: open[naar].groepId, tabIds: [tabId] }); await bewaar(); return; }
    const s = await sess();
    x = { url: s.info[tabId]?.url || t.url, titel: s.info[tabId]?.titel || t.title };
    d.bewaard[naar] = [...(d.bewaard[naar] || []), x];
    await lokaal.set({ bewaard: d.bewaard });
    delete s.info[tabId]; await sessie.set({ info: s.info });
    await sluitTab(t);
  } else {
    [x] = (d.bewaard[van] || []).splice(index, 1);
    if (!x) return;
    if (open[naar]) {
      await lokaal.set({ bewaard: d.bewaard });
      const t = await chrome.tabs.create({ windowId: open[naar].vensterId, url: x.url, active: false });
      await chrome.tabs.group({ groupId: open[naar].groepId, tabIds: [t.id] });
    } else {
      d.bewaard[naar] = [...(d.bewaard[naar] || []), { url: x.url, titel: x.titel }];
      await lokaal.set({ bewaard: d.bewaard });
    }
  }
  await bewaar();
}

const ACTIES = {
  toestand,
  open: m => openVak(m.vak, m.index),
  parkeer: m => parkeer(m.vak),
  // Terug naar gewoon Chrome: alle groepen bewaard en dicht, normale tabs weer in beeld.
  normaal: async () => {
    await toonNormaal();
    const d = await data();
    for (const id of Object.keys(await openVakken(d.vakken))) await parkeer(id);
    await sessie.set({ actief: null });
  },
  verberg,
  toonNormaal,
  verplaats,
  toon: async m => {
    const t = await chrome.tabs.update(m.tabId, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
  },
  sluit: async m => {
    if (m.tabId) {
      const t = await chrome.tabs.get(m.tabId);
      await sluitTab(t); // onRemoved zet hem bij 'laatst gesloten'
    } else {
      const d = await data();
      const [x] = (d.bewaard[m.vak] || []).splice(m.index, 1);
      await lokaal.set({ bewaard: d.bewaard });
      await naarRecent(m.vak, x);
    }
    meld();
  },
  herstel: async m => {
    const d = await data(), open = await openVakken(d.vakken);
    const x = d.recent[m.vak]?.find(r => r.url === m.url);
    if (!x) return;
    d.recent[m.vak] = d.recent[m.vak].filter(r => r !== x);
    if (open[m.vak]) {
      const t = await chrome.tabs.create({ windowId: open[m.vak].vensterId, url: x.url, active: true });
      await chrome.tabs.group({ groupId: open[m.vak].groepId, tabIds: [t.id] });
    } else d.bewaard[m.vak] = [...(d.bewaard[m.vak] || []), x];
    await lokaal.set({ recent: d.recent, bewaard: d.bewaard });
    await bewaar();
  },
  vergeet: async m => {
    const { recent } = await data();
    recent[m.vak] = (recent[m.vak] || []).filter(r => r.url !== m.url);
    await lokaal.set({ recent });
    meld();
  },
  // Eén groep aanpassen. Geeft false terug als de naam al bestaat.
  wijzig: async m => {
    const d = await data(), v = d.vakken.find(v => v.id === m.vak);
    if (!v) return false;
    if (m.velden.naam !== undefined && (!m.velden.naam || NORMAAL.includes(m.velden.naam) || d.vakken.some(x => x !== v && x.naam === m.velden.naam))) return false;
    const open = await openVakken(d.vakken); // eerst opzoeken, want dat kan op de oude naam gaan
    Object.assign(v, m.velden);
    for (const k of ['altijd', 'boven']) if (!v[k]) delete v[k];
    await lokaal.set({ vakken: d.vakken });
    if (open[v.id]) await chrome.tabGroups.update(open[v.id].groepId, { title: v.naam, color: v.chrome });
    geverfd.clear();
    meld();
    return true;
  },
  // Andere taal: standaardnamen gaan mee, zelfgekozen namen blijven zoals ze zijn.
  taal: async m => {
    if (!TALEN[m.taal]) return;
    const d = await data(), oud = kiesTaal(d.inst), open = await openVakken(d.vakken);
    for (const v of d.vakken) {
      const naam = standaardNaam(v.id, m.taal);
      if (!naam || v.naam !== standaardNaam(v.id, oud) || d.vakken.some(x => x !== v && x.naam === naam)) continue;
      v.naam = naam;
    }
    await lokaal.set({ vakken: d.vakken, inst: { ...d.inst, taal: m.taal } });
    for (const v of d.vakken) if (open[v.id]) await chrome.tabGroups.update(open[v.id].groepId, { title: v.naam });
    for (const g of await normaleGroepen()) await chrome.tabGroups.update(g.id, { title: TALEN[m.taal].normaleTabs });
    await knopTitel();
    meld();
  },
  vakken: async m => {
    const d = await data();
    const open = await openVakken(d.vakken);
    await lokaal.set({ vakken: m.vakken });
    for (const v of m.vakken) if (open[v.id]) await chrome.tabGroups.update(open[v.id].groepId, { title: v.naam, color: v.chrome });
    geverfd.clear();
    meld();
  },
  icoontjes: async m => {
    const d = await data();
    await lokaal.set({ inst: { ...d.inst, icoontjes: m.aan } });
    geverfd.clear();
    if (m.aan) for (const t of await chrome.tabs.query({})) verf(t).catch(() => {});
    meld();
  }
};
chrome.runtime.onMessage.addListener((m, afzender, antwoord) => {
  if (afzender.id !== chrome.runtime.id || !Object.hasOwn(ACTIES, m?.type)) return;
  naElkaar(() => ACTIES[m.type](m)).then(r => antwoord({ ok: true, r }), e => antwoord({ ok: false, fout: String(e?.message || e) }));
  return true;
});
