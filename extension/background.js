import { DEFAULT_GROUPS, defaultName } from './groups.js';
import { TEXTS, pickLanguage } from './texts.js';

const local = chrome.storage.local;
const session = chrome.storage.session;
const MAX_RECENT = 20;

// ---- Run everything in sequence, so saving and opening never overlap ----
let chain = Promise.resolve();
function enqueue(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(e => console.error('My tab groups', e));
  return p;
}

// ---- Storage ----
async function data() {
  const d = await local.get({ groups: null, saved: {}, recent: {}, settings: {} });
  if (!d.groups) { d.groups = DEFAULT_GROUPS.map(v => ({ ...v, name: defaultName(v.id, pickLanguage(d.settings)) })); await local.set({ groups: d.groups }); }
  return d;
}
const getSession = () => session.get({ groupMap: {}, info: {}, active: null, closingWindows: {} });
// On startup Chrome restores old tabs. Those are not new and stay where they were.
const started = session.get('started').then(async ({ started }) => {
  if (!started) await session.set({ started: started = Date.now() });
  return started;
});

const isBlank = url => !url || /^(chrome:\/\/(newtab|new-tab-page)|about:blank|edge:\/\/newtab)/.test(url);
const canRestore = url => /^(https?|file|chrome|ftp):/.test(url || '');
// An expired session redirects to a login page. In that case the previous address is kept.
function isLogin(url) {
  try {
    const u = new URL(url);
    if (/^(login|accounts|adfs|sts|sso|idp|signin|auth)\./.test(u.hostname)) return true;
    if (/entree\.kennisnet\.nl$|login\.microsoftonline\.com$|login\.live\.com$/.test(u.hostname)) return true;
    return /\/(login|signin|sign-in|inloggen|saml2?|oauth2?|authorize)(\/|$|\.)/i.test(u.pathname);
  } catch { return false; }
}

// ---- Which Chrome tab group belongs to which of our groups ----
async function findOpenGroups(groups) {
  const s = await getSession();
  const groupMap = {}, result = {};
  for (const g of await chrome.tabGroups.query({})) {
    let id = s.groupMap[g.id];
    if (!id || !groups.some(v => v.id === id)) id = groups.find(v => v.name === g.title)?.id;
    if (!id) continue;
    groupMap[g.id] = id;
    if (!result[id]) result[id] = { groupId: g.id, windowId: g.windowId };
  }
  await session.set({ groupMap });
  return result;
}

function pickCurrent(open, active, groups, windowId) {
  const isHere = id => open[id] && (windowId === undefined || open[id].windowId === windowId);
  if (active && isHere(active)) return active;
  const group = groups.find(v => !v.keepOpen && isHere(v.id));
  return group ? group.id : (groups.find(v => v.keepOpen && isHere(v.id))?.id || null);
}

// ---- Saving ----
const closingTabs = new Set(); // tabs that were just closed but that Chrome still reports for a moment
async function closeTab(t) {
  if ((await visibleTabs(t.windowId)).every(x => x.id === t.id)) await chrome.tabs.create({ windowId: t.windowId });
  closingTabs.add(t.id);
  // If a page prevents closing, the tab counts again after a few seconds.
  setTimeout(() => { if (closingTabs.delete(t.id)) scheduleSave(); }, 5000);
  await chrome.tabs.remove(t.id);
}
// A group that is gone completely counts as parked: the last saved list is kept.
async function save() {
  const s = await getSession();
  const d = await data();
  const open = await findOpenGroups(d.groups);
  await adoptTabBarChanges(d.groups, open);
  const info = {};
  for (const [id, o] of Object.entries(open)) {
    if (Date.now() < (s.closingWindows[o.windowId] || 0)) { scheduleSave(1500); continue; } // this window is closing
    const tabs = (await chrome.tabs.query({ groupId: o.groupId })).filter(t => !closingTabs.has(t.id)).sort((a, b) => a.index - b.index);
    const list = [];
    for (const t of tabs) {
      const old = s.info[t.id];
      let url = t.pendingUrl || t.url, title = t.title;
      if (isBlank(url)) { if (old && t.status === 'loading' && !isBlank(old.url)) { url = old.url; title = old.title; } else { info[t.id] = { group: id, url: '', title: '' }; continue; } }
      if (isLogin(url) && old?.url && !isLogin(old.url)) { url = old.url; title = old.title; }
      else if ((t.status === 'loading' || !title) && old?.url === url && old.title) title = old.title;
      info[t.id] = { group: id, url, title: title || url };
      list.push({ url, title: title || url, last: t.active || undefined });
    }
    if (!list.some(x => x.last)) {
      const was = (d.saved[id] || []).find(x => x.last);
      const now = was && list.find(x => x.url === was.url);
      if (now) now.last = true;
    }
    d.saved[id] = list;
  }
  await local.set({ saved: d.saved });
  await session.set({ info });
  notifyPanel();
}

