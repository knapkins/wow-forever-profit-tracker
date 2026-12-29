import { PROFESSIONS, SUSPECT, buildRows, clock, parsePrices, sortRows, splitMoney, splitPinned, withPrices } from './calc.js?v=24';

const AHLEDGER = 'https://api.ahledger.com/v1';
const API = `${AHLEDGER}/crafting/forever.pvp.alliance.us?all=1&limit=3000`;
const PRICES = `${AHLEDGER}/pricetable/forever.pvp.alliance.us`;
const ICONS = 'https://render.worldofwarcraft.com/forever-us/icons/56/';
const PAGE_SIZE = 50;
const REFRESH_MS = 10 * 60 * 1000;

const COLUMNS = [
  { key: 'name', label: 'Item' },
  { key: 'ah', label: 'Auction price', tip: 'Going rate for one on the auction house' },
  { key: 'cost', label: 'Cost to craft', tip: 'All reagents for one craft' },
  { key: 'vendor', label: 'Vendor price', tip: 'What a vendor pays for one' },
  { key: 'profit', label: 'Profit', tip: 'Per craft: auction house or vendor, whichever pays more' },
  { key: 'margin', label: 'Margin', tip: 'Profit as a share of the cost to craft' },
  { key: 'sold', label: 'Sold / day', tip: 'Estimated units sold a day in this market' },
  { key: 'listed', label: 'Listed', tip: 'Units on the auction house at the last scan' },
  { key: 'market', label: 'Market / day', tip: 'Auction price times units sold a day' },
];
const PROFESSION_ICONS = {
  '': 'inv_misc_note_01', Alchemy: 'trade_alchemy', Blacksmithing: 'trade_blacksmithing',
  Cooking: 'inv_misc_food_15', Enchanting: 'trade_engraving', Engineering: 'trade_engineering', 'First Aid': 'spell_holy_sealofsacrifice',
  Leatherworking: 'inv_misc_armorkit_17', Tailoring: 'trade_tailoring',
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const FIELDS = ['search', 'pg', 'ps', 'pc', 'cg', 'cs', 'cc', 'minMargin', 'maxMargin', 'minSold', 'minListed', 'maxSkill', 'cut'];
const CHECKS = ['hideCooldowns', 'showUnpriced', 'showVendor', 'manual'];

let data, feed, tooltips, rows = [], shown = [], pinned = [];
let profession = '', sort = { key: 'profit', dir: 'desc' }, page = 0, openKey = null;

/* ---------- pinned items, remembered in this browser ---------- */
const PINS = 'pinned';
let pins = new Set();
try { pins = new Set(JSON.parse(localStorage.getItem(PINS)) ?? []); } catch { /* start with none */ }
function togglePin(key) {
  if (!pins.delete(key)) pins.add(key);
  try { localStorage.setItem(PINS, JSON.stringify([...pins])); } catch { /* they last until the page closes */ }
}

/* ---------- manual prices: copper for one, by item id, remembered in this browser ---------- */
const MANUAL = 'manualPrices';
let manual = {}, editing = null, drawing = false; // editing is the id of the item whose price is being typed
try { manual = JSON.parse(localStorage.getItem(MANUAL)) ?? {}; } catch { /* start with none */ }
function saveManual() {
  try { localStorage.setItem(MANUAL, JSON.stringify(manual)); } catch { /* they last until the page closes */ }
}

/* ---------- formatting ---------- */
const NONE = '<span class="none">—</span>';
function cash(copper, cls = '') {
  if (copper === null) return NONE;
  const { neg, g, s, c } = splitMoney(copper);
  const parts = [];
  if (g) parts.push(`<b>${g.toLocaleString('en-US')}<i class="coin g" title="gold"></i></b>`);
  if (s && g < 10000) parts.push(`<b>${s}<i class="coin s" title="silver"></i></b>`);
  if ((c && g < 100) || !parts.length) parts.push(`<b>${c}<i class="coin c" title="copper"></i></b>`);
  return `<span class="cash ${cls}">${neg ? '−' : ''}${parts.join('')}</span>`;
}
const num = (n, digits = 1) => n === null ? NONE : n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 0 : digits });
const percent = (n) => n === null ? NONE : `<span class="${tone(n)}">${n < 0 ? '−' : ''}${num(Math.abs(n))}%</span>`;
const tone = (n) => n > 0 ? 'good' : n < 0 ? 'bad' : '';
const iconUrl = (name) => ICONS + (name || 'inv_misc_questionmark') + '.jpg';
const icon = (name, cls = '') => `<img class="${cls}" src="${esc(iconUrl(name))}" alt="" loading="lazy">`;
const cooldown = (h) => h >= 48 ? `${Math.round(h / 24)} day cooldown` : `${h} hour cooldown`;

