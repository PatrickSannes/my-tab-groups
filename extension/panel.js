import { TEXTS, pickLanguage } from './texts.js';
import { nextColor } from './groups.js';

const app = document.getElementById('app');
let T = TEXTS[pickLanguage()]; // texts in the chosen language
let state = null, screen = 'groups', busy = false, error = '';
const expanded = new Set(), recentOpen = new Set();
let collapsed = new Set(); // open groups whose page list is collapsed; saved between sessions

async function send(type, m = {}) {
  const a = await chrome.runtime.sendMessage({ type, ...m });
  if (!a?.ok) throw new Error(a?.error || T.noAnswer);
  return a.r;
}
async function run(type, m) {
  if (busy) return;
  busy = true; error = '';
  try { return await send(type, m); }
  catch (e) { error = T.failed + e.message; }
  finally { busy = false; await load(); }
}
async function load() {
  try { state = await send('getState'); T = TEXTS[state.lang]; document.documentElement.lang = state.lang; document.title = T.app; } catch (e) { error = T.failed + e.message; }
  render();
}

// Close the side panel after a while without activity. Not in settings, where a colour picker may be open.
const IDLE_MS = 15000;
let idleTimer;
function resetIdleTimer() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (screen === 'settings' || busy) resetIdleTimer(); else window.close(); }, IDLE_MS);
}
for (const e of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'scroll', 'input']) addEventListener(e, resetIdleTimer, { capture: true, passive: true });
resetIdleTimer();

// Small helper: everything is inserted as text, never as HTML, because titles come from websites.
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'color') { e.style.setProperty('--group', v); e.style.setProperty('--on-group', textColorOn(v)); e.style.setProperty('--on-button', textColorOn(textColorOn(v))); }
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  return e;
}
function textColorOn(hex) {
  const f = i => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
  const L = .2126 * f(1) + .7152 * f(3) + .0722 * f(5);
  return 1.05 / (L + .05) >= (L + .05) / .054 ? '#ffffff' : '#111111';
}
function icon(path, t = 16) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', width: t, height: t, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', path); s.append(p);
  return s;
}
const ARROW = 'M6 3l5 5-5 5', CROSS = 'M4 4l8 8M12 4l-8 8', MOVE = 'M2 5h11M10 2l3 3-3 3M14 11H3M6 8l-3 3 3 3';
function site(url) { try { return new URL(url).hostname.replace(/^www\./, '') || T.file; } catch { return ''; } }

function tabList(v, extra = '') {
  if (!v.tabs.length) return el('p', { class: 'empty' }, T.noTabs);
  return el('ul', { class: 'tabs ' + extra, color: v.color }, v.tabs.map((t, i) => el('li', { class: t.active ? 'active' : undefined },
    el('button', { class: 'tab', title: t.title, onclick: () => t.tabId ? run('show', { tabId: t.tabId }) : run('open', { group: v.id, index: i }) },
      el('b', {}, t.title || t.url), el('small', {}, site(t.url))),
    el('span', { class: 'mini', title: T.otherGroup }, icon(MOVE),
      el('select', { 'aria-label': T.move(t.title), onchange: e => run('move', { from: v.id, to: e.target.value, tabId: t.tabId, index: i }) },
        el('option', { value: '' }, T.moveTo), state.groups.filter(x => x.id !== v.id).map(x => el('option', { value: x.id }, x.name)))),
    el('button', { class: 'mini', 'aria-label': T.close(t.title), title: T.closeTab, onclick: () => run('close', { group: v.id, tabId: t.tabId, index: i }) }, icon(CROSS)))));
}
function recentList(v) {
  if (!v.recent.length) return null;
  return el('details', { class: 'recent', open: recentOpen.has(v.id), ontoggle: e => { if (e.target.isConnected) e.target.open ? recentOpen.add(v.id) : recentOpen.delete(v.id); } }, el('summary', {}, T.recentlyClosed(v.recent.length)),
    el('ul', { class: 'tabs' }, v.recent.map(t => el('li', {},
      el('button', { class: 'tab', title: T.restore, onclick: () => run('restore', { group: v.id, url: t.url }) }, el('b', {}, t.title || t.url), el('small', {}, T.clickToRestore)),
      el('button', { class: 'mini', 'aria-label': T.forget(t.title || t.url), title: T.removeFromList, onclick: () => run('forget', { group: v.id, url: t.url }) }, icon(CROSS))))));
}