// A name or colour changed in Chrome's own tab bar is adopted by the extension.
async function adoptTabBarChanges(groups, open) {
  let changed = false;
  for (const [id, o] of Object.entries(open)) {
    const g = await chrome.tabGroups.get(o.groupId).catch(() => null), v = groups.find(v => v.id === id);
    if (!g || !v) continue;
    const name = (g.title || '').trim();
    if (name && name !== v.name && !NORMAL_TITLES.includes(name) && !groups.some(x => x !== v && x.name === name)) { v.name = name; changed = true; }
    if (g.color !== v.barColor) { v.barColor = g.color; changed = true; }
  }
  if (changed) await local.set({ groups });
}

let timer = null;
function scheduleSave(ms = 700) {
  clearTimeout(timer);
  timer = setTimeout(() => enqueue(save), ms);
}
function notifyPanel() { chrome.runtime.sendMessage({ type: 'refresh' }).catch(() => {}); }

// ---- Opening and parking ----
async function openGroup(id, toIndex) {
  const d = await data();
  const group = d.groups.find(v => v.id === id);
  if (!group) return;
  let open = await findOpenGroups(d.groups);
  const windowId = await normalWindow(open[id]?.windowId);

  if (!open[id]) {
    const list = (d.saved[id] || []).filter(x => canRestore(x.url));
    const ids = [], s = await getSession();
    for (const x of list) {
      try {
        const t = await chrome.tabs.create({ windowId, url: x.url, active: false });
        ids.push(t.id);
        s.info[t.id] = { group: id, url: x.url, title: x.title };
      } catch (e) { console.warn('Could not open', x.url, e); await addRecent(id, x); }
    }
    if (!ids.length) ids.push((await chrome.tabs.create({ windowId, active: true })).id);
    const groupId = await chrome.tabs.group({ createProperties: { windowId }, tabIds: ids });
    await chrome.tabGroups.update(groupId, { title: group.name, color: group.barColor, collapsed: false });
    s.groupMap[groupId] = id;
    await session.set({ info: s.info, groupMap: s.groupMap });
    const i = toIndex ?? Math.max(0, list.findIndex(x => x.last));
    await chrome.tabs.update(ids[Math.min(i, ids.length - 1)], { active: true });
  } else {
    await chrome.tabGroups.update(open[id].groupId, { collapsed: false });
    const tabs = await chrome.tabs.query({ groupId: open[id].groupId });
    const goal = toIndex !== undefined ? tabs[toIndex] : tabs.find(t => t.active) || tabs[lastActiveIndex(d.saved[id], tabs)];
    if (goal) await chrome.tabs.update(goal.id, { active: true });
  }
  await session.set({ active: id });

  // One group at a time: the other groups are saved and closed. Groups with keepOpen stay.
  if (!group.keepOpen) {
    open = await findOpenGroups(d.groups);
    for (const v of d.groups) if (v.id !== id && !v.keepOpen && open[v.id]) await park(v.id);
  }
  await removeBlankTabs(windowId);
  await save();
}