/* ---------- filters and URL state ---------- */
const value = (id) => $(id).value.trim() === '' || !Number.isFinite(+$(id).value) ? null : +$(id).value;
/** Copper from three coin boxes, or null when all are empty. */
function money(...ids) {
  const [g, s, c] = ids.map(value);
  return g === null && s === null && c === null ? null : g * 10000 + s * 100 + c;
}
function filters() {
  return {
    profession,
    search: $('search').value,
    minProfit: money('pg', 'ps', 'pc'),
    maxCost: money('cg', 'cs', 'cc'),
    minMargin: value('minMargin'),
    maxMargin: value('maxMargin'),
    minSold: value('minSold'),
    minListed: value('minListed'),
    maxSkill: value('maxSkill'),
    hideCooldowns: $('hideCooldowns').checked,
    showUnpriced: $('showUnpriced').checked,
  };
}
function saveState() {
  const p = new URLSearchParams();
  if (profession) p.set('profession', profession);
  for (const id of FIELDS) if ($(id).value && !(id === 'cut' && $(id).value === '0.05')) p.set(id, $(id).value);
  for (const id of CHECKS) if ($(id).checked) p.set(id, '1');
  if (sort.key !== 'profit' || sort.dir !== 'desc') p.set('sort', `${sort.key}.${sort.dir}`);
  history.replaceState(null, '', p.size ? `?${p}` : location.pathname);
}
function loadState() {
  const p = new URLSearchParams(location.search);
  if (PROFESSIONS.includes(p.get('profession'))) profession = p.get('profession');
  for (const id of FIELDS) if (p.has(id)) $(id).value = p.get(id);
  if (!$('cut').value) $('cut').value = '0.05';
  for (const id of CHECKS) $(id).checked = p.get(id) === '1';
  const [key, dir] = (p.get('sort') ?? '').split('.');
  if (COLUMNS.some((c) => c.key === key)) sort = { key, dir: dir === 'asc' ? 'asc' : 'desc' };
}

