// Pure profit maths: no DOM, no network. All money is in copper.

export const PROFESSIONS = [
  'Alchemy', 'Blacksmithing', 'Cooking', 'Enchanting', 'Engineering', 'First Aid', 'Leatherworking', 'Tailoring',
];

/**
 * AHledger's full price list, one item a line: id, median, minimum, quantity, 7 day median, 30 day median,
 * 30 day range (2 numbers), units sold a day times ten, buy price, market price. An empty buy price equals
 * the market price, and an empty market price equals the median. Returns null for anything unexpected.
 */
export function parsePrices(text) {
  const [head, ...lines] = text.split('\n');
  const [version, , asOf] = head.split('|');
  if (version !== 'AHL1' || !(asOf > 0)) return null;
  const items = new Map();
  for (const line of lines) {
    const p = line.split(':');
    if (p.length < 11) continue;
    const [id, median, , listed, week, , , , sold10, buy, market] = p.map((v) => (v === '' ? null : +v));
    const price = market ?? median;
    items.set(id, { price, buy: buy ?? price, listed, sold: sold10 === null ? null : sold10 / 10, usual: week });
  }
  return items.size ? { asOf: asOf * 1000, items } : null;
}

/** The crafting feed with prices from whichever source has the newer scan. Usual prices always come from the list. */
export function withPrices(feed, list) {
  if (!list) return feed;
  const newer = list.asOf >= Date.parse(feed.pricesAsOf);
  const recipes = feed.recipes.map((e) => {
    const r = list.items.get(e.result.id);
    return {
      ...e,
      ...(r && { resultUsual: r.usual }),
      ...(r && newer && { resultPrice: r.price, resultListed: r.listed, resultSalesPerDay: r.sold }),
      reagents: e.reagents.map((x) => {
        const p = list.items.get(x.id);
        return p ? { ...x, price: newer ? p.buy : x.price, usual: p.usual } : x;
      }),
    };
  });
  return { ...feed, recipes, pricesAsOf: newer ? new Date(list.asOf).toISOString() : feed.pricesAsOf };
}

/** Far above the 7 day median: often a scan that missed the cheap listings, sometimes a real spike. */
export const SUSPECT = 3;
const suspect = (price, usual) => price !== null && usual > 0 && price > usual * SUSPECT;

/** One reagent's unit price: the auction house, or the vendor when that is cheaper. */
export function reagentPrice(reagent, vendorPrices) {
  const ah = reagent.price ?? null;
  const vendor = vendorPrices[reagent.id] ?? null;
  if (vendor !== null && (ah === null || vendor <= ah)) return { price: vendor, from: 'vendor' };
  return { price: ah, from: ah === null ? null : 'ah' };
}