function lastActiveIndex(list, tabs) {
  const l = (list || []).find(x => x.last);
  return Math.max(0, tabs.findIndex(t => l && t.url === l.url));
}

async function park(id) {
  const d = await data();
  const open = await findOpenGroups(d.groups);
  if (!open[id]) return { remaining: 0 };
  await save();
  const { groupId, windowId } = open[id];
  const tabs = await chrome.tabs.query({ groupId });
  const closable = tabs.filter(t => isBlank(t.pendingUrl || t.url) || canRestore(t.pendingUrl || t.url)).map(t => t.id);
  const allTabs = await visibleTabs(windowId); // hidden tabs stay hidden
  const rest = allTabs.filter(t => !closable.includes(t.id));
  if (!rest.length) await chrome.tabs.create({ windowId, active: true });
  else if (tabs.some(t => t.active)) {
    const fallback = d.groups.find(v => v.id !== id && open[v.id]); // prefer another open group over a loose tab
    await chrome.tabs.update((rest.find(t => fallback && t.groupId === open[fallback.id].groupId) || rest[0]).id, { active: true });
  }
  const s = await getSession();
  for (const t of tabs) delete s.info[t.id];
  delete s.groupMap[groupId];
  await session.set({ info: s.info, groupMap: s.groupMap, active: s.active === id ? null : s.active });
  // Ungroup first, then close: otherwise Chrome keeps an empty saved group.
  await chrome.tabs.ungroup(tabs.map(t => t.id));
  if (closable.length) await chrome.tabs.remove(closable);
  notifyPanel();
  return { remaining: tabs.length - closable.length };
}

async function normalWindow(preferred) {
  if (preferred) return preferred;
  const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (w?.type === 'normal') return w.id;
  const allTabs = await chrome.windows.getAll({ windowTypes: ['normal'] });
  return allTabs.length ? allTabs[0].id : (await chrome.windows.create({})).id;
}

async function removeBlankTabs(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const blankTabs = tabs.filter(t => t.groupId === -1 && !t.pinned && !t.active && isBlank(t.pendingUrl || t.url));
  if (blankTabs.length && blankTabs.length < tabs.length) await chrome.tabs.remove(blankTabs.map(t => t.id));
}

// ---- Hiding normal tabs: they go into one collapsed group and stay loaded ----
const NORMAL_TITLES = Object.values(TEXTS).map(t => t.normalTabs);
const normalTabGroups = async () => (await chrome.tabGroups.query({})).filter(g => NORMAL_TITLES.includes(g.title));
async function visibleTabs(windowId) {
  const collapsedGroups = (await normalTabGroups()).filter(g => g.collapsed).map(g => g.id);
  return (await chrome.tabs.query({ windowId })).filter(t => !collapsedGroups.includes(t.groupId));
}
const isLoose = t => t.groupId === -1 && !t.pinned && !closingTabs.has(t.id) && !isBlank(t.pendingUrl || t.url);

async function hideNormal() {
  const d = await data(), s = await getSession(), open = await findOpenGroups(d.groups);
  const existing = await normalTabGroups();
  for (const w of await chrome.windows.getAll({ windowTypes: ['normal'] })) {
    const tabs = await chrome.tabs.query({ windowId: w.id });
    const loose = tabs.filter(isLoose).map(t => t.id);
    let groupId = existing.find(g => g.windowId === w.id)?.id;
    if (!loose.length && groupId === undefined) continue;
    const active = tabs.find(t => t.active);
    if (active && (loose.includes(active.id) || active.groupId === groupId)) {
      // Chrome cannot hide the tab you are viewing, so first switch to the open group or a blank tab.
      const id = pickCurrent(open, s.active, d.groups, w.id);
      const groupTabs = id ? tabs.filter(t => t.groupId === open[id].groupId) : [];
      const goal = groupTabs[lastActiveIndex(d.saved[id], groupTabs)] || tabs.find(t => t.groupId === -1 && !t.pinned && isBlank(t.pendingUrl || t.url));
      if (goal) await chrome.tabs.update(goal.id, { active: true });
      else await chrome.tabs.create({ windowId: w.id, active: true });
    }
    if (loose.length) groupId = await chrome.tabs.group(groupId === undefined
      ? { createProperties: { windowId: w.id }, tabIds: loose } : { groupId, tabIds: loose });
    await chrome.tabGroups.update(groupId, { title: TEXTS[pickLanguage(d.settings)].normalTabs, color: 'grey', collapsed: true });
    await removeBlankTabs(w.id);
  }
  notifyPanel();
}