/* ---------- rendering ---------- */
const columns = () => COLUMNS.filter((c) => c.key !== 'vendor' || $('showVendor').checked);
function renderHead() {
  $('head').innerHTML = columns().map((c) => {
    const state = sort.key === c.key ? ` aria-sort="${sort.dir}ending"` : '';
    return `<th scope="col"${state}><button type="button" data-sort="${c.key}" title="${c.tip ?? ''}">${c.label}</button></th>`;
  }).join('');
}
function renderProfessions() {
  $('professions').innerHTML = ['', ...PROFESSIONS].map((p) =>
    `<button type="button" data-prof="${p}" aria-pressed="${p === profession}">${icon(PROFESSION_ICONS[p])}${p || 'All professions'}</button>`).join('');
}
const warn = (on, text) => on ? `<i class="warn" role="img" aria-label="${text}" title="${text}"></i>` : '';
const vendorCash = (r) => r.vendorUnknown ? '<span class="none" title="Not known yet. Open the item to look it up.">?</span>' : cash(r.vendor);
/** A price in the opened recipe. With manual pricing on it can be clicked and typed over, always as the price of one. */
function priceHtml(id, name, price, qty, isManual) {
  const shown = cash(price === null ? null : price * qty, isManual ? 'mine' : '');
  if (!$('manual').checked) return shown;
  if (editing !== id) return `<button type="button" class="price" data-price="${id}" title="Type your own price" aria-label="Change the price of ${esc(name)}">${shown}</button>`;
  const { g = '', s = '', c = '' } = price === null ? {} : splitMoney(price);
  const box = (coin, label, v) => `<input type="number" min="0" inputmode="numeric" aria-label="${label}" value="${v}"><i class="coin ${coin}"></i>`;
  return `<span class="edit" title="Enter saves, Escape cancels. Leave it empty to use AHledger’s price.">${box('g', 'Gold', g || '')}${box('s', 'Silver', s || '')}${box('c', 'Copper', g || s ? c || '' : c)}${qty > 1 ? 'each' : ''}</span>`;
}
function rowHtml(r) {
  const isPinned = pins.has(r.key);
  const open = r.key === openKey;
  const craft = `${r.profession}${r.skill ? ` ${r.skill}` : ''}${r.seconds ? ` | ${clock(r.seconds)}` : ''}`;
  const sub = [r.yieldQty > 1 && `makes ${r.yieldQty}`, r.cooldownHours && cooldown(r.cooldownHours)].filter(Boolean).join(' · ');
  const via = r.sellTo ? `<span class="via">${r.sellTo === 'ah' ? 'auction house' : 'vendor'}</span>` : '';
  return `<tr class="row ${esc(r.quality)}${open ? ' open' : ''}${isPinned ? ' pinned' : ''}" data-key="${esc(r.key)}">
    <td><div class="item">${icon(r.icon, 'icon')}<span><span class="name"><button type="button" class="q" aria-expanded="${open}">${esc(r.name)}</button><button type="button" class="pin" aria-pressed="${isPinned}" aria-label="Pin ${esc(r.name)}" title="${isPinned ? 'Unpin' : 'Pin to top'}"></button></span><small><span class="craft">${esc(craft)}</span>${esc(sub && ` · ${sub}`)}</small></span></div></td>
    <td>${warn(r.ahSuspect, `Over ${SUSPECT} times its usual price`)}${cash(r.ah, r.ahManual ? 'mine' : '')}</td><td>${warn(r.costSuspect, `A reagent is over ${SUSPECT} times its usual price`)}${cash(r.cost, r.costManual ? 'mine' : '')}</td>${$('showVendor').checked ? `<td>${vendorCash(r)}</td>` : ''}
    <td>${cash(r.profit, tone(r.profit))}${via}</td><td>${percent(r.margin)}</td>
    <td>${num(r.sold)}</td><td>${num(r.listed)}</td><td>${cash(r.market)}</td></tr>${open ? detailHtml(r) : ''}`;
}
function detailHtml(r) {
  const reagents = r.reagents.map((x) => {
    const from = x.from === 'manual' ? 'your price' : x.from === 'vendor' ? 'from a vendor' : x.from === 'ah' ? 'auction house' : 'no price';
    return `<li>${icon(data.items[x.id]?.[1])}<span>${x.qty} × ${esc(x.name)}</span>
      ${priceHtml(x.id, x.name, x.price, x.qty, x.from === 'manual')}<span class="from">${from}</span>${x.suspect ? `<span class="odd">${warn(true, 'Unusual price')}usually ${cash(x.usual * x.qty)}</span>` : ''}</li>`;
  }).join('');
  const thin = !r.ahManual && r.ah !== null && r.listed !== null && r.listed < 10
    ? '<p class="from">Few are listed, so this auction price is a rough guide.</p>' : '';
  const odd = r.ahSuspect || r.costSuspect
    ? `<p class="odd">${warn(true, 'Unusual price')}${r.ahSuspect ? `The auction price is usually about ${cash(r.usual)}.` : 'A reagent costs far more than usual.'} The last scan may have missed cheaper listings, so check in game.</p>` : '';
  return `<tr class="detail ${esc(r.quality)}"><td colspan="${columns().length}"><div class="recipe">
    <div><h2>Reagents</h2><ul>${reagents}</ul></div>
    <div><h2>Per craft</h2><dl>
      ${$('manual').checked ? `<dt>Auction price${r.yieldQty > 1 ? ' for one' : ''}</dt><dd>${priceHtml(r.itemId, r.name, r.ah, 1, r.ahManual)}</dd>` : ''}
      <dt>Profit at auction</dt><dd>${cash(r.ahProfit, tone(r.ahProfit))}</dd>
      <dt>Profit at vendor</dt><dd>${cash(r.vendorProfit, tone(r.vendorProfit))}</dd>
      <dt>Listed now</dt><dd>${num(r.listed)}</dd></dl>${odd}${thin}
      <p class="links"><a href="${esc(r.url)}" target="_blank" rel="nofollow noopener">Price history on AHledger</a>
      <a href="https://www.wowhead.com/forever/item=${r.itemId}" target="_blank" rel="noopener">View item on Wowhead</a></p></div>
    <section class="tipbox">${gameTooltip(r)}</section>
  </div></td></tr>`;
}
function renderRows() {
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  // pinned items head every page
  // a redraw while typing, such as a late tooltip, must not lose what was typed
  const typed = [...document.querySelectorAll('.edit input')].map((i) => i.value);
  const at = [...document.querySelectorAll('.edit input')].indexOf(document.activeElement);
  drawing = true;
  $('rows').innerHTML = [...pinned, ...shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)].map(rowHtml).join('');
  drawing = false;
  const boxes = document.querySelectorAll('.edit input');
  if (typed.length) boxes.forEach((b, i) => { b.value = typed[i]; });
  boxes[at]?.focus();
  $('count').textContent = `${(pinned.length + shown.length).toLocaleString('en-US')} items`;
  $('page').textContent = `Page ${page + 1} of ${pages}`;
  $('prev').disabled = page === 0;
  $('next').disabled = page >= pages - 1;
  $('notice').hidden = shown.length > 0;
  if (!shown.length) $('notice').textContent = `No ${pinned.length ? 'other ' : ''}items match these filters.`;
}
function update({ keepPage = false } = {}) {
  if (sort.key === 'vendor' && !$('showVendor').checked) sort = { key: 'profit', dir: 'desc' }; // can't sort by a hidden column
  $('clearManual').hidden = !$('manual').checked;
  $('clearManual').disabled = !Object.keys(manual).length;
  saveState();
  renderHead();
  if (!feed) return;
  const split = splitPinned(rows, filters(), pins);
  pinned = sortRows(split.pinned, sort.key, sort.dir);
  shown = sortRows(split.rest, sort.key, sort.dir);
  if (!keepPage) { page = 0; $('scroll').scrollTop = 0; }
  $('tooltip').hidden = true;
  renderRows();
}
function rebuild(opts) {
  if (feed) rows = buildRows(feed.recipes, data, +$('cut').value, $('manual').checked ? manual : {});
  update(opts);
}
/** Recalculate after a manual price without moving rows, so the open recipe stays put until the next sort or filter. */
function recalculate() {
  rows = buildRows(feed.recipes, data, +$('cut').value, manual);
  const now = new Map(rows.map((r) => [r.key, r]));
  const fresh = (r) => now.get(r.key) ?? r;
  pinned = pinned.map(fresh);
  shown = shown.map(fresh);
  $('clearManual').disabled = !Object.keys(manual).length;
  renderRows();
}
function startEdit(id) {
  editing = id;
  renderRows();
  const boxes = [...document.querySelectorAll('.edit input')];
  (boxes.find((b) => b.value) ?? boxes[0])?.select();
}
/** Close the price boxes, saving what was typed unless `save` is false. All empty means AHledger's price again. */
function endEdit(save = true) {
  const id = editing;
  const boxes = [...document.querySelectorAll('.edit input')];
  editing = null;
  if (save && boxes.some((b) => b.value !== b.defaultValue)) {
    const [g, s, c] = boxes.map((b) => Math.max(0, Math.round(+b.value || 0)));
    if (boxes.every((b) => b.value === '')) delete manual[id];
    else manual[id] = g * 10000 + s * 100 + c;
    saveManual();
  }
  boxes.forEach((b) => b.parentElement.remove()); // so the redraw does not treat them as still being typed in
  recalculate();
}

