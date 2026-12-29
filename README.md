# WoW Forever Crafting Profits

Live crafting profit for World of Warcraft Forever, **PvP Alliance US**, covering Alchemy, Blacksmithing, Cooking, Enchanting, Engineering, First Aid, Leatherworking and Tailoring.

It is a static page with no build step. Each visitor's browser reads current prices straight from the [AHledger](https://ahledger.com/) API.

## How the numbers work

| Column | Meaning |
| --- | --- |
| Auction price | Lowest listing, or the median when fewer than 10 are listed |
| Cost to craft | Reagents at the average of the cheapest 20 or so listed, or the vendor's price if that is lower |
| Vendor price | What a vendor pays for one (hidden until you tick "Show Vendor price column") |
| Profit | The better of auction (after the cut) and vendor, minus the cost |
| Margin | Profit ÷ cost |
| Sold / day | AHledger's estimate for the whole market, not one realm |
| Listed | Units on the auction house at the last scan |
| Market / day | Auction price × sold / day |

Recipes come from AHledger's crafting feed. Prices come from that feed or from AHledger's full price list, whichever has the newer scan. A price more than 3 times its 7-day median gets an orange warning, because a scan that missed the cheap listings looks the same as a real spike.

Tick "Manual Pricing" to type your own prices over the ones in an opened recipe. They are saved in your browser only and are used in every recipe with that item.

Auction deposits, cooldowns and the cost of learning a recipe are not included in profit. Intermediate reagents are priced as bought, not crafted.

## Run it locally

```bash
python3 -m http.server 8123
```

Run the tests with `node --test`.

## After a game patch

Vendor prices, icons, cooldowns, craft times, skill requirements and item tooltips come from the game client by way of [wago.tools](https://wago.tools/). Refresh them with:

```bash
python3 scripts/build_items.py
python3 scripts/build_tooltips.py
```

Tooltips are worked out from the client's own tables and wording. Percentages such as hit and crit assume level 60. Durability is left out, because the client tables don't contain it.

Skill requirements come from each recipe item. Trainer-taught recipes use the levels recorded in [ProfessionBuddy](https://github.com/m4ru92/ProfessionBuddy) (MIT licence, © 2026 m4ru): seen at a Forever trainer, or Classic's level moved by as much as Forever moved the recipe. A few were looked up by hand on Wowhead (`LOOKED_UP` in `build_items.py`). Where none of those exist, the page shows the profession alone.

The list of reagents that vendors sell is at the top of `build_items.py`. It comes from the original game, so correct it there if Forever differs.

## Data terms

AHledger's API is free for personal and community tools that credit it with a link. Keep the credit line, don't store the prices, and get a licence from AHledger before making money from this.

Unofficial fan project, not affiliated with Blizzard Entertainment.