async function showNormal() {
  for (const g of await normalTabGroups()) {
    const tabs = await chrome.tabs.query({ groupId: g.id });
    if (tabs.length) await chrome.tabs.ungroup(tabs.map(t => t.id));
    // If only a blank tab was in front, go back to the tab that was viewed last.
    const [front] = await chrome.tabs.query({ windowId: g.windowId, active: true });
    if (tabs.length && front && front.groupId === -1 && isBlank(front.pendingUrl || front.url)) {
      await chrome.tabs.update(tabs.reduce((a, b) => (b.lastAccessed || 0) > (a.lastAccessed || 0) ? b : a).id, { active: true });
      await removeBlankTabs(g.windowId);
    }
  }
  notifyPanel();
}

async function addRecent(group, x) {
  if (!x?.url || isBlank(x.url)) return;
  const { recent } = await data();
  recent[group] = [{ url: x.url, title: x.title }, ...(recent[group] || []).filter(r => r.url !== x.url)].slice(0, MAX_RECENT);
  await local.set({ recent });
}

// ---- A new tab belongs to the group that is open ----
async function addNewTab(tabId) {
  if (Date.now() - await started < 5000) return;
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t || t.groupId !== -1 || t.pinned) return;
  const url = t.pendingUrl || t.url || '';
  if (/^(chrome|chrome-extension|devtools):/.test(url) && !isBlank(url)) return;
  const w = await chrome.windows.get(t.windowId).catch(() => null);
  if (w?.type !== 'normal') return;
  const d = await data(), s = await getSession();
  const open = await findOpenGroups(d.groups);
  const id = pickCurrent(open, s.active, d.groups, t.windowId);
  if (!id) return;
  await chrome.tabs.group({ groupId: open[id].groupId, tabIds: [tabId] });
  scheduleSave();
}