/* ---------- loading ---------- */
function renderScan(error = '') {
  if (!feed) { $('scan').textContent = ''; return; }
  const mins = Math.max(0, Math.round((Date.now() - new Date(feed.pricesAsOf)) / 60000));
  const age = mins < 60 ? `${mins} min ago` : mins < 2880 ? `${Math.floor(mins / 60)} hr ago` : `${Math.floor(mins / 1440)} days ago`;
  $('scan').textContent = `Auction house last scanned ${age}.${error}`;
}
async function get(url) {
  const res = await fetch(url).catch(() => {
    throw Object.assign(new Error('Check your connection, then try again.'), { unreachable: url });
  });
  if (!res.ok) throw new Error(res.status === 429 ? 'Too many requests. Wait a minute, then try again.' : `The server answered ${res.status}.`);
  return res;
}
const getJson = async (url) => (await get(url)).json();
/** The full price list, or null so the crafting feed's own prices are used. */
const getPrices = () => get(PRICES).then((res) => res.text()).then(parsePrices).catch(() => null);
/* the browser hides why a request failed, so say what usually blocks it and how to check */
const BLOCKED = `Your browser couldn’t connect to AHledger, the site that supplies them.
  <span class="help">If trying again doesn’t help, open the <a href="${esc(API)}" target="_blank" rel="noopener nofollow">price test page</a>.</span>
  <span class="help"><b>If it shows a page of text,</b> a browser extension such as an ad blocker is probably blocking prices here. Allow this site in it, then reload.</span>
  <span class="help"><b>If it shows an error,</b> your router, internet provider, antivirus or VPN may be blocking it. Allow <b>${new URL(API).host}</b> there, or try another network.</span>`;
