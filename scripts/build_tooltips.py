#!/usr/bin/env python3
"""Rebuild data/tooltips.json: the in-game tooltip of every craftable item.

Everything is worked out from the WoW Forever client tables on wago.tools, using the
client's own arithmetic (stats are stored as shares of an item-level budget) and wording.

Run after a game patch:  python3 scripts/build_tooltips.py
"""
import collections
import json
import pathlib
import re
from concurrent.futures import ThreadPoolExecutor

from build_items import get, table

OUT = pathlib.Path(__file__).resolve().parent.parent / "data" / "tooltips.json"
LEVEL = 60  # effects that scale with level are shown for a max-level character
TRUE_HERE = {"pc142418"}  # game-wide switches that are on in Forever: well-fed foods give 5% more kill experience

SLOTS = {1: "Head", 2: "Neck", 3: "Shoulder", 4: "Shirt", 5: "Chest", 6: "Waist", 7: "Legs", 8: "Feet",
         9: "Wrist", 10: "Hands", 11: "Finger", 12: "Trinket", 13: "One-Hand", 14: "Off Hand", 15: "Ranged",
         16: "Back", 17: "Two-Hand", 19: "Tabard", 20: "Chest", 21: "Main Hand", 22: "Off Hand",
         23: "Held In Off-hand", 25: "Thrown", 26: "Ranged", 28: "Relic"}
BINDING = {1: "Binds when picked up", 2: "Binds when equipped", 3: "Binds when used", 4: "Quest Item"}
SCHOOLS = {1: "Holy", 2: "Fire", 3: "Nature", 4: "Frost", 5: "Shadow", 6: "Arcane"}
WHITE_STATS = {0: "Mana", 1: "Health", 3: "Agility", 4: "Strength", 5: "Intellect", 6: "Spirit", 7: "Stamina",
               51: "Fire Resistance", 52: "Frost Resistance", 53: "Holy Resistance", 54: "Shadow Resistance",
               55: "Nature Resistance", 56: "Arcane Resistance"}
# Stat id: (client string TOOLTIP_ITEM_STAT_<name>_INCREASE, rating worth one point at level 60)
OTHER_STATS = {
    12: ("DEFENSE", 1.5), 13: ("DODGE_PCT", 12), 14: ("PARRY_PCT", 15), 15: ("BLOCK_CHANCE", 5),
    31: ("HIT_PERCENT", 10), 32: ("CRIT_PERCENT", 14), 36: ("HASTE_PCT", 10), 37: ("EXPERTISE_PCT", 10),
    38: ("ATTACK_POWER", 1), 39: ("RANGED_ATTACK_POWER", 1), 41: ("SPELL_HEALING", 1), 42: ("SPELL_DAMAGE", 1),
    43: ("MANA_REGEN", 1), 45: ("SPELL_POWER", 1), 46: ("HEALTH_REGEN", 1), 47: ("SPELL_PENETRATION", 1),
    48: ("BLOCK_VALUE", 1), 83: ("WEAPON_DAMAGE", 1), 84: ("HOLY_DAMAGE", 1), 85: ("FIRE_DAMAGE", 1),
    86: ("NATURE_DAMAGE", 1), 87: ("FROST_DAMAGE", 1), 88: ("SHADOW_DAMAGE", 1), 89: ("ARCANE_DAMAGE", 1),
    90: ("SKILL_TWO-HANDED_AXES", 1), 91: ("SKILL_TWO-HANDED_MACES", 1), 92: ("SKILL_TWO-HANDED_SWORDS", 1),
    112: ("SKILL_HERBALISM", 1), 113: ("SKILL_MINING", 1), 114: ("SKILL_SKINNING", 1), 117: ("SKILL_FISHING", 1),
    124: ("SPELL_RESISTANCE_ALL_SCHOOLS", 1), 127: ("AP_VS_DEMON", 1), 128: ("AP_VS_UNDEAD", 1),
    131: ("AP_VS_BEAST", 1), 132: ("AP_VS_MECHANICAL", 1),
}
TABLES = ["ItemSparse", "Item", "ItemEffect", "ItemXItemEffect", "Spell", "SpellName", "SpellEffect", "SpellMisc", "SpellDuration",
          "SpellRadius", "SpellAuraOptions", "SpellItemEnchantment", "RandPropPoints", "ItemArmorTotal",
          "ItemArmorQuality", "ItemArmorShield", "ArmorLocation", "ItemDamageOneHand", "ItemDamageOneHandCaster",
          "ItemDamageTwoHand", "ItemDamageTwoHandCaster", "ItemDamageRanged", "ItemDamageThrown", "ItemDamageWand",
          "ItemSubClass", "ItemSet", "ItemSetSpell", "SkillLine", "ChrClasses", "GlobalStrings"]