// ---- Coloured tab icons (only when turned on) ----
const painted = new Map();
async function paintIcon(tab) {
  if (!/^https?:/.test(tab.url || '') || tab.groupId === -1) return;
  const d = await data();
  if (!d.settings.colorIcons || !(await chrome.permissions.contains({ origins: ['https://*/*', 'http://*/*'] }))) return;
  const s = await getSession();
  const group = d.groups.find(v => v.id === s.groupMap[tab.groupId]);
  if (!group) return;
  const key = tab.url + group.color, g = painted.get(tab.id);
  const n = g?.key === key ? g.n + 1 : 1;
  if (n > 4) return; // some sites keep restoring their own icon
  painted.set(tab.id, { key, n });
  const canvas = new OffscreenCanvas(64, 64), c = canvas.getContext('2d');
  c.fillStyle = group.color;
  c.beginPath(); c.roundRect(0, 0, 64, 64, 14); c.fill();
  let image = null;
  if (/^https?:/.test(tab.favIconUrl || '')) {
    image = await fetch(tab.favIconUrl).then(r => r.ok ? r.blob() : null).then(b => b && createImageBitmap(b)).catch(() => null);
  }
  if (image) {
    c.fillStyle = '#fff'; c.beginPath(); c.roundRect(11, 11, 42, 42, 7); c.fill();
    c.drawImage(image, 15, 15, 34, 34);
  } else {
    c.fillStyle = isLight(group.color) ? '#111' : '#fff';
    c.font = 'bold 42px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(group.name[0], 32, 35);
  }
  const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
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
function isLight(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 150;
}

// ---- Chrome events ----
chrome.tabs.onCreated.addListener(t => {
  setTimeout(() => enqueue(() => addNewTab(t.id)), 250);
  scheduleSave();
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url || change.title || change.groupId !== undefined || change.status === 'complete') scheduleSave();
  if (change.status === 'complete' || (change.favIconUrl && !change.favIconUrl.startsWith('data:'))) paintIcon(tab).catch(() => {});
});
chrome.tabs.onRemoved.addListener((id, i) => {
  painted.delete(id); closingTabs.delete(id);
  if (i.isWindowClosing) { session.set({ closingWindows: { [i.windowId]: Date.now() + 3000 } }); return; }
  enqueue(async () => {
    const s = await getSession(), x = s.info[id];
    if (x) { await addRecent(x.group, x); }
  });
  scheduleSave();
});
chrome.tabs.onMoved.addListener(() => scheduleSave());
chrome.tabs.onAttached.addListener(() => scheduleSave());
chrome.tabs.onReplaced.addListener(() => scheduleSave());
chrome.tabs.onActivated.addListener(({ tabId }) => {
  enqueue(async () => {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t || t.groupId === -1) return;
    const s = await getSession(), id = s.groupMap[t.groupId];
    if (id && id !== s.active) {
      const d = await data();
      // Glancing at a group that can stay open does not change the current group.
      const staysOpen = d.groups.find(v => v.id === id)?.keepOpen;
      const open = await findOpenGroups(d.groups);
      if (!staysOpen || !d.groups.some(v => !v.keepOpen && open[v.id])) await session.set({ active: id });
    }
  });
  scheduleSave();
});
chrome.tabGroups.onCreated.addListener(() => scheduleSave());
chrome.tabGroups.onUpdated.addListener(() => scheduleSave());
chrome.tabGroups.onRemoved.addListener(() => scheduleSave());
async function setButtonTitle() { await chrome.action.setTitle({ title: TEXTS[pickLanguage((await data()).settings)].action }); }
enqueue(setButtonTitle);
chrome.runtime.onInstalled.addListener(() => enqueue(data));
chrome.runtime.onStartup.addListener(() => scheduleSave(3000));
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ---- Requests from the side panel ----
async function getState() {
  const d = await data(), s = await getSession(), open = await findOpenGroups(d.groups);
  const allTabs = await chrome.tabs.query({ windowType: 'normal' });
  const groups = [];
  for (const v of d.groups) {
    let tabs = d.saved[v.id] || [];
    if (open[v.id]) {
      tabs = allTabs.filter(t => t.groupId === open[v.id].groupId && !closingTabs.has(t.id)).sort((a, b) => a.index - b.index)
        .map(t => ({ tabId: t.id, url: s.info[t.id]?.url || t.url, title: s.info[t.id]?.title || t.title || TEXTS[pickLanguage(d.settings)].newTab, active: t.active }));
    }
    groups.push({ ...v, open: !!open[v.id], tabs, recent: d.recent[v.id] || [] });
  }
  const collapsedGroups = {};
  for (const g of await normalTabGroups()) collapsedGroups[g.id] = g.collapsed;
  const normal = {
    open: allTabs.filter(t => isLoose(t) || collapsedGroups[t.groupId] === false).length,
    hidden: allTabs.filter(t => collapsedGroups[t.groupId]).length
  };
  return { groups, current: pickCurrent(open, s.active, d.groups), normal, settings: d.settings, lang: pickLanguage(d.settings) };
}