/** Turn one AHledger recipe into a table row. `cut` is the auction house fee, e.g. 0.05. `manual` holds the visitor's own prices by item id. */
export function buildRow(entry, data, cut, manual = {}) {
  const { recipe, result } = entry;
  const reagents = entry.reagents.map((r) => {
    if (r.id in manual) return { ...r, price: manual[r.id], from: 'manual', suspect: false };
    const p = reagentPrice(r, data.vendor);
    return { ...r, ...p, suspect: p.from === 'ah' && suspect(p.price, r.usual) };
  });
  const cost = reagents.some((r) => r.price === null)
    ? null
    : reagents.reduce((sum, r) => sum + r.price * r.qty, 0);

  const yieldQty = (result.qtyMin + result.qtyMax) / 2;
  const [vendorRaw, icon] = data.items[result.id] ?? [null, 0];
  const vendor = vendorRaw || null; // 0 means vendors won't buy it
  const ahManual = result.id in manual;
  const ah = ahManual ? manual[result.id] : entry.resultPrice ?? null;

  const ahProfit = ah === null || cost === null ? null : ah * yieldQty * (1 - cut) - cost;
  const vendorProfit = vendor === null || cost === null ? null : vendor * yieldQty - cost;
  const vendorWins = vendorProfit !== null && (ahProfit === null || vendorProfit > ahProfit);
  const profit = vendorWins ? vendorProfit : ahProfit;
  const sold = ah === null ? null : entry.resultSalesPerDay ?? null;

  return {
    key: `${recipe.spellId}-${result.id}`,
    itemId: result.id,
    // Brand-new items can arrive as "Item 12345"; the recipe knows the real name.
    name: /^Item \d+$/.test(result.name) ? recipe.name : result.name,
    recipeName: recipe.name,
    quality: result.quality,
    profession: recipe.profession,
    skill: data.skill?.[recipe.spellId] ?? null, // AHledger's own skillRequired is only an estimate
    seconds: data.seconds?.[recipe.spellId] ?? null,
    url: result.url,
    icon,
    vendorUnknown: vendorRaw === null,
    cooldownHours: data.cooldownHours[recipe.spellId] ?? 0,
    listed: entry.resultListed ?? null,
    usual: entry.resultUsual ?? null,
    ahManual,
    costManual: reagents.some((r) => r.from === 'manual'),
    ahSuspect: !ahManual && suspect(ah, entry.resultUsual),
    costSuspect: reagents.some((r) => r.suspect),
    yieldQty, reagents, ah, cost, vendor, ahProfit, vendorProfit, profit,
    sellTo: profit === null ? null : vendorWins ? 'vendor' : 'ah',
    margin: profit === null || !cost ? null : (profit / cost) * 100,
    sold,
    market: ah === null || sold === null ? null : ah * sold,
  };
}

export function buildRows(entries, data, cut, manual) {
  return entries
    .filter((e) => PROFESSIONS.includes(e.recipe.profession))
    .map((e) => buildRow(e, data, cut, manual))
    .filter((r) => r.ah !== null || r.vendor !== null); // nothing to say about the rest
}

export function filterRows(rows, f) {
  const text = f.search.trim().toLowerCase();
  return rows.filter((r) =>
    (!f.profession || r.profession === f.profession) &&
    (!text || r.name.toLowerCase().includes(text) || r.recipeName.toLowerCase().includes(text)) &&
    (f.minProfit === null || (r.profit !== null && r.profit >= f.minProfit)) &&
    (f.maxCost === null || (r.cost !== null && r.cost <= f.maxCost)) &&
    (f.minMargin === null || (r.margin !== null && r.margin >= f.minMargin)) &&
    (f.maxMargin === null || (r.margin !== null && r.margin <= f.maxMargin)) &&
    (f.minSold === null || (r.sold !== null && r.sold >= f.minSold)) &&
    (f.minListed === null || (r.listed !== null && r.listed >= f.minListed)) &&
    (f.maxSkill === null || (r.skill !== null && r.skill <= f.maxSkill)) &&
    (!f.hideCooldowns || !r.cooldownHours) &&
    (f.showUnpriced || r.profit !== null));
}

/** Pinned rows skip every filter except the profession. The rest are filtered as usual. */
export function splitPinned(rows, f, pins) {
  return {
    pinned: rows.filter((r) => pins.has(r.key) && (!f.profession || r.profession === f.profession)),
    rest: filterRows(rows, f).filter((r) => !pins.has(r.key)),
  };
}

/** Sort by any column. Unknown values always go last, whichever way the sort runs. */
export function sortRows(rows, key, dir) {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (x === null || y === null) return (x === null) - (y === null) || a.name.localeCompare(b.name);
    const c = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return c * sign || a.name.localeCompare(b.name);
  });
}

/** Craft time as 0:12 or 1:00. Half seconds are kept (0:12.5), anything finer is rounded. */
export function clock(seconds) {
  const s = Math.round(seconds * 2) / 2;
  return `${Math.floor(s / 60)}:${s % 60 < 10 ? '0' : ''}${s % 60}`;
}

export function splitMoney(copper) {
  const n = Math.round(Math.abs(copper));
  return { neg: copper < 0 && n > 0, g: Math.floor(n / 10000), s: Math.floor(n / 100) % 100, c: n % 100 };
}