let lastLoad = 0;
async function load() {
  $('refresh').disabled = true;
  lastLoad = Date.now();
  try {
    const [items, prices, list] = await Promise.all([data ?? getJson('data/items.json?v=19'), getJson(API), getPrices()]);
    if (!Array.isArray(prices.recipes)) throw new Error('The price data was not in the expected format.');
    data = items;
    const first = !feed;
    feed = withPrices(prices, list);
    rebuild({ keepPage: !first });
    renderScan();
    if (!tooltips) {
      tooltips = await getJson('data/tooltips.json?v=14').catch(() => undefined); // not needed for the list, so it comes last
      delete tip.dataset.key;
      if (openKey) renderRows();
    }
  } catch (err) {
    const why = err.message;
    if (feed) renderScan(` Refresh failed. ${why}`);
    else {
      $('notice').hidden = false;
      $('notice').innerHTML = `Couldn’t load auction prices. ${err.unreachable === API ? BLOCKED : esc(why)}<br><button type="button" class="btn" id="retry">Try again</button>`;
      $('retry').onclick = () => { $('notice').textContent = 'Loading auction prices…'; load(); };
    }
  } finally {
    $('refresh').disabled = false;
  }
}

/** The newest items can be missing from the client export, so ask AHledger when one is opened. */
async function lookUpVendor(row) {
  try {
    const item = await getJson(`${AHLEDGER}/items/${row.itemId}?game=forever`);
    if (item.vendorSell === null || item.vendorSell === undefined) return;
    data.items[row.itemId] = [item.vendorSell, row.icon];
    rebuild({ keepPage: true });
  } catch { /* the price stays "?" and opening the row again retries */ }
}