async function move({ from, to, tabId, index }) {
  if (from === to) return;
  const d = await data(), open = await findOpenGroups(d.groups);
  let x;
  if (tabId) {
    const t = await chrome.tabs.get(tabId);
    if (open[to]) { await chrome.tabs.group({ groupId: open[to].groupId, tabIds: [tabId] }); await save(); return; }
    const s = await getSession();
    x = { url: s.info[tabId]?.url || t.url, title: s.info[tabId]?.title || t.title };
    d.saved[to] = [...(d.saved[to] || []), x];
    await local.set({ saved: d.saved });
    delete s.info[tabId]; await session.set({ info: s.info });
    await closeTab(t);
  } else {
    [x] = (d.saved[from] || []).splice(index, 1);
    if (!x) return;
    if (open[to]) {
      await local.set({ saved: d.saved });
      const t = await chrome.tabs.create({ windowId: open[to].windowId, url: x.url, active: false });
      await chrome.tabs.group({ groupId: open[to].groupId, tabIds: [t.id] });
    } else {
      d.saved[to] = [...(d.saved[to] || []), { url: x.url, title: x.title }];
      await local.set({ saved: d.saved });
    }
  }
  await save();
}

// ---- Export and import ----
async function exportData() {
  await save(); // include the current tabs of open groups
  const d = await data();
  return { app: 'my-tab-groups', version: 1, exported: new Date().toISOString(), lang: pickLanguage(d.settings), groups: d.groups, saved: d.saved, recent: d.recent };
}

