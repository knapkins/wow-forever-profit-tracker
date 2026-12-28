#!/usr/bin/env python3
"""Rebuild data/items.json from the WoW Forever client tables on wago.tools.

Only static game data goes in here (vendor prices, icons, craft cooldowns,
craft times, skill requirements).
Auction prices are never stored: the page reads them live from AHledger.

Run after a game patch:  python3 scripts/build_items.py
"""
import csv
import io
import json
import pathlib
import time
import urllib.error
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
    2678, 2692, 3713,                                 # mild, hot and soothing spices
    1179, 1205, 1708, 1645, 8766,                     # milk, juices, nectar, dew
    4536, 2894, 2596, 2594, 2686, 2723,               # apple, malt, tavern drinks
]

PROFESSIONS = {"171", "164", "333", "202", "165", "197", "185", "129"}  # SkillLine ids

# Looked up by hand on Wowhead's Forever pages, for recipes nothing else covers.
# {recipe spell id: skill}. Add a line here when you find another one.
LOOKED_UP = {
    "1244645": 55,   # Lesser Discolored Healing Potion
    "1244646": 110,  # Discolored Healing Potion
    "1249631": 120,  # Magenta Dye
    "1244647": 155,  # Greater Discolored Healing Potion
    "1244648": 215,  # Superior Discolored Healing Potion
    "1249632": 215,  # Viridian Dye
    "11452": 225,    # Restorative Potion (may be where it turns yellow, so could be lower)
    "439134": 175,   # Greater Mystic Wand
    "1230656": 20,   # Reagent Bot
    "1249634": 120,  # Sandpaper
    "23486": 260,    # Dimensional Ripper - Everlook
    "23489": 260,    # Ultrasafe Transporter: Gadgetzan
    "13240": 205,    # Goblin Mortar (The Mortar: Reloaded)
    "1263425": 20,   # Faction Banner
    "19435": 285,    # Mooncloth Boots
    "22815": 285,    # Gordok Ogre Suit (Leatherworking)
    "22813": 285,    # Gordok Ogre Suit (Tailoring)
    "1247741": 210,  # Spinefin Halibut
    "24801": 300,    # Smoked Desert Dumplings
    "1244434": 155,  # Greater Healing Potion (First Aid)
    "1244435": 215,  # Superior Healing Potion (First Aid)
    "1244436": 275,  # Major Healing Potion (First Aid)
    "1259343": 140,  # Clever Poultice
    "1259344": 210,  # Superior Poultice
    "1259345": 280,  # Powerful Poultice
    "1259341": 215,  # Potent Anti-Venom
    "1259348": 200,  # Leather Tourniquet
    "1259349": 265,  # Surgical Tourniquet
}

# Trainers' requirements aren't in the client. These two files (MIT licence) hold
# the ones m4ru recorded at Forever trainers, and Classic's trainer levels.
LEARN = ("https://raw.githubusercontent.com/m4ru92/ProfessionBuddy/"
         "4b026fabcef8320e54f61a38af008be32c82c19b/tools/forever/")


def fetch(url, tries=4):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
                return r.read().decode("utf-8-sig")
        except urllib.error.HTTPError as e:
            if e.code < 500 or n == tries - 1:
                raise
            time.sleep(3 * (n + 1))  # busy server


def get(path):
    return fetch(WAGO + path)


def table(name, build):
    """A client table with the live hotfixes applied: some items only exist as hotfixes."""
    return list(csv.DictReader(io.StringIO(get(f"/db2/{name}/csv?version={build}&useHotfixes=1"))))


def skills(build, sparse, effects):
    """{recipe spell id: profession skill needed to learn it}, best evidence first.

    AHledger has a skillRequired too, but it is only an estimate (40 below the
    skill where the recipe turns yellow) and is usually 15 to 35 too low.
    """
    with ThreadPoolExecutor(6) as pool:
        lines, item_effects, links = pool.map(
            lambda n: table(n, build), ["SkillLineAbility", "ItemEffect", "ItemXItemEffect"])
        captures, classic = pool.map(lambda n: json.loads(fetch(LEARN + n)), ["trainer_captures.json", "era_learn_inputs.json"])

    # recipe item -> the item's spell, or the spell that one teaches (effect 36)
    teaches = {}
    for e in effects:
        if e["Effect"] == "36":
            teaches.setdefault(e["SpellID"], set()).add(e["EffectTriggerSpell"])
    item_spell = {e["ID"]: e["SpellID"] for e in item_effects}
    rank = {s["ID"]: int(s["RequiredSkillRank"]) for s in sparse if s["RequiredSkill"] in PROFESSIONS}
    recipe_item = {}
    for x in links:
        spell, need = item_spell.get(x["ItemEffectID"]), rank.get(x["ItemID"])
        if spell and need:
            for s in {spell} | teaches.get(spell, set()):
                recipe_item[s] = min(need, recipe_item.get(s, need))

    out = {}
    for r in lines:
        if r["SkillLine"] not in PROFESSIONS:
            continue
        spell, yellow = r["Spell"], int(r["TrivialSkillLineRankLow"])
        old = classic["spells"].get(spell, {})
        base = old.get("eraTrainer") or old.get("eraItemRank")
        if r["AcquireMethod"] in ("1", "2"):  # known from the start
            need = max(1, int(r["MinSkillLineRank"]))
        elif spell in captures["captures"]:
            need = captures["captures"][spell]["rank"]
        elif spell in recipe_item:
            need = recipe_item[spell]
        elif base and yellow and old.get("eraYellow"):
            # Forever moved most recipes by a fixed amount: move Classic's level with it.
            need = base + yellow - old["eraYellow"]
            if not 1 <= need <= yellow:
                continue
        else:
            continue  # unknown: the page shows the profession alone
        out[spell] = need
    return {**LOOKED_UP, **out}


def main():
    build = json.loads(get("/api/builds/wowf/latest"))["version"]
    names = ["ItemSparse", "Item", "ItemModifiedAppearance", "ItemAppearance", "SpellCooldowns",
             "SpellEffect", "SpellMisc", "SpellCastTimes"]
    with ThreadPoolExecutor(6) as pool:
        sparse, item, looks, appearances, cooldowns, effects, misc, casts = pool.map(lambda n: table(n, build), names)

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

    # Seconds to craft, for every spell that makes an item.
    makes = {e["SpellID"] for e in effects if e["Effect"] in ("24", "157")}
    cast = {c["ID"]: int(c["Base"]) / 1000 for c in casts}
    seconds = {m["SpellID"]: cast[m["CastingTimeIndex"]] for m in misc
               if m["SpellID"] in makes and cast.get(m["CastingTimeIndex"])}

    skill = skills(build, sparse, effects)

    OUT.write_text(json.dumps(
        {"build": build, "items": items, "vendor": vendor, "cooldownHours": cds, "seconds": seconds, "skill": skill},
        separators=(",", ":")))
    print(f"build {build}: {len(items)} items, {len(vendor)} vendor reagents, "
          f"{len(cds)} cooldowns, {len(seconds)} craft times, {len(skill)} skill levels, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
