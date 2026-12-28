// Pure profit maths: no DOM, no network. All money is in copper.

export const PROFESSIONS = [
  'Alchemy', 'Blacksmithing', 'Cooking', 'Enchanting', 'Engineering', 'First Aid', 'Leatherworking', 'Tailoring',
];

/** One reagent's unit price: the auction house, or the vendor when that is cheaper. */
export function reagentPrice(reagent, vendorPrices) {
  const ah = reagent.price ?? null;
  const vendor = vendorPrices[reagent.id] ?? null;
  if (vendor !== null && (ah === null || vendor <= ah)) return { price: vendor, from: 'vendor' };
  return { price: ah, from: ah === null ? null : 'ah' };
}

/** Turn one AHledger recipe into a table row. `cut` is the auction house fee, e.g. 0.05. */
export function buildRow(entry, data, cut) {
  const { recipe, result } = entry;
  const reagents = entry.reagents.map((r) => ({ ...r, ...reagentPrice(r, data.vendor) }));
  const cost = reagents.some((r) => r.price === null)
    ? null
    : reagents.reduce((sum, r) => sum + r.price * r.qty, 0);

  const yieldQty = (result.qtyMin + result.qtyMax) / 2;
  const [vendorRaw, icon] = data.items[result.id] ?? [null, 0];
  const vendor = vendorRaw || null; // 0 means vendors won't buy it
  const ah = entry.resultPrice ?? null;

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
    yieldQty, reagents, ah, cost, vendor, ahProfit, vendorProfit, profit,
    sellTo: profit === null ? null : vendorWins ? 'vendor' : 'ah',
    margin: profit === null || !cost ? null : (profit / cost) * 100,
    sold,
    market: ah === null || sold === null ? null : ah * sold,
  };
}

export function buildRows(entries, data, cut) {
  return entries
    .filter((e) => PROFESSIONS.includes(e.recipe.profession))
    .map((e) => buildRow(e, data, cut))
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