// Adds the groups and tabs from an export. Nothing is deleted. The file may come from anywhere, so every field is checked.
async function importData(file) {
  if (file?.app !== 'my-tab-groups' || !Array.isArray(file.groups)) return false;
  for (const id of Object.keys(await findOpenGroups((await data()).groups))) await park(id);
  const d = await data(), done = { groups: 0, tabs: 0 };
  const tabsOf = (lists, id) => (Array.isArray(lists?.[id]) ? lists[id] : [])
    .filter(t => typeof t?.url === 'string' && canRestore(t.url)).map(t => ({ url: t.url, title: String(t.title || t.url).slice(0, 500), last: t.last === true || undefined }));
  for (const g of file.groups) {
    const name = String(g?.name || '').trim().slice(0, 30);
    if (!/^[a-z][\w-]{0,40}$/i.test(g?.id) || g.id in {} || !name || NORMAL_TITLES.includes(name)) continue;
    let group = d.groups.find(v => v.id === g.id) || d.groups.find(v => v.name === name);
    if (!group) d.groups.push(group = { id: g.id, name, color: '#6B7280', barColor: 'grey' });
    if (!d.groups.some(v => v !== group && v.name === name)) group.name = name;
    if (/^#[0-9A-F]{6}$/i.test(g.color)) group.color = g.color;
    if (Object.hasOwn(TEXTS.en.colors, g.barColor)) group.barColor = g.barColor;
    for (const k of ['keepOpen', 'onTop']) if (g[k] === true) group[k] = true; else delete group[k];
    const list = d.saved[group.id] = d.saved[group.id] || [], hadLast = list.some(x => x.last);
    for (const t of tabsOf(file.saved, g.id)) {
      if (list.some(x => x.url === t.url)) continue;
      if (hadLast) delete t.last;
      list.push(t); done.tabs++;
    }
    const recent = d.recent[group.id] || [];
    d.recent[group.id] = [...recent, ...tabsOf(file.recent, g.id).filter(t => !recent.some(x => x.url === t.url)).map(({ url, title }) => ({ url, title }))].slice(0, MAX_RECENT);
    done.groups++;
  }
  if (Object.hasOwn(TEXTS, file.lang)) d.settings.lang = file.lang;
  await local.set({ groups: d.groups, saved: d.saved, recent: d.recent, settings: d.settings });
  await setButtonTitle();
  notifyPanel();
  return done;
}

const ACTIONS = {
  exportData,
  importData: m => importData(m.file),
  getState,
  open: m => openGroup(m.group, m.index),
  park: m => park(m.group),
  // Back to normal Chrome: all groups saved and closed, normal tabs visible again.
  normal: async () => {
    await showNormal();
    const d = await data();
    for (const id of Object.keys(await findOpenGroups(d.groups))) await park(id);
    await session.set({ active: null });
  },
  hideNormal,
  showNormal,
  move,
  show: async m => {
    const t = await chrome.tabs.update(m.tabId, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
  },
  close: async m => {
    if (m.tabId) {
      const t = await chrome.tabs.get(m.tabId);
      await closeTab(t); // onRemoved adds it to recently closed
    } else {
      const d = await data();
      const [x] = (d.saved[m.group] || []).splice(m.index, 1);
      await local.set({ saved: d.saved });
      await addRecent(m.group, x);
    }
    notifyPanel();
  },
  restore: async m => {
    const d = await data(), open = await findOpenGroups(d.groups);
    const x = d.recent[m.group]?.find(r => r.url === m.url);
    if (!x) return;
    d.recent[m.group] = d.recent[m.group].filter(r => r !== x);
    if (open[m.group]) {
      const t = await chrome.tabs.create({ windowId: open[m.group].windowId, url: x.url, active: true });
      await chrome.tabs.group({ groupId: open[m.group].groupId, tabIds: [t.id] });
    } else d.saved[m.group] = [...(d.saved[m.group] || []), x];
    await local.set({ recent: d.recent, saved: d.saved });
    await save();
  },
  forget: async m => {
    const { recent } = await data();
    recent[m.group] = (recent[m.group] || []).filter(r => r.url !== m.url);
    await local.set({ recent });
    notifyPanel();
  },
  // Change one group. Returns false if the name is already taken.
  updateGroup: async m => {
    const d = await data(), v = d.groups.find(v => v.id === m.group);
    if (!v) return false;
    if (m.fields.name !== undefined && (!m.fields.name || NORMAL_TITLES.includes(m.fields.name) || d.groups.some(x => x !== v && x.name === m.fields.name))) return false;
    const open = await findOpenGroups(d.groups); // look up first, because this may rely on the old name
    Object.assign(v, m.fields);
    for (const k of ['keepOpen', 'onTop']) if (!v[k]) delete v[k];
    await local.set({ groups: d.groups });
    if (open[v.id]) await chrome.tabGroups.update(open[v.id].groupId, { title: v.name, color: v.barColor });
    painted.clear();
    notifyPanel();
    return true;
  },
  // Other language: default names are translated, custom names stay as they are.
  setLanguage: async m => {
    if (!TEXTS[m.lang]) return;
    const d = await data(), old = pickLanguage(d.settings), open = await findOpenGroups(d.groups);
    for (const v of d.groups) {
      const name = defaultName(v.id, m.lang);
      if (!name || v.name !== defaultName(v.id, old) || d.groups.some(x => x !== v && x.name === name)) continue;
      v.name = name;
    }
    await local.set({ groups: d.groups, settings: { ...d.settings, lang: m.lang } });
    for (const v of d.groups) if (open[v.id]) await chrome.tabGroups.update(open[v.id].groupId, { title: v.name });
    for (const g of await normalTabGroups()) await chrome.tabGroups.update(g.id, { title: TEXTS[m.lang].normalTabs });
    await setButtonTitle();
    notifyPanel();
  },
  setGroups: async m => {
    const d = await data();
    const open = await findOpenGroups(d.groups);
    await local.set({ groups: m.groups });
    for (const v of m.groups) if (open[v.id]) await chrome.tabGroups.update(open[v.id].groupId, { title: v.name, color: v.barColor });
    painted.clear();
    notifyPanel();
  },
  setColorIcons: async m => {
    const d = await data();
    await local.set({ settings: { ...d.settings, colorIcons: m.on } });
    painted.clear();
    if (m.on) for (const t of await chrome.tabs.query({})) paintIcon(t).catch(() => {});
    notifyPanel();
  }
};
chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !Object.hasOwn(ACTIONS, m?.type)) return;
  enqueue(() => ACTIONS[m.type](m)).then(r => respond({ ok: true, r }), e => respond({ ok: false, error: String(e?.message || e) }));
  return true;
});