/* ---------- events ---------- */
$('head').addEventListener('click', (e) => {
  const key = e.target.closest('[data-sort]')?.dataset.sort;
  if (!key) return;
  sort = sort.key === key
    ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
    : { key, dir: key === 'name' ? 'asc' : 'desc' };
  update();
  $('head').querySelector(`[data-sort=${key}]`).focus();
});
$('professions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-prof]');
  if (!b) return;
  profession = b.dataset.prof;
  for (const x of $('professions').children) x.setAttribute('aria-pressed', x === b);
  update();
});
$('filters').addEventListener('submit', (e) => e.preventDefault());
$('filters').addEventListener('input', (e) => (['cut', 'manual'].includes(e.target.id) ? rebuild() : update()));
$('filters').addEventListener('reset', () => setTimeout(rebuild)); // the chosen profession stays
$('clearManual').onclick = () => { manual = {}; editing = null; saveManual(); rebuild({ keepPage: true }); };
$('rows').addEventListener('mousedown', (e) => {
  if (editing !== null && !e.target.closest('.edit')) e.preventDefault(); // the click below saves, once it has landed
});
$('rows').addEventListener('focusout', (e) => {
  if (editing !== null && !drawing && !e.relatedTarget?.closest('.edit') && document.hasFocus()) endEdit();
});
$('rows').addEventListener('keydown', (e) => {
  if (!e.target.closest('.edit')) return;
  const id = editing;
  const focusPrice = () => document.querySelector(`[data-price="${id}"]`)?.focus();
  if (e.key === 'Enter' || e.key === 'Escape') {
    e.preventDefault();
    endEdit(e.key === 'Enter');
    focusPrice();
  } else if (e.key === 'Tab' && !e.shiftKey && !e.target.parentElement.querySelector('input:focus ~ input')) {
    e.preventDefault(); // on from the copper box to the next price
    endEdit();
    const ids = [...document.querySelectorAll('[data-price]')].map((b) => b.dataset.price);
    const next = ids[ids.indexOf(String(id)) + 1];
    if (next) startEdit(+next); else focusPrice();
  }
});
$('rows').addEventListener('click', (e) => {
  if (e.target.closest('.edit, a')) return;
  const price = e.target.closest('[data-price]');
  if (editing !== null) endEdit();
  if (price) { startEdit(+price.dataset.price); return; }
  const tr = e.target.closest('tr.row');
  if (!tr) return;
  const key = tr.dataset.key;
  if (e.target.closest('.pin')) {
    togglePin(key);
    update({ keepPage: true });
    if (!e.detail) $('rows').querySelector(`[data-key="${CSS.escape(key)}"] .pin`)?.focus(); // keyboard users keep their place
    return;
  }
  openKey = openKey === key ? null : key;
  renderRows();
  $('rows').querySelector(`[data-key="${CSS.escape(key)}"] .q`)?.focus({ preventScroll: true });
  const row = openKey && rows.find((r) => r.key === key);
  if (row?.vendorUnknown) lookUpVendor(row);
});
const turn = (by) => { page += by; $('scroll').scrollTop = 0; renderRows(); };
$('prev').onclick = () => turn(-1);
$('next').onclick = () => turn(1);
$('refresh').onclick = load;
document.addEventListener('error', (e) => {
  const fallback = iconUrl('');
  if (e.target.tagName === 'IMG' && e.target.src !== fallback) e.target.src = fallback;
}, true);

/** The item's own tooltip as the game shows it. Lines are [text, classes, right-hand text]. */
function gameTooltip(r) {
  const lines = tooltips?.[r.itemId];
  const body = lines
    ? lines.map(([text, cls = '', right]) => right
      ? `<div><span>${esc(text)}</span><span>${esc(right)}</span></div>`
      : `<p class="${cls}">${esc(text)}</p>`).join('')
    : `<p class="d">${tooltips ? 'The game data has no stats for this item yet.' : 'Loading…'}</p>`;
  return `<strong class="q">${esc(r.name)}</strong>${body}` +
    (r.vendor ? `<p class="sell">Sell Price: ${cash(r.vendor)}</p>` : '');
}

const tip = $('tooltip');
$('rows').addEventListener('mousemove', (e) => {
  const cell = !e.target.closest('.pin') && e.target.closest('tr.row .item');
  const r = cell && rows.find((x) => x.key === cell.closest('tr').dataset.key);
  tip.hidden = !r;
  if (!r) return;
  if (tip.dataset.key !== r.key) {
    tip.dataset.key = r.key;
    tip.className = `tooltip ${r.quality ?? ''}`;
    tip.innerHTML = `<section class="tipbox"><strong>Reagents</strong>` +
      r.reagents.map((x) => `<div><span>${esc(x.name)}</span><span>${x.qty}</span></div>`).join('') +
      `</section><section class="tipbox">${gameTooltip(r)}</section>`;
  }
  tip.classList.remove('wide');
  if (tip.offsetHeight > innerHeight - 16) tip.classList.add('wide'); // long set tooltips on short screens
  // right of the pointer, or left of it when there is no room
  const right = e.clientX + 18;
  tip.style.left = `${right + tip.offsetWidth + 8 <= innerWidth ? right : Math.max(8, e.clientX - 18 - tip.offsetWidth)}px`;
  tip.style.top = `${Math.max(8, Math.min(e.clientY + 14, innerHeight - tip.offsetHeight - 8))}px`;
});
$('rows').addEventListener('mouseleave', () => { tip.hidden = true; });

setInterval(() => {
  renderScan();
  if (!document.hidden && editing === null && Date.now() - lastLoad > REFRESH_MS) load();
}, 30000);

loadState();
renderProfessions();
update();
load();
