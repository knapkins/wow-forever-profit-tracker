#!/usr/bin/env python3
"""Rebuild data/items.json from the WoW Forever client tables on wago.tools.

Only static game data goes in here (vendor prices, icons, craft cooldowns).
Auction prices are never stored: the page reads them live from AHledger.

Run after a game patch:  python3 scripts/build_items.py
"""
import csv
import io
import json
import pathlib
import urllib.request
from concurrent.futures import ThreadPoolExecutor

WAGO = "https://wago.tools"
OUT = pathlib.Path(__file__).resolve().parent.parent / "data" / "items.json"
UA = {"User-Agent": "wow-forever-profit-tracker"}
HOUR_MS = 3_600_000

# Reagents that trade-supply vendors stock in unlimited quantity. The client
# doesn't say who sells an item, so this list comes from the original game.
VENDOR_REAGENTS = [
    2320, 2321, 4291, 8343, 14341,                    # threads
    2324, 2604, 2605, 6260, 4340, 2325, 6261, 4341, 4342, 10290,  # dyes, bleach
    3371, 3372, 8925, 18256,                          # vials
    2880, 3466, 18567, 3857,                          # fluxes, coal
    4289, 4470, 11291, 6217,                          # salt, woods, copper rod
    4399, 4400, 10647, 10648,                         # stocks, ink, parchment
    17034, 17035, 159,                                # seeds, spring water
]


def get(path):
    with urllib.request.urlopen(urllib.request.Request(WAGO + path, headers=UA), timeout=120) as r:
        return r.read().decode("utf-8-sig")


def table(name, build):
    """A client table with the live hotfixes applied: some items only exist as hotfixes."""
    return list(csv.DictReader(io.StringIO(get(f"/db2/{name}/csv?version={build}&useHotfixes=1"))))


def main():
    build = json.loads(get("/api/builds/wowf/latest"))["version"]
    names = ["ItemSparse", "Item", "ItemModifiedAppearance", "ItemAppearance", "SpellCooldowns"]
    with ThreadPoolExecutor(5) as pool:
        sparse, item, looks, appearances, cooldowns = pool.map(lambda n: table(n, build), names)

    # Most gear has no icon of its own and takes the one from its appearance.
    look_icon = {a["ID"]: a["DefaultIconFileDataID"] for a in appearances}
    gear_icon = {}
    for m in looks:
        if m["ItemAppearanceModifierID"] == "0" or m["ItemID"] not in gear_icon:
            gear_icon[m["ItemID"]] = look_icon.get(m["ItemAppearanceID"], "0")

    # [vendor sell price, icon file id]. A null price means the client has
    # no details for the item yet.
    sell = {s["ID"]: int(s["SellPrice"]) for s in sparse}
    items = {}
    for i in item:
        icon = i["IconFileDataID"] if i["IconFileDataID"] != "0" else gear_icon.get(i["ID"], "0")
        items[i["ID"]] = [sell.get(i["ID"]), int(icon)]

    # BuyPrice covers one vendor stack (vials come in fives).
    vendor = {
        s["ID"]: round(int(s["BuyPrice"]) / max(1, int(s["VendorStackCount"])), 2)
        for s in sparse if int(s["ID"]) in VENDOR_REAGENTS
    }

    cds = {}
    for c in cooldowns:
        ms = max(int(c["RecoveryTime"]), int(c["CategoryRecoveryTime"]))
        if ms >= HOUR_MS:
            cds[c["SpellID"]] = round(ms / HOUR_MS)

    OUT.write_text(json.dumps(
        {"build": build, "items": items, "vendor": vendor, "cooldownHours": cds},
        separators=(",", ":")))
    print(f"build {build}: {len(items)} items, {len(vendor)} vendor reagents, "
          f"{len(cds)} cooldowns, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