// An open group: a coloured card with its pages below.
function openCard(v, newTabsHere) {
  const isCollapsed = collapsed.has(v.id);
  return [
    el('section', { class: 'current-group', color: v.color },
      el('div', { class: 'title' }, el('h1', {}, v.name),
        el('button', { class: 'fold', 'aria-expanded': String(!isCollapsed), 'aria-label': isCollapsed ? T.showPagesOf(v.name) : T.collapsePagesOf(v.name), title: isCollapsed ? T.showPages : T.collapsePages, onclick: () => {
          isCollapsed ? collapsed.delete(v.id) : collapsed.add(v.id);
          chrome.storage.local.set({ collapsed: [...collapsed] }); render();
        } }, icon(ARROW, 18))),
      el('div', { class: 'row' },
        el('span', {}, T.tabsOpen(v.tabs.length), newTabsHere && el('small', {}, T.newTabsHere)),
        el('button', { 'aria-label': T.parkGroup(v.name), onclick: () => run('park', { group: v.id }) }, T.park))),
    !isCollapsed && el('div', { class: 'current-tabs' }, tabList(v), recentList(v))
  ];
}
// A parked group: one row that can be expanded.
function parkedRow(v) {
  const isExpanded = expanded.has(v.id);
  return el('section', { class: 'group', color: v.color },
    el('div', { class: 'head' },
      el('button', { class: 'main', onclick: () => run('open', { group: v.id }) },
        el('span', { class: 'count' }, String(v.tabs.length)), el('span', { class: 'name' }, v.name),
        el('span', { class: 'action' }, T.open)),
      el('button', { class: 'expand', 'aria-expanded': String(isExpanded), 'aria-label': T.viewTabsOf(v.name), title: T.viewTabs,
        onclick: () => { isExpanded ? expanded.delete(v.id) : expanded.add(v.id); render(); } }, icon(ARROW))),
    isExpanded && tabList(v), isExpanded && recentList(v));
}

function groupsScreen() {
  const open = state.groups.filter(v => v.open), n = state.normal;
  const card = v => openCard(v, open.length > 1 && v.id === state.current);
  const rest = state.groups.filter(v => !v.open && !v.onTop);
  return [
    // At the top: everything for normal tabs.
    open.length
      ? el('button', { class: 'button', title: T.toNormalHint, onclick: () => run('normal') }, T.toNormal)
      : el('section', { class: 'current-group none' }, el('h1', {}, T.normal), el('p', {}, T.normalHint)),
    n.open > 0 && el('button', { class: 'button', title: T.hideNormalHint, onclick: () => run('hideNormal') }, T.hideNormal(n.open)),
    n.hidden > 0 && el('button', { class: 'button', title: T.showNormalHint, onclick: () => run('showNormal') }, T.showNormal(n.hidden)),
    // Then the groups with onTop, open or parked, followed by the other open groups.
    state.groups.filter(v => v.onTop).map(v => v.open ? card(v) : parkedRow(v)),
    open.filter(v => !v.onTop).sort((a, b) => (b.id === state.current) - (a.id === state.current)).map(card),
    rest.length > 0 && el('h2', {}, open.length ? T.otherGroups : T.groups),
    el('div', { class: 'groups' }, rest.map(parkedRow)),
    el('button', { class: 'button', onclick: () => { screen = 'settings'; render(); scrollTo(0, 0); } }, T.edit)
  ].flat(2).filter(Boolean);
}

// ---- Settings: every change is saved immediately, without redrawing the screen ----
let pending = null, pendingTimer;
function saveSoon(fn) { clearTimeout(pendingTimer); pending = fn; pendingTimer = setTimeout(flush, 250); }
function flush() { clearTimeout(pendingTimer); const fn = pending; pending = null; return fn?.(); }
addEventListener('pagehide', flush);