def rnd(x):
    return int(x + 0.5) if x >= 0 else -int(-x + 0.5)


def num(x):
    return f"{round(x, 2):g}" if abs(x) < 1e5 else str(rnd(x))


def span(seconds):
    for size, one in ((86400, "day"), (3600, "hour"), (60, "min")):
        if seconds >= size:
            n = seconds / size
            return f"{num(n)} {one}{'s' if n > 1 and one != 'min' else ''}"
    return f"{num(seconds)} sec"


class Spells:
    """Fills in the $-codes of spell descriptions."""

    def __init__(self, t):
        self.text = {r["ID"]: r["Description_lang"] for r in t["Spell"]}
        self.name = {r["ID"]: r["Name_lang"] for r in t["SpellName"]}
        self.effects = collections.defaultdict(dict)
        for r in t["SpellEffect"]:
            self.effects[r["SpellID"]][int(r["EffectIndex"]) + 1] = r
        durations = {r["ID"]: int(r["Duration"]) / 1000 for r in t["SpellDuration"]}
        self.duration = {r["SpellID"]: durations.get(r["DurationIndex"], 0) for r in t["SpellMisc"]}
        self.aura = {r["SpellID"]: r for r in t["SpellAuraOptions"]}
        self.radius = {r["ID"]: float(r["Radius"]) for r in t["SpellRadius"]}
        self.enchant = {r["ID"]: r for r in t["SpellItemEnchantment"]}

    def value(self, spell, code, n):
        """A code's (low, high) value, or None when it can't be worked out."""
        code = "M" if code == "M" else code.lower()
        e, aura = self.effects[spell].get(n), self.aura.get(spell, {})
        if code == "d":
            return (self.duration[spell],) * 2 if self.duration.get(spell, 0) > 0 else None
        if code in "hun":
            v = float(aura.get({"h": "ProcChance", "u": "CumulativeAura", "n": "ProcCharges"}[code], 0))
            return (v, v) if v else None
        if not e and code == "s" and len(self.effects[spell]) == 1:
            # Asked for a second effect the spell doesn't have, the game shows the only one
            # (seen in game text for Goldthorn Tea and Disorienting Smog Potion).
            e = next(iter(self.effects[spell].values()))
        if not e:
            return None
        base, half = float(e["EffectBasePointsF"]), float(e["Variance"]) / 2
        if code in "smMw":
            low, high = sorted((base * (1 - half), base * (1 + half)))
            return {"m": (low, low), "M": (high, high)}.get(code, (low, high))
        v = None
        if code == "o" and int(e["EffectAuraPeriod"]):
            v = base * (self.duration.get(spell, 0) * 1000 // int(e["EffectAuraPeriod"]))
        elif code == "o" and e["EffectAura"] in ("84", "85"):  # food and drink: an amount per 5 seconds
            v = base * self.duration.get(spell, 0) / 5
        elif code == "t":
            v = int(e["EffectAuraPeriod"]) / 1000
        elif code == "a":
            v = self.radius.get(e["EffectRadiusIndex_0"]) or self.radius.get(e["EffectRadiusIndex_1"])
        elif code == "x":
            v = int(e["EffectChainTargets"])
        return (v, v) if v else None

    @staticmethod
    def pick(s):
        """Resolve $?condition[a]?condition[b][c]: level tests at LEVEL, anything else takes the default."""
        while (at := s.find("$?")) >= 0:
            i, chosen, done = at + 2, "", False
            while i < len(s) and (j := s.find("[", i)) >= 0:
                cond, depth, k = s[i:j].lstrip("?"), 1, j + 1
                while k < len(s) and depth:
                    depth += (s[k] == "[") - (s[k] == "]")
                    k += 1
                m = re.fullmatch(r"\$PL([<>])(\d+)", cond)
                if not done and (not cond or cond in TRUE_HERE or (m and (LEVEL < int(m[2]) if m[1] == "<" else LEVEL > int(m[2])))):
                    chosen, done = s[j + 1:k - 1], True
                i = k
                if not cond or s[i:i + 1] not in ("?", "["):
                    break
            s = s[:at] + chosen + s[max(i, at + 2):]
        return s

    def describe(self, spell, depth=0):
        """The finished text, or None if any code is left over (better no line than a wrong one)."""
        s = self.pick(self.text.get(spell, ""))
        last = [1]

        def nested(m):
            if self.text.get(m[1]) and not self.pick(self.text[m[1]]).strip():
                return ""  # all of it hangs on a condition that isn't met
            return (self.describe(m[1], depth + 1) if depth < 3 else None) or "$!"

        def enchant(m):
            for e in self.effects[spell].values():
                if e["Effect"] in ("53", "54") and (x := self.enchant.get(e["EffectMiscValue_0"])):
                    v = x["ItemLevelMin"] if m[1] == "im" else x[f"EffectPointsMin_{int(m[1]) - 1}"]
                    if v != "0":
                        return v
            return "$!"

        def maths(m):
            def sub(c):
                v = self.value(c[1] or spell, c[2], int(c[3] or 1))
                return "?" if v is None else repr((v[0] + v[1]) / 2)
            expr = re.sub(r"\$(\d*)([A-Za-z])(\d?)", sub, m[1])
            if not re.fullmatch(r"[\d.+\-*/() ]+", expr):
                return "$!"
            last[0] = abs(eval(expr))  # digits and operators only, checked above
            return f"{last[0]:.{m[2]}f}" if m[2] else num(last[0])

        def code(m):
            v = self.value(m[3] or spell, m[4], int(m[5] or 1))
            if v is None:
                return "$!"
            if m[4] in "dD":
                return span(v[0])
            if m[1]:
                v = tuple(x / int(m[2]) if m[1] == "/" else x * int(m[2]) for x in v)
            low, high = sorted(abs(x) for x in v)
            last[0] = high
            if low == high:
                return num(high)
            return f"{rnd(low)} to {rnd(high)}" if rnd(low) != rnd(high) else str(rnd(low))

        s = re.sub(r"\$@spellicon\d+ ?", "", s)
        s = re.sub(r"\$@spellname(\d+)", lambda m: self.name.get(m[1], "$!"), s)
        s = re.sub(r"\$@spelldesc(\d+)", nested, s)
        s = re.sub(r"\$ec(im|\d)", enchant, s)
        wait = int(self.aura.get(spell, {}).get("ProcCategoryRecovery", 0)) / 1000
        s = s.replace("$proccooldown", num(wait) if wait else "$!")
        s = re.sub(r"\$\{([^}]*)\}(?:\.(\d))?", maths, s)
        s = re.sub(r"\$(?:([/*])(\d+);)?(\d*)([sSmMoOtTaAdDhHuUnNxXwW])(\d?)(?![A-Za-z])", code, s)
        s = re.sub(r"\$[lL]([^:;]*):([^;]*);", lambda m: m[1] if last[0] == 1 else m[2], s)
        s = re.sub(r"\$[gG]([^:;]*):([^;]*);", lambda m: m[1], s)
        s = re.sub(r"\|c[0-9A-Fa-f]{8}|\|r", "", s).replace("\r", "")
        return None if "$" in s or not s.strip() else re.sub(r" +([,.])", r"\1", re.sub(r" {2,}", " ", s)).strip()


class Tooltips:
    def __init__(self, t):
        def by(name, key="ID"):
            return {r[key]: r for r in t[name]}
        self.sparse, self.item, self.sets = by("ItemSparse"), by("Item"), by("ItemSet")
        self.spells = Spells(t)
        self.points, self.armor, self.armor_q = by("RandPropPoints"), by("ItemArmorTotal"), by("ItemArmorQuality")
        self.shield, self.location = by("ItemArmorShield", "ItemLevel"), by("ArmorLocation")
        self.damage = {n: by(n, "ItemLevel") for n in TABLES if n.startswith("ItemDamage")}
        self.subclass = {(r["ClassID"], r["SubClassID"]): r["DisplayName_lang"] for r in t["ItemSubClass"]}
        self.skill = {r["ID"]: r["DisplayName_lang"] for r in t["SkillLine"]}
        self.classes = {int(r["ID"]): r["Name_lang"] for r in t["ChrClasses"]}
        self.strings = {r["BaseTag"]: r["TagText_lang"] for r in t["GlobalStrings"]}
        effects = by("ItemEffect")
        self.item_effects = collections.defaultdict(list)
        for x in t["ItemXItemEffect"]:
            if x["ItemEffectID"] in effects:
                self.item_effects[x["ItemID"]].append(effects[x["ItemEffectID"]])
        self.set_bonus = collections.defaultdict(list)
        for r in t["ItemSetSpell"]:
            self.set_bonus[r["ItemSetID"]].append((int(r["Threshold"]), r["SpellID"]))
        self.skipped = collections.Counter()

    def stats(self, s):
        """{stat id: amount}: each stat is a share of the budget for this level, quality and slot."""
        column = {1: 0, 5: 0, 7: 0, 17: 0, 20: 0, 3: 1, 6: 1, 8: 1, 10: 1, 12: 1, 2: 2, 9: 2, 11: 2, 14: 2, 16: 2,
                  23: 2, 13: 3, 21: 3, 22: 3, 15: 4, 25: 4, 26: 4, 28: 4}.get(int(s["InventoryType"]))
        tier = {2: "Good", 3: "Superior", 4: "Epic", 5: "Epic"}.get(int(s["OverallQualityID"]))
        row = self.points.get(s["ItemLevel"])
        out = {}
        if column is not None and tier and row:
            budget = float(row[f"{tier}F_{column}"])
            for n in range(10):
                stat, share = int(s[f"StatModifier_bonusStat_{n}"]), int(s[f"StatPercentEditor_{n}"])
                if stat >= 0 and share and (amount := rnd(share * budget / 10000)):
                    out[stat] = amount
        return out

    def base_armor(self, s, sub):
        quality = s["OverallQualityID"]
        if sub == 6:
            row = self.shield.get(s["ItemLevel"])
            return float(row[f"Quality_{quality}"]) if row else 0
        kind = {1: ("Cloth", "Clothmodifier"), 2: ("Leather", "Leathermodifier"), 3: ("Mail", "Chainmodifier"),
                4: ("Plate", "Platemodifier")}.get(sub)
        total, q = self.armor.get(s["ItemLevel"]), self.armor_q.get(s["ItemLevel"])
        loc = self.location.get(s["InventoryType"])
        if not (kind and total and q and loc):
            return 0
        return float(total[kind[0]]) * float(q[f"Qualitymod_{quality}"]) * float(loc[kind[1]])

    def weapon(self, s, sub):
        caster = "Caster" if int(s["Flags_1"]) & 0x200 else ""
        name = ("ItemDamageWand" if sub == 19 else "ItemDamageThrown" if sub == 16 else
                "ItemDamageRanged" if sub in (2, 3, 18) else
                f"ItemDamageTwoHand{caster}" if s["InventoryType"] == "17" else f"ItemDamageOneHand{caster}")
        row, delay = self.damage[name].get(s["ItemLevel"]), int(s["ItemDelay"]) / 1000
        dps = float(row[f"Quality_{s['OverallQualityID']}"]) if row else 0
        if not dps or not delay:
            return []
        half = float(s["DmgVariance"]) / 2
        low, high = int(dps * delay * (1 - half)), rnd(dps * delay * (1 + half))
        school = SCHOOLS.get(int(s["DamageType"]), "")
        return [[f"{low} - {high} {school + ' ' if school else ''}Damage", "", f"Speed {delay:.2f}"],
                [f"({(low + high) / 2 / delay:.1f} damage per second)"]]

    def other_stats(self, stats):
        """The stats the client writes as sentences, in its own words."""
        stats = dict(stats)
        if stats.get(41, 0) > 0 and stats.get(42, 0) > 0:
            yield self.wording("SPELL_HEALING_INCREASE_DAMAGE", stats.pop(41), stats.pop(42))
        for stat, amount in stats.items():
            if stat in OTHER_STATS:
                name, rating = OTHER_STATS[stat]
                yield self.wording(name, amount / rating)
            elif stat not in WHITE_STATS and stat != 50:
                self.skipped[f"stat {stat}"] += 1

    def wording(self, name, *values):
        text = self.strings[f"TOOLTIP_ITEM_STAT_{name}_{'INCREASE' if values[0] >= 0 else 'DECREASE'}"]
        for n, v in enumerate(values, 1):
            text = text.replace(f"%{n}$.1f", f"{abs(v):.1f}").replace(f"%{n}$d", str(rnd(abs(v))))
        return text.replace("%%", "%")

    def build(self, item_id):
        s, item = self.sparse.get(item_id), self.item.get(item_id)
        if not s or not item:
            return None
        cls, sub, slot = int(item["ClassID"]), int(item["SubclassID"]), int(s["InventoryType"])
        gear, stats, lines = cls in (2, 4), self.stats(s), []
        if gear:
            lines.append([f"Item Level {s['ItemLevel']}", "y"])
        if int(s["Bonding"]) in BINDING:
            lines.append([BINDING[int(s["Bonding"])]])
        if s["MaxCount"] == "1":
            lines.append(["Unique"])
        kind = self.subclass.get((str(cls), str(sub)), "")
        if int(s["ContainerSlots"]):
            lines.append([f"{s['ContainerSlots']} Slot {kind or 'Bag'}"])
        elif gear and slot in SLOTS:
            plain = (cls == 4 and (sub in (0, 5) or sub > 6 or slot in (4, 16, 19))) or (cls == 2 and sub == 14)
            lines.append([SLOTS[slot], "", "" if plain else kind])
        if cls == 2:
            lines += self.weapon(s, sub)
        extra = stats.get(50, 0)
        armor = rnd(self.base_armor(s, sub)) + extra if cls == 4 else 0
        if armor > 0:
            lines.append([f"{armor} Armor", "g" if extra > 0 else ""])
        for stat, amount in stats.items():
            if stat in WHITE_STATS:
                lines.append([f"{amount:+d} {WHITE_STATS[stat]}"])
        mask = int(s["AllowableClass"])
        names = [n for i, n in sorted(self.classes.items()) if mask > 0 and mask & 1 << (i - 1)]
        if names and len(names) < 9:
            lines.append([f"Classes: {', '.join(names)}"])
        if int(s["RequiredLevel"]) > 1:
            lines.append([f"Requires Level {s['RequiredLevel']}"])
        if s["RequiredSkill"] in self.skill:
            rank = int(s["RequiredSkillRank"])
            lines.append([f"Requires {self.skill[s['RequiredSkill']]}" + (f" ({rank})" if rank > 1 else "")])
        for text in self.other_stats(stats):
            lines.append([text, "g" if text.startswith("Equip") else ""])
        for e in sorted(self.item_effects[item_id], key=lambda e: int(e["LegacySlotIndex"])):
            prefix = {"0": "Use", "1": "Equip", "2": "Chance on hit"}.get(e["TriggerType"])
            raw = self.spells.text.get(e["SpellID"])
            if not prefix or not raw:
                continue
            text = self.spells.describe(e["SpellID"])
            if not text:
                self.skipped[f"{item_id} {s['Display_lang']}: {raw[:100]!r}"] += 1
                continue
            wait = max(int(e["CoolDownMSec"]), int(e["CategoryCoolDownMSec"])) / 1000
            lines.append([f"{prefix}: {text}" + (f" ({span(wait)} cooldown)" if prefix == "Use" and wait > 1 else ""), "g"])
            if abs(int(e["Charges"])) > 1:
                lines.append([f"{abs(int(e['Charges']))} Charges"])
        if group := self.sets.get(s["ItemSet"]):
            members = [group[f"ItemID_{n}"] for n in range(17) if group[f"ItemID_{n}"] in self.sparse]
            lines.append([f"{group['Name_lang']} (0/{len(members)})", "y gap"])
            lines += [[self.sparse[m]["Display_lang"], "d in"] for m in members]
            for need, spell in sorted(self.set_bonus[s["ItemSet"]]):
                if text := self.spells.describe(spell):
                    lines.append([f"({need}) Set: {text}", "d"])
        if s["Description_lang"]:
            lines.append([f'"{s["Description_lang"]}"', "y"])
        return [line[:2] if len(line) > 2 and not line[2] else line for line in lines]


def main(load=table):
    build = json.loads(get("/api/builds/wowf/latest"))["version"]
    with ThreadPoolExecutor(6) as pool:
        t = dict(zip(TABLES, pool.map(lambda n: load(n, build), TABLES)))
    made = {e["EffectItemType"] for e in t["SpellEffect"] if e["Effect"] in ("24", "157")} - {"0"}
    tips = Tooltips(t)
    out = {i: lines for i in sorted(made, key=int) if (lines := tips.build(i)) is not None}
    OUT.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    print(f"build {build}: {len(out)} tooltips, {OUT.stat().st_size // 1024} KB")
    for what, n in tips.skipped.most_common():
        print(f"  left out ({n}): {what}")


if __name__ == "__main__":
    main()