function groupSettings(v, i, groups) {
  const notice = el('p', { class: 'field-error wide', role: 'alert', hidden: true });
  const showNotice = text => { notice.textContent = text || ''; notice.hidden = !text; };
  const updateGroup = fields => send('updateGroup', { group: v.id, fields }).then(accepted => { if (accepted) Object.assign(v, fields); return accepted; }, e => { showNotice(T.failed + e.message); return true; });
  const hex = el('input', { type: 'text', value: v.color, maxlength: 7, spellcheck: 'false', 'aria-label': T.hexCode(v.name), onchange: e => {
    const h = e.target.value.trim().replace(/^#?/, '#').toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(h)) return showNotice(T.hexError);
    showNotice(); hex.value = color.value = h; updateGroup({ color: h });
  } });
  const color = el('input', { type: 'color', value: v.color, title: T.chooseColor, 'aria-label': T.colorPicker(v.name), oninput: e => { hex.value = e.target.value.toUpperCase(); }, onchange: e => { showNotice(); updateGroup({ color: e.target.value.toUpperCase() }); } });
  const barSelect = el('select', { 'aria-label': T.tabBarColor(v.name), onchange: e => updateGroup({ barColor: e.target.value }) },
    Object.entries(T.colors).map(([k, n]) => el('option', { value: k }, n)));
  barSelect.value = v.barColor;
  const inUse = state.groups[i].tabs.length || state.groups[i].open;
  const deleteButton = !inUse && v.id !== 'general' && el('button', { class: 'button wide', onclick: () => { flush(); groups.splice(i, 1); run('setGroups', { groups }); } }, T.deleteGroup(v.name));
  // Saves while typing, so a name is not lost when the side panel closes.
  const saveName = async finished => {
    const n = name.value.trim();
    if (n === v.name) return showNotice();
    const accepted = n && await updateGroup({ name: n });
    if (accepted) { showNotice(); if (deleteButton) deleteButton.textContent = T.deleteGroup(n); }
    else if (finished) { showNotice(n ? T.nameTaken : T.nameEmpty); if (v.name !== original) await updateGroup({ name: original }); } // do not leave a half-typed name
    if (finished) original = v.name;
  };
  let original = v.name;
  const name = el('input', { type: 'text', value: v.name, class: 'wide', maxlength: 30, 'aria-label': T.groupName, oninput: () => saveSoon(() => saveName(false)), onchange: () => { pending = null; saveName(true); } });
  return el('section', { class: 'settings' }, color, name, hex, barSelect, notice,
    ['keepOpen', 'onTop'].map(k => el('label', { class: 'option wide' },
      el('input', { type: 'checkbox', checked: !!v[k], 'aria-label': `${v.name}: ${T[k].toLowerCase()}`, onchange: e => updateGroup({ [k]: e.target.checked }) }), T[k])),
    deleteButton);
}

// ---- Export and import ----
let backupNote = '';
async function exportFile() {
  await flush();
  const file = await run('exportData');
  if (!file) return;
  const now = new Date(), day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
  el('a', { href: url, download: `my-tab-groups-${day}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function importFile(file) {
  if (!file) return;
  await flush();
  const content = await file.text().then(JSON.parse).catch(() => null);
  const done = await run('importData', { file: content });
  if (error) return;
  backupNote = done ? T.importDone(done.groups, done.tabs) : T.importError;
  render();
}
function backupSection() {
  const picker = el('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': T.importFile, onchange: e => importFile(e.target.files[0]) });
  return el('section', { class: 'notice' }, el('b', {}, T.backup), el('p', { class: 'muted' }, T.backupHint),
    el('div', { class: 'buttons' }, el('button', { class: 'button', onclick: exportFile }, T.exportFile), el('button', { class: 'button', onclick: () => picker.click() }, T.importFile)), picker,
    backupNote && el('p', { role: 'status' }, backupNote));
}

function settingsScreen() {
  const groups = state.groups.map(({ id, name, color, barColor, keepOpen, onTop }) => ({ id, name, color, barColor, ...(keepOpen && { keepOpen }), ...(onTop && { onTop }) }));
  const langSelect = el('select', { onchange: async e => { const t = e.target.value; await flush(); run('setLanguage', { lang: t }); } },
    el('option', { value: 'en' }, 'English'), el('option', { value: 'nl' }, 'Nederlands'));
  langSelect.value = state.lang;
  return [
    el('h1', {}, T.settingsTitle),
    el('label', { class: 'language' }, el('span', {}, 'Language / Taal'), langSelect),
    el('p', { class: 'muted' }, T.settingsColorHint),
    el('p', { class: 'muted' }, T.settingsOptionsHint),
    ...groups.map((v, i) => groupSettings(v, i, groups)),
    el('button', { class: 'button', onclick: async () => {
      await flush();
      let n = 1; while (groups.some(x => x.name === T.newGroup(n))) n++;
      groups.push({ id: 'group' + Date.now(), name: T.newGroup(n), ...nextColor(groups) }); run('setGroups', { groups });
    } }, T.addGroup),
    el('section', { class: 'notice' }, el('label', { class: 'switch' },
      el('input', { type: 'checkbox', checked: !!state.settings.colorIcons, onchange: async e => {
        const on = e.target.checked;
        const allowed = !on || await chrome.permissions.request({ origins: ['https://*/*', 'http://*/*'] }).catch(() => false);
        await run('setColorIcons', { on: on && allowed });
      } }),
      el('span', {}, el('b', {}, T.colorIcons), el('br'), el('span', { class: 'muted' }, T.colorIconsHint)))),
    backupSection(),
    el('div', { class: 'footer' }, el('button', { class: 'button primary', onclick: async () => { await flush(); backupNote = ''; screen = 'groups'; await load(); scrollTo(0, 0); } }, T.done))
  ];
}

function render() {
  if (!state) { if (error) app.replaceChildren(el('p', { class: 'error', role: 'alert' }, error)); return; }
  const y = scrollY;
  const content = { groups: groupsScreen, settings: settingsScreen }[screen]();
  app.replaceChildren(...(error ? [el('p', { class: 'error', role: 'alert' }, error)] : []), ...content);
  scrollTo(0, y);
}

let refreshTimer;
chrome.runtime.onMessage.addListener(m => {
  if (m?.type !== 'refresh' || busy || screen === 'settings') return; // do not interrupt an open colour picker
  // Do not redraw while a dropdown or text field is in use.
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(function attempt() {
    if (/^(SELECT|INPUT)$/.test(document.activeElement?.tagName) && document.hasFocus()) { refreshTimer = setTimeout(attempt, 1000); return; }
    load();
  }, 150);
});
chrome.storage.local.get({ collapsed: [] }).then(d => { collapsed = new Set(d.collapsed); }).catch(() => {}).then(load);
