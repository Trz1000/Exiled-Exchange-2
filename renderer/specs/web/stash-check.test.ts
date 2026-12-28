import { beforeEach, describe, expect, it, vi } from "vitest";
import { init } from "@/assets/data";
import { ItemCategory, ItemRarity, parseClipboard } from "@/parser";
import { createVirtualItem } from "@/parser/ParsedItem";
import { FilterTag } from "@/web/price-check/filters/interfaces";
import { createTradeRequest } from "@/web/price-check/trade/pathofexile-trade";
import {
  buildSmartStashPlan,
  relaxSmartStashPlan,
} from "@/web/stash-check/smart-filter";
import type { PriceCheckWidget } from "@/web/overlay/widgets";
import {
  createStashPriceCheckStore,
  estimatePriceInChaos,
  formatShortChaosPrice,
  hasRateLimitHeadroom,
  type StashPriceCheckDeps,
} from "@/web/stash-check/stash-pricelist";
import type { IpcEvent, IpcEventPayload, StashSnapshotResult } from "@ipc/types";
import type {
  PricingResult,
  SearchResult,
} from "@/web/price-check/trade/pathofexile-trade";
import type * as ConfigModule from "@/web/Config";
import { setupTests } from "@specs/vitest.setup";
import {
  autoAlignStashGridRect,
  computeStashGridRect,
  detectOccupiedCells,
  detectStashGridSize,
  hasHoverTooltip,
} from "../../../main/src/stash-check/stash-grid-detector";
import {
  loadItemFootprintIndex,
  resolveClipboardItemFootprint,
  scanOccupiedStashCells,
} from "../../../main/src/stash-check/stash-item-footprint";

vi.mock("@/web/overlay/widget-registry.js", () => ({
  registry: {
    widgets: [
      {
        widget: {
          type: "price-check",
          instances: "single",
          initInstance: () => ({
            wmId: 1,
            wmType: "price-check",
            wmTitle: "",
            wmWants: "hide",
            wmZorder: "exclusive",
            wmFlags: ["hide-on-blur", "menu::skip"],
            defaultAllSelected: false,
            listingType: "securable",
            defaultCurrency: null,
          }),
        },
      },
      {
        widget: {
          type: "expedition-overlay",
          instances: "single",
          initInstance: () => ({
            wmId: 2,
            wmType: "expedition-overlay",
            wmTitle: "{icon=fa-compass}",
            wmWants: "hide",
            wmZorder: null,
            wmFlags: [],
            enabled: false,
            mode: "auto",
            pollIntervalMs: 350,
            toggleKey: null,
            scanKey: null,
            showItemNames: false,
            showRuneIndicators: true,
            runeFilter: "all",
            showRerollAdvisor: true,
            rerollThresholdChaos: null,
            showStatusPill: true,
            customRegion: null,
          }),
        },
      },
      {
        widget: {
          type: "stash-price-check",
          instances: "single",
          initInstance: () => ({
            wmId: 3,
            wmType: "stash-price-check",
            wmTitle: "{icon=fa-boxes}",
            wmWants: "hide",
            wmZorder: null,
            wmFlags: ["menu::skip"],
            minPriceThresholdChaos: 5,
            gridMode: "auto",
            paceSeconds: 14,
            showBelowThreshold: false,
            showCompletionToast: true,
            snapshotKey: null,
            toggleOverlayKey: null,
            hoverDelayMs: 38,
            customRegion: null,
          }),
        },
      },
    ],
    getWidgetComponent: () => undefined,
  },
}));

const BASE_OPTS = {
  league: "Standard",
  listingType: "securable" as const,
  minPriceThresholdChaos: 5,
  rates: { chaos: 25, exalted: 350 },
};

function parseItem(rawText: string) {
  const res = parseClipboard(rawText);
  if (res.isErr()) {
    throw new Error(`Failed to parse item: ${res.error}\n${rawText}`);
  }
  return res.value;
}

describe("stash smart-filter", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("trims tiny ele res (12%), keeps explicit chaos res separately, and produces no weight groups", () => {
    const item = parseItem(`Item Class: Rings
Rarity: Rare
Grim Loop
Iron Ring
--------
Item Level: 75
--------
Adds 1 to 4 Physical Damage to Attacks
--------
{ Suffix Modifier "of the Whelp" (Tier: 7) — Elemental, Fire, Resistance }
+12% to Fire Resistance
{ Suffix Modifier "of the Lost" (Tier: 4) — Chaos, Resistance }
+11% to Chaos Resistance
{ Suffix Modifier "of the Brute" (Tier: 7) — Attribute }
+8 to Strength
`);

    const plan = buildSmartStashPlan(item, BASE_OPTS);
    expect(plan.kind).toBe("trade-search");
    const active = plan.stats!.filter((f) => !f.disabled);
    expect(active.map((f) => f.statRef)).toEqual(["#% total to Chaos Resistance"]);

    const req = createTradeRequest(plan.filters!, plan.stats!, item);
    expect(
      req.query.stats.some((g) => (g as { type: string }).type === "weight"),
    ).toBe(false);
  });

  it("enables empty modifier filter on rare ring with strong stats + 2 open affixes", () => {
    const item = parseItem(`Item Class: Rings
Rarity: Rare
Storm Band
Sapphire Ring
--------
Item Level: 80
--------
+24% to Cold Resistance
--------
{ Prefix Modifier "Flaming" (Tier: 2) — Damage, Elemental, Fire }
Adds 20 to 40 Fire damage to Attacks
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+36% to Fire Resistance
{ Suffix Modifier "of the Storm" (Tier: 3) — Elemental, Lightning, Resistance }
+28% to Lightning Resistance
{ Suffix Modifier "of the Magpie" (Tier: 3) — Drop }
+18% increased Rarity of Items found
`);

    const plan = buildSmartStashPlan(item, BASE_OPTS);
    expect(plan.kind).toBe("trade-search");
    expect(plan.openMods).toBe(2);
    expect(plan.keptStatCount).toBeGreaterThanOrEqual(3);

    const emptyFilter = plan.stats!.find(
      (f) => f.tradeId[0] === "item.has_empty_modifier",
    );
    expect(emptyFilter?.disabled).toBe(false);
    expect(emptyFilter?.roll?.min).toBe(2);
  });

  it("marks ring with only tiny stats as trimmed (0 API calls)", () => {
    const item = parseItem(`Item Class: Rings
Rarity: Rare
Dull Band
Iron Ring
--------
Item Level: 60
--------
Adds 1 to 4 Physical Damage to Attacks
--------
{ Suffix Modifier "of the Whelp" (Tier: 7) — Elemental, Fire, Resistance }
+10% to Fire Resistance
{ Suffix Modifier "of the Fox" (Tier: 7) — Attribute }
+6 to Dexterity
{ Suffix Modifier "of Chaos" (Tier: 7) — Chaos, Resistance }
+6% to Chaos Resistance
`);

    const plan = buildSmartStashPlan(item, BASE_OPTS);
    expect(plan.kind).toBe("trimmed");
    expect(plan.keptStatCount).toBe(0);
  });

  it("flags special PoE 2 rare bases and valuable ninja bases separately", () => {
    const breachRing = parseItem(`Item Class: Rings
Rarity: Rare
Void Loop
Breach Ring
--------
Item Level: 82
--------
{ Suffix Modifier "of the Whelp" (Tier: 7) — Elemental, Fire, Resistance }
+10% to Fire Resistance
`);
    const planWithNinja = buildSmartStashPlan(breachRing, {
      ...BASE_OPTS,
      findPrice: () => ({ primaryValue: 0.4 }), // 10c at 25c/div
    });
    expect(planWithNinja.isRareBase).toBe(true);
    expect(planWithNinja.isSpecialBase).toBe(true);
    expect(planWithNinja.kind).toBe("base-instant");
    expect(planWithNinja.instantChaosPrice).toBeCloseTo(10, 5);

    const unidAmulet = parseItem(`Item Class: Amulets
Rarity: Rare
Stellar Amulet
--------
Item Level: 82
--------
Unidentified
`);
    const planUnid = buildSmartStashPlan(unidAmulet, {
      ...BASE_OPTS,
      findPrice: () => null,
    });
    expect(planUnid.isRareBase).toBe(true);
    expect(planUnid.kind).toBe("base-trade-search");
  });

  it("skips currency and uses instant poe.ninja pricing for indexed uniques", () => {
    const currency = parseItem(`Item Class: Stackable Currency
Rarity: Currency
Chaos Orb
--------
Stack Size: 10/20
`);
    expect(buildSmartStashPlan(currency, BASE_OPTS).kind).toBe("skip");

    const uniqueItem = parseItem(`Item Class: Rings
Rarity: Unique
Polcirkeln
Sapphire Ring
--------
Item Level: 75
--------
+24% to Cold Resistance
--------
+30 to Strength
`);
    const plan = buildSmartStashPlan(uniqueItem, {
      ...BASE_OPTS,
      findPrice: () => ({ primaryValue: 0.6 }), // 15c
    });
    expect(plan.kind).toBe("instant-price");
    expect(plan.instantChaosPrice).toBeCloseTo(15, 5);
  });

  it("selects DPS/pDPS on strong rare martial weapon and defence/life/spirit/res on rare body armour", () => {
    const weapon = parseItem(`Item Class: Two Hand Swords
Rarity: Rare
Doom Blade
Ancestral Sword
--------
Quality: +20% (augmented)
Physical Damage: 180-320 (augmented)
Attacks per Second: 1.40
--------
Item Level: 82
--------
{ Prefix Modifier "Tyrannical" (Tier: 1) — Damage, Physical }
150% increased Physical Damage
{ Suffix Modifier "of the Lynx" (Tier: 3) — Attribute }
+15 to Dexterity
`);
    const wPlan = buildSmartStashPlan(weapon, BASE_OPTS);
    expect(wPlan.kind).toBe("trade-search");
    const wActive = wPlan.stats!.filter((f) => !f.disabled).map((f) => f.tradeId[0]);
    expect(wActive).toContain("item.physical_dps");

    const armour = parseItem(`Item Class: Body Armours
Rarity: Rare
Titan Plate
Abyssal Cuirass
--------
Quality: +20% (augmented)
Armour: 780 (augmented)
--------
Item Level: 82
--------
{ Prefix Modifier "Saintly" (Tier: 2) — Life }
+110 to maximum Life
{ Prefix Modifier "of the Spirit" (Tier: 2) — Spirit }
+40 to Spirit
{ Prefix Modifier "Impregnable" (Tier: 2) — Defences, Armour }
90% increased Armour
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+36% to Fire Resistance
{ Suffix Modifier "of the Lost" (Tier: 2) — Chaos, Resistance }
+18% to Chaos Resistance
{ Suffix Modifier "of the Titan" (Tier: 3) — Attribute }
+24 to Strength
`);
    const aPlan = buildSmartStashPlan(armour, BASE_OPTS);
    expect(aPlan.kind).toBe("trade-search");
    expect(aPlan.keptStatCount).toBe(6);
    const aActive = aPlan.stats!.filter((f) => !f.disabled);
    expect(aActive).toHaveLength(5);
    expect(aActive.some((f) => f.tradeId[0] === "item.armour")).toBe(true);
    expect(aActive.some((f) => f.statRef === "+# total maximum Life")).toBe(true);
    expect(aActive.some((f) => f.statRef === "# to Spirit")).toBe(true);
    expect(aActive.some((f) => f.statRef === "#% total to Chaos Resistance")).toBe(true);
    expect(
      aActive.some(
        (f) =>
          f.statRef === "#% total Elemental Resistance" ||
          f.statRef === "+# total to Attributes",
      ),
    ).toBe(true);
  });

  it("includes Desecrated Rarity alongside ES, MS, and Attributes on Mind Track Sekhema Sandals", () => {
    const boots = parseItem(`Item Class: Boots
Rarity: Rare
Mind Track
Sekhema Sandals
--------
Quality: +20% (augmented)
Energy Shield: 304 (augmented)
--------
Requires: Level 80, 108 Int
--------
Sockets: S 
--------
Item Level: 81
--------
18% increased Armour, Evasion and Energy Shield (rune)
--------
{ Prefix Modifier "Unassailable" (Tier: 1) — Energy Shield }
97(92-100)% increased Energy Shield
{ Prefix Modifier "Cheetah's" (Tier: 2) — Speed }
30% increased Movement Speed
{ Prefix Modifier "Glowing" (Tier: 4) — Energy Shield }
+35(31-35) to maximum Energy Shield
{ Fractured Suffix Modifier "of Blood" (Tier: 1) — Elemental, Cold, Ailment }
Cannot be Frozen — Unscalable Value
{ Suffix Modifier "of the Virtuoso" (Tier: 1) — Attribute }
+33(31-33) to Intelligence
{ Desecrated Suffix Modifier "of Archaeology" (Tier: 1) }
16(15-18)% increased Rarity of Items found
--------
Fractured Item
--------
Note: ~b/o 8 divine
`);

    const plan = buildSmartStashPlan(boots, BASE_OPTS);
    expect(plan.kind).toBe("trade-search");
    const active = plan.stats!.filter((f) => !f.disabled);
    expect(active.some((f) => f.tradeId[0] === "item.energy_shield")).toBe(true);
    expect(active.some((f) => f.statRef === "#% increased Movement Speed")).toBe(true);
    expect(active.some((f) => f.statRef === "+# total to Attributes")).toBe(true);
    expect(
      active.some((f) => f.statRef === "#% increased Rarity of Items found"),
    ).toBe(true);
    expect(plan.keptStatLabels.length).toBeGreaterThanOrEqual(4);
  });

  it("supports AssassinCoin, high-tier Djinn Barya, and skips Jewels", () => {
    // 1. AssassinCoin (Prospero's Coin) with no stats -> instant poe.ninja lookup
    const coinItem = createVirtualItem({
      category: ItemCategory.AssassinCoin,
      rarity: ItemRarity.Normal,
      info: {
        name: "Prospero's Coin",
        refName: "Prospero's Coin",
        namespace: "ITEM",
        icon: "",
        tags: [],
        craftable: { category: ItemCategory.AssassinCoin },
      },
    });
    const coinNinja = buildSmartStashPlan(coinItem, {
      ...BASE_OPTS,
      findPrice: () => ({ primaryValue: 0.4 }), // 10c
    });
    expect(coinNinja.kind).toBe("instant-price");
    expect(coinNinja.instantChaosPrice).toBeCloseTo(10, 5);

    const coinTrade = buildSmartStashPlan(coinItem, {
      ...BASE_OPTS,
      findPrice: () => null,
    });
    expect(coinTrade.kind).toBe("trade-search");

    // 2. High-tier 4-point Djinn Barya -> trade-search; low-tier 2-point -> skip
    const highBarya = parseItem(`Item Class: Trial Coins
Rarity: Currency
Djinn Barya
--------
Area Level: 80
Number of Trials: 4
`);
    expect(buildSmartStashPlan(highBarya, BASE_OPTS).kind).toBe("trade-search");

    const lowBarya = parseItem(`Item Class: Trial Coins
Rarity: Currency
Djinn Barya
--------
Area Level: 50
Number of Trials: 2
`);
    expect(buildSmartStashPlan(lowBarya, BASE_OPTS).kind).toBe("skip");

    // 3. Magic Jewels -> skipped; low-mod Rare Jewels -> trimmed; 3+ good-mod Rare & Unique Jewels -> trade-search
    const magicJewel = parseItem(`Item Class: Jewels
Rarity: Magic
Ruby Jewel
--------
Item Level: 75
--------
{ Prefix Modifier "Glowing" (Tier: 1) }
14(10-15)% increased maximum Energy Shield
{ Suffix Modifier "of Destruction" (Tier: 1) }
24(15-25)% increased Critical Damage Bonus
`);
    const magicJewelPlan = buildSmartStashPlan(magicJewel, BASE_OPTS);
    expect(magicJewelPlan.kind).toBe("skip");
    expect(magicJewelPlan.reason).toBe("Normal/Magic jewel");

    const emptyRareJewel = createVirtualItem({
      category: ItemCategory.Jewel,
      rarity: ItemRarity.Rare,
      info: {
        name: "Ruby",
        refName: "Ruby",
        namespace: "ITEM",
        icon: "",
        tags: [],
        craftable: { category: ItemCategory.Jewel },
      },
    });
    const emptyRareJewelPlan = buildSmartStashPlan(emptyRareJewel, BASE_OPTS);
    expect(emptyRareJewelPlan.kind).toBe("trimmed");

    const goodRareJewel = parseItem(`Item Class: Jewels
Rarity: Rare
Maelström Heart
Sapphire
--------
Item Level: 72
--------
{ Prefix Modifier "Glowing" (Tier: 1) }
15(10-15)% increased maximum Energy Shield
{ Prefix Modifier "Mana" (Tier: 1) }
6(5-6)% of Damage is taken from Mana before Life
{ Suffix Modifier "of Arcana" (Tier: 1) }
8(8-12)% increased Spell Damage
{ Suffix Modifier "of Regrowth" (Tier: 1) }
8(8-12)% increased Mana Regeneration Rate
--------
Corrupted
`);
    const goodRareJewelPlan = buildSmartStashPlan(goodRareJewel, BASE_OPTS);
    expect(goodRareJewelPlan.kind).toBe("trade-search");
    expect(goodRareJewelPlan.keptStatCount).toBe(4);
  });

  it("handles special uniques, meta rare stats, exact integer skill levels, and relaxation fallbacks", () => {
    // 1. Twice-corrupted + 2-socket + corrupted enchant Crown of Eyes -> trade-search (not poe.ninja floor)
    const crown = parseItem(`Item Class: Helmets
Rarity: Unique
Crown of Eyes
Vermeil Circlet
--------
Quality: +20% (augmented)
Energy Shield: 194 (augmented)
--------
Sockets: S S 
--------
Item Level: 80
--------
{ Corruption Enhancement }
+1 to Level of all Minion Skills
--------
{ Unique Modifier }
138(100-140)% increased Energy Shield
{ Unique Modifier }
+151(150-200) to Accuracy Rating
{ Unique Modifier }
+13(10-15) to all Attributes
{ Unique Modifier }
-10% to Fire Resistance
{ Unique Modifier }
Increases and Reductions to Spell damage also apply to Attacks
--------
Twice Corrupted
`);
    const crownPlan = buildSmartStashPlan(crown, {
      ...BASE_OPTS,
      findPrice: () => ({ primaryValue: 0.2 }), // 5c floor
    });
    expect(crownPlan.kind).toBe("trade-search");
    expect(crownPlan.filters?.augmentSockets?.disabled).toBe(false);
    expect(crownPlan.filters?.augmentSockets?.value).toBe(2);
    expect(
      crownPlan.stats!.some(
        (f) => !f.disabled && f.statRef === "# to Level of all Minion Skills",
      ),
    ).toBe(true);

    // 2. Amulet +3 Projectile Skills keeps exact min=3 (never degraded to 2) + Quality of all Skills + Mana
    const ammy = parseItem(`Item Class: Amulets
Rarity: Rare
Sorrow Choker
Amber Amulet
--------
Item Level: 77
--------
{ Implicit Modifier }
+15 to Strength
--------
{ Fractured Prefix Modifier "Archmage's" (Tier: 1) }
8(6-8)% increased maximum Mana
{ Prefix Modifier "Zaffre" (Tier: 3) }
+155(150-164) to maximum Mana
{ Suffix Modifier "of the Sniper" (Tier: 1) }
+3 to Level of all Projectile Skills
{ Desecrated Suffix Modifier "of Perfection" (Tier: 1) }
+5(4-5)% to Quality of all Skills
--------
Fractured Item
`);
    const ammyPlan = buildSmartStashPlan(ammy, BASE_OPTS);
    expect(ammyPlan.kind).toBe("trade-search");
    const projSkill = ammyPlan.stats!.find(
      (f) => f.statRef === "# to Level of all Projectile Skills",
    );
    expect(projSkill?.disabled).toBe(false);
    expect(projSkill?.roll?.min).toBe(3);
    const qualSkill = ammyPlan.stats!.find(
      (f) => f.statRef === "#% to Quality of all Skills",
    );
    expect(qualSkill?.disabled).toBe(false);
    expect(qualSkill?.roll?.min).toBe(5);

    // 3. Prospero's Coin enables BOTH mods with softened rolls and relaxes cleanly on step 1 & 2
    const coin = parseItem(`Item Class: Assassin Coins
Rarity: Magic
Prospero's Coin - Maligaro's Perfection
--------
Item Level: 82
--------
{ Prefix Modifier (Tier: 1) }
31(20-40)% increased Stun Threshold
{ Suffix Modifier "- Maligaro's Perfection" (Tier: 1) }
43(40-50)% Surpassing chance to extract an additional Impale
--------
Corrupted
`);
    const coinPlan = buildSmartStashPlan(coin, BASE_OPTS);
    expect(coinPlan.kind).toBe("trade-search");
    const coinActive = coinPlan.stats!.filter((f) => !f.disabled);
    expect(coinActive).toHaveLength(2);
    expect(coinActive[0].roll!.min!).toBeLessThan(31);
    expect(coinActive[1].roll!.min!).toBeLessThan(43);

    const coinRelax1 = relaxSmartStashPlan(coin, coinPlan, 1);
    expect(coinRelax1).not.toBeNull();
    expect(
      coinRelax1!.stats.filter((f) => !f.disabled).every((f) => f.roll?.min == null),
    ).toBe(true);
    const coinRelax2 = relaxSmartStashPlan(coin, coinPlan, 2);
    expect(coinRelax2).not.toBeNull();
    expect(coinRelax2!.stats.filter((f) => !f.disabled)).toHaveLength(1);
  });

  it("prioritizes Runemastered variant implicits over defences and skips Intelligence Requirement downside", () => {
    const twistedEmpyrean = parseItem(`Item Class: Two Hand Maces
Rarity: Unique
Twisted Empyrean
Runemastered Aberrant Sledge
--------
Quality: +20% (augmented)
Physical Damage: 150-320 (augmented)
Cold Damage: 170-360
Critical Hit Chance: 5.00%
Attacks per Second: 1.20
--------
Requires: Level 70, 163 Str
--------
Item Level: 82
--------
{ Implicit Modifier }
Skills which create Fissures have a 50% chance to create an additional Fissure
--------
{ Unique Modifier }
90(80-100)% increased Physical Damage
`);
    const tePlan = buildSmartStashPlan(twistedEmpyrean, BASE_OPTS);
    expect(tePlan.kind).toBe("trade-search");
    const fissureFilter = tePlan.stats!.find(
      (f) =>
        f.statRef ===
        "Skills which create Fissures have a #% chance to create an additional Fissure",
    );
    expect(fissureFilter?.tag).toBe(FilterTag.Variant);
    expect(fissureFilter?.disabled).toBe(false);
    expect(fissureFilter?.roll?.min).toBe(50);

    const keeper = parseItem(`Item Class: Helmets
Rarity: Unique
Keeper of the Arc
Runemastered Spiritbone Crown
--------
Armour: 116
Energy Shield: 32
Runic Ward: 113
--------
Requires: Level 70, 250 Int
--------
Item Level: 82
--------
{ Implicit Modifier }
40(25-50)% increased Runic Ward Regeneration Rate
+250 Intelligence Requirement
100% reduced Duration of Curses on you
--------
{ Unique Modifier }
+100 to maximum Mana
`);
    const keeperPlan = buildSmartStashPlan(keeper, BASE_OPTS);
    expect(keeperPlan.kind).toBe("trade-search");
    const active = keeperPlan.stats!.filter((f) => !f.disabled);
    expect(
      active.some(
        (f) => f.statRef === "#% increased Duration of Curses on you",
      ),
    ).toBe(true);
    expect(
      active.some(
        (f) => f.statRef === "#% increased Runic Ward Regeneration Rate",
      ),
    ).toBe(true);
    expect(
      active.some((f) => f.statRef === "# Intelligence Requirement"),
    ).toBe(false);
  });
});

describe("stash pricing valuation & rate-limit headroom", () => {
  it("collapses duplicate accounts, avoids double-shifting, respects instant buyouts, and excludes own listings", () => {
    const rates = { chaos: 25, exalted: 350 };
    // Non-buyout (whisper) market with 1c fixer -> drops 1c without double-shifting past 20c
    const whisperPrice = estimatePriceInChaos(
      [
        { accountName: "fixer", priceAmount: 1, priceCurrency: "chaos" },
        { accountName: "fixer", priceAmount: 2, priceCurrency: "chaos" },
        { accountName: "s1", priceAmount: 18, priceCurrency: "chaos" },
        { accountName: "s2", priceAmount: 20, priceCurrency: "chaos" },
        { accountName: "s3", priceAmount: 1, priceCurrency: "divine" },
        { accountName: "s4", priceAmount: 30, priceCurrency: "chaos" },
      ],
      rates,
    );
    expect(whisperPrice).toBeCloseTo(20, 5);

    // Instant buyout (securable): 2 sellers at 7c vs 1 div -> 7c (never inflated to 1 div!)
    const buyoutTwoAt7c = estimatePriceInChaos(
      [
        { accountName: "a1", priceAmount: 7, priceCurrency: "chaos", isInstantBuyout: true, relativeDate: "5 minutes ago" },
        { accountName: "a2", priceAmount: 7, priceCurrency: "chaos", isInstantBuyout: true, relativeDate: "1 hour ago" },
        { accountName: "a3", priceAmount: 1, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "2 hours ago" },
        { accountName: "a4", priceAmount: 1, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "3 hours ago" },
      ],
      rates,
    );
    expect(buyoutTwoAt7c).toBeCloseTo(7, 5);

    // Instant buyout: 1 unsold listing at 7c (2h ago) vs 1 div -> 7c (not 1 div!)
    const buyoutOneUnsold7c = estimatePriceInChaos(
      [
        { accountName: "a1", priceAmount: 7, priceCurrency: "chaos", isInstantBuyout: true, relativeDate: "2 hours ago" },
        { accountName: "a2", priceAmount: 1, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "2 hours ago" },
        { accountName: "a3", priceAmount: 1, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "3 hours ago" },
      ],
      rates,
    );
    expect(buyoutOneUnsold7c).toBeCloseTo(7, 5);

    // Instant buyout: brand-new 1-minute snipe typo (1c vs 25c) is still ignored -> 25c
    const buyoutFreshTypo = estimatePriceInChaos(
      [
        { accountName: "typo", priceAmount: 1, priceCurrency: "chaos", isInstantBuyout: true, relativeDate: "1 minute ago" },
        { accountName: "s1", priceAmount: 1, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "2 hours ago" },
        { accountName: "s2", priceAmount: 1, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "3 hours ago" },
      ],
      rates,
    );
    expect(buyoutFreshTypo).toBeCloseTo(25, 5);

    // Instant buyout: multi-divine market ignores lone low outlier (3d vs 8d, 8d, 10d -> 8d)
    const buyoutMultiDiv = estimatePriceInChaos(
      [
        { accountName: "low", priceAmount: 3, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "4 hours ago" },
        { accountName: "s1", priceAmount: 8, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "2 hours ago" },
        { accountName: "s2", priceAmount: 8, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "3 hours ago" },
        { accountName: "s3", priceAmount: 10, priceCurrency: "divine", isInstantBuyout: true, relativeDate: "1 day ago" },
      ],
      rates,
    );
    expect(buyoutMultiDiv).toBeCloseTo(200, 5); // 8d * 25c = 200c

    // Own listing (isMine) excluded when external sellers exist
    const excludeMine = estimatePriceInChaos(
      [
        { accountName: "me", priceAmount: 1, priceCurrency: "divine", isMine: true, isInstantBuyout: true },
        { accountName: "other1", priceAmount: 7, priceCurrency: "chaos", isInstantBuyout: true, relativeDate: "1 hour ago" },
        { accountName: "other2", priceAmount: 8, priceCurrency: "chaos", isInstantBuyout: true, relativeDate: "2 hours ago" },
      ],
      rates,
    );
    expect(excludeMine).toBeCloseTo(7.5, 5);

    expect(formatShortChaosPrice(12.4, rates)).toBe("12c");
    expect(formatShortChaosPrice(25, rates)).toBe("1d");
    expect(formatShortChaosPrice(37.5, rates)).toBe("1.5d");
  });

  it("reserves conservative headroom while allowing bootstrap max<=2 limiters", () => {
    expect(hasRateLimitHeadroom([{ max: 1, available: 1 }])).toBe(true);
    expect(hasRateLimitHeadroom([{ max: 1, available: 0 }])).toBe(false);
    // max=10 -> reserve ceil(3.5)=4 -> need available >= 5
    expect(hasRateLimitHeadroom([{ max: 10, available: 5 }])).toBe(true);
    expect(hasRateLimitHeadroom([{ max: 10, available: 4 }])).toBe(false);
    // max=5 -> reserve max(2, ceil(1.75))=2 -> need available >= 3
    expect(hasRateLimitHeadroom([{ max: 5, available: 3 }])).toBe(true);
    expect(hasRateLimitHeadroom([{ max: 5, available: 2 }])).toBe(false);
  });
});

describe("stash grid detector", () => {
  it("distinguishes 12x12 vs 24x24 grids and finds occupied cells", () => {
    const size = 240;
    const makeGrid = (cells: 12 | 24) => {
      const buf = Buffer.alloc(size * size * 4);
      // Dark stash background (RGB ~12,12,14)
      for (let i = 0; i < size * size; i++) {
        buf[i * 4] = 14;
        buf[i * 4 + 1] = 12;
        buf[i * 4 + 2] = 12;
        buf[i * 4 + 3] = 255;
      }
      // Bright gridlines
      for (let k = 0; k <= cells; k++) {
        const pos = Math.min(size - 1, Math.round((k * size) / cells));
        for (let t = 0; t < size; t++) {
          const hOff = (pos * size + t) * 4;
          const vOff = (t * size + pos) * 4;
          buf[hOff] = buf[hOff + 1] = buf[hOff + 2] = 95;
          buf[vOff] = buf[vOff + 1] = buf[vOff + 2] = 95;
        }
      }
      return buf;
    };

    const rect = { x: 0, y: 0, width: size, height: size };
    const buf12 = makeGrid(12);
    const buf24 = makeGrid(24);
    expect(detectStashGridSize(buf12, size, size, rect, "auto")).toBe(12);
    expect(detectStashGridSize(buf24, size, size, rect, "auto")).toBe(24);

    // Paint bright item icon into (col=2, row=1) of the 12x12 grid
    for (let y = 24; y <= 36; y++) {
      for (let x = 44; x <= 56; x++) {
        const off = (y * size + x) * 4;
        buf12[off] = 60;
        buf12[off + 1] = 160;
        buf12[off + 2] = 220;
      }
    }
    const occupied = detectOccupiedCells(buf12, size, size, rect, 12);
    expect(occupied).toEqual([{ col: 2, row: 1 }]);

    // Height-proportional default rect works across 16:9 and 21:9
    const r1080 = computeStashGridRect(1920, 1080, null);
    const rUltra = computeStashGridRect(3440, 1440, null);
    expect(r1080.width).toBe(r1080.height);
    expect(rUltra.width).toBe(rUltra.height);
  });

  it("reports 0 occupied cells on bright/HDR empty grids (luma ~46) and all cells on a 100%-full grid", () => {
    const size = 240;
    const rect = { x: 0, y: 0, width: size, height: size };

    // Bright HDR empty stash background (RGB ~46,44,49) with subtle grain
    const brightEmpty = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const noise = ((x * 17 + y * 31) % 7) - 3;
        const off = (y * size + x) * 4;
        brightEmpty[off] = 49 + noise;
        brightEmpty[off + 1] = 44 + noise;
        brightEmpty[off + 2] = 46 + noise;
        brightEmpty[off + 3] = 255;
      }
    }
    expect(detectOccupiedCells(brightEmpty, size, size, rect, 12)).toEqual([]);

    // 100%-full grid where every cell contains a high-contrast item icon
    const fullGrid = Buffer.alloc(size * size * 4);
    const cell = size / 12;
    for (let row = 0; row < 12; row++) {
      for (let col = 0; col < 12; col++) {
        for (let y = row * cell; y < (row + 1) * cell; y++) {
          for (let x = col * cell; x < (col + 1) * cell; x++) {
            const off = (y * size + x) * 4;
            const lx = x - col * cell;
            const ly = y - row * cell;
            const isIcon = lx >= 6 && lx <= 14 && ly >= 6 && ly <= 14;
            fullGrid[off] = isIcon ? 40 : 12;
            fullGrid[off + 1] = isIcon ? 150 : 12;
            fullGrid[off + 2] = isIcon ? 210 : 14;
            fullGrid[off + 3] = 255;
          }
        }
      }
    }
    expect(detectOccupiedCells(fullGrid, size, size, rect, 12)).toHaveLength(144);
  });

  it("detects flat low-variance blue/red diagonal-item corners without letting them poison textured empty background", () => {
    const size = 240;
    const cell = size / 12;
    const rect = { x: 0, y: 0, width: size, height: size };
    const buf = Buffer.alloc(size * size * 4);

    // Fill all 144 cells with neutral-grey textured clover empty background (RGB ~6, std ~3.2)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const clover = (x + y) % 3 === 0 ? 11 : 4;
        const off = (y * size + x) * 4;
        buf[off] = clover;
        buf[off + 1] = clover;
        buf[off + 2] = clover;
        buf[off + 3] = 255;
      }
    }

    // Paint 16 flat low-variance dark-blue/dark-red item corners (std ~0.5 < empty clover std!)
    // so they exceed 10% of the grid (14 cells) and would poison a variance-only background sample.
    const paintFlatCell = (col: number, row: number, r: number, g: number, b: number) => {
      for (let y = row * cell; y < (row + 1) * cell; y++) {
        for (let x = col * cell; x < (col + 1) * cell; x++) {
          const off = (y * size + x) * 4;
          buf[off] = b;
          buf[off + 1] = g;
          buf[off + 2] = r;
          buf[off + 3] = 255;
        }
      }
    };
    const expected: Array<{ col: number; row: number }> = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const isRed = r >= 2;
        paintFlatCell(c, r, isRed ? 41 : 4, isRed ? 11 : 4, isRed ? 21 : 30);
        expected.push({ col: c, row: r });
      }
    }

    const detected = detectOccupiedCells(buf, size, size, rect, 12);
    expect(detected).toEqual(expected);
  });

  it("auto-aligns to a folder-shifted 12x12 stash grid and falls back cleanly on blank frames", () => {
    const W = 1280;
    const H = 720;
    const trueS = Math.round(0.56 * H); // 403
    const trueX = Math.round(0.025 * H); // 18
    const trueY = Math.round(0.165 * H); // 119 (shifted down for folder tab)

    const buf = Buffer.alloc(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      buf[i * 4] = 16;
      buf[i * 4 + 1] = 15;
      buf[i * 4 + 2] = 15;
      buf[i * 4 + 3] = 255;
    }
    for (let k = 0; k <= 12; k++) {
      const gx = Math.round(trueX + (k * trueS) / 12);
      const gy = Math.round(trueY + (k * trueS) / 12);
      for (let t = trueY; t <= trueY + trueS; t++) {
        const off = (t * W + gx) * 4;
        buf[off] = buf[off + 1] = buf[off + 2] = 110;
      }
      for (let t = trueX; t <= trueX + trueS; t++) {
        const off = (gy * W + t) * 4;
        buf[off] = buf[off + 1] = buf[off + 2] = 110;
      }
    }

    const aligned = autoAlignStashGridRect(buf, W, H, null);
    expect(Math.abs(aligned.x - trueX)).toBeLessThanOrEqual(3);
    expect(Math.abs(aligned.y - trueY)).toBeLessThanOrEqual(3);
    expect(Math.abs(aligned.width - trueS)).toBeLessThanOrEqual(4);

    // Flat blank frame falls back to computeStashGridRect
    const blank = Buffer.alloc(W * H * 4, 20);
    expect(autoAlignStashGridRect(blank, W, H, null)).toEqual(
      computeStashGridRect(W, H, null),
    );
  });

  it("detects hover tooltips inside the sidebar and right of col 11 on bright and dark backgrounds", () => {
    const W = 1280;
    const H = 720;
    const fillRect = (
      buf: Buffer,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      r: number,
      g: number,
      b: number,
    ) => {
      for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
        for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
          const off = (y * W + x) * 4;
          buf[off] = b;
          buf[off + 1] = g;
          buf[off + 2] = r;
          buf[off + 3] = 255;
        }
      }
    };

    // Negative: only pixels inside the 52x52 cursor exclusion box changed
    const baseDark = Buffer.alloc(W * H * 4);
    fillRect(baseDark, 0, 0, W, H, 18, 18, 20);
    const cursorOnly = Buffer.from(baseDark);
    fillRect(cursorOnly, 180, 180, 210, 210, 240, 240, 240);
    expect(
      hasHoverTooltip(
        baseDark,
        cursorOnly,
        W,
        H,
        { x: 180, y: 180, width: 32, height: 32 },
        { x: 196, y: 196 },
      ),
    ).toBe(false);

    // Positive 1: tooltip inside left stash sidebar
    const hoverSidebar = Buffer.from(baseDark);
    fillRect(hoverSidebar, 240, 160, 380, 280, 200, 180, 120);
    expect(
      hasHoverTooltip(
        baseDark,
        hoverSidebar,
        W,
        H,
        { x: 180, y: 180, width: 32, height: 32 },
        { x: 196, y: 196 },
      ),
    ).toBe(true);

    // Positive 2: col-11 tooltip extending right over a BRIGHT hideout
    const col11Cell = { x: Math.round(0.56 * H), y: 180, width: 35, height: 35 };
    const brightWorld = Buffer.alloc(W * H * 4);
    fillRect(brightWorld, 0, 0, W, H, 150, 140, 120);
    const brightWithTooltip = Buffer.from(brightWorld);
    // Dark tooltip backdrop covering right-of-cell zone
    fillRect(
      brightWithTooltip,
      col11Cell.x + col11Cell.width + 6,
      col11Cell.y - 40,
      col11Cell.x + col11Cell.width + 180,
      col11Cell.y + 120,
      12,
      12,
      14,
    );
    expect(
      hasHoverTooltip(
        brightWorld,
        brightWithTooltip,
        W,
        H,
        col11Cell,
        { x: col11Cell.x + 17, y: col11Cell.y + 17 },
      ),
    ).toBe(true);

    // Positive 3: col-11 tooltip extending right over a DARK hideout (bright text lines)
    const darkWithTooltip = Buffer.from(baseDark);
    const tx0 = col11Cell.x + col11Cell.width + 10;
    for (let line = 0; line < 6; line++) {
      fillRect(
        darkWithTooltip,
        tx0,
        col11Cell.y + line * 16,
        tx0 + 140,
        col11Cell.y + line * 16 + 8,
        220,
        200,
        140,
      );
    }
    expect(
      hasHoverTooltip(
        baseDark,
        darkWithTooltip,
        W,
        H,
        col11Cell,
        { x: col11Cell.x + 17, y: col11Cell.y + 17 },
      ),
    ).toBe(true);
  });

  it("migrates forkConfigVersion 2 -> 3 and strips transient stash calibration flags", async () => {
    const actualConfig =
      await vi.importActual<typeof ConfigModule>("@/web/Config");
    const legacy = actualConfig.defaultConfig();
    legacy.forkConfigVersion = 2;
    legacy.widgets = legacy.widgets.filter(
      (w) => w.wmType !== "stash-price-check",
    );

    const upgraded = actualConfig.__testExports.upgradeConfig(legacy);
    expect(upgraded.forkConfigVersion).toBe(4);
    const widget = upgraded.widgets.find(
      (w) => w.wmType === "stash-price-check",
    ) as
      | {
          minPriceThresholdChaos?: number;
          paceSeconds?: number;
          showBelowThreshold?: boolean;
          hoverDelayMs?: number;
          wmFlags: string[];
          wmWants: string;
        }
      | undefined;
    expect(widget).toBeDefined();
    expect(widget?.minPriceThresholdChaos).toBe(5);
    expect(widget?.paceSeconds).toBe(14);
    expect(widget?.showBelowThreshold).toBe(true);
    expect(widget?.hoverDelayMs).toBe(45);

    // Also verify v3 -> v4 migration upgrades existing hoverDelayMs=38 and showBelowThreshold=false
    const v3 = actualConfig.defaultConfig();
    v3.forkConfigVersion = 3;
    const v3Widget = v3.widgets.find(
      (w) => w.wmType === "stash-price-check",
    ) as unknown as { showBelowThreshold: boolean; hoverDelayMs: number };
    v3Widget.showBelowThreshold = false;
    v3Widget.hoverDelayMs = 38;
    const migratedV4 = actualConfig.__testExports.upgradeConfig(v3);
    expect(migratedV4.forkConfigVersion).toBe(4);
    const migratedWidget = migratedV4.widgets.find(
      (w) => w.wmType === "stash-price-check",
    ) as unknown as { showBelowThreshold: boolean; hoverDelayMs: number };
    expect(migratedWidget.showBelowThreshold).toBe(true);
    expect(migratedWidget.hoverDelayMs).toBe(45);

    widget!.wmFlags.push("stash-check::calibrating");
    widget!.wmWants = "show";
    const reloaded = actualConfig.__testExports.upgradeConfig(upgraded);
    const reloadedWidget = reloaded.widgets.find(
      (w) => w.wmType === "stash-price-check",
    )!;
    expect(reloadedWidget.wmFlags).not.toContain("stash-check::calibrating");
    expect(reloadedWidget.wmWants).toBe("hide");
  });
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(ticks = 20) {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

function makeRareRingClipboard(
  baseName:
    | "Sapphire Ring"
    | "Amethyst Ring"
    | "Emerald Ring"
    | "Gold Ring"
    | "Iron Ring" = "Sapphire Ring",
  fireRes = 36,
): string {
  const implicitByBase: Record<string, string> = {
    "Sapphire Ring": "+24% to Cold Resistance",
    "Amethyst Ring": "+11% to Chaos Resistance",
    "Emerald Ring": "+120 to Accuracy Rating",
    "Gold Ring": "12% increased Rarity of Items found",
    "Iron Ring": "Adds 1 to 4 Physical Damage to Attacks",
  };
  return `Item Class: Rings
Rarity: Rare
Storm Band
${baseName}
--------
Item Level: 80
--------
${implicitByBase[baseName]}
--------
{ Prefix Modifier "Flaming" (Tier: 2) — Damage, Elemental, Fire }
Adds 20 to 40 Fire damage to Attacks
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+${fireRes}% to Fire Resistance
{ Suffix Modifier "of the Storm" (Tier: 3) — Elemental, Lightning, Resistance }
+28% to Lightning Resistance
{ Suffix Modifier "of the Magpie" (Tier: 3) — Drop }
+18% increased Rarity of Items found
`;
}

const UNIQUE_RING_CLIPBOARD = `Item Class: Rings
Rarity: Unique
Polcirkeln
Sapphire Ring
--------
Item Level: 75
--------
+24% to Cold Resistance
--------
+30 to Strength
`;

function makeResult(
  id: string,
  chaosPrice: number,
  accountName = "seller1",
): PricingResult {
  return {
    id,
    accountName,
    accountStatus: "online",
    ign: accountName,
    hasNote: false,
    priceAmount: chaosPrice,
    priceCurrency: "chaos",
    gone: false,
    isMine: false,
    isInstantBuyout: true,
    relativeDate: "2 hours ago",
  };
}

function makeSnapshot(
  items: Array<{ col: number; row: number; clipboard: string }>,
  gridSize: 12 | 24 = 12,
  region = { x: 0.02, y: 0.13, width: 0.33, height: 0.58 },
): StashSnapshotResult {
  return { cancelled: false, elapsedMs: 100, gridSize, region, items };
}

function createTestHarness(overrides?: Partial<StashPriceCheckDeps>) {
  let clock = 100_000;
  const searchCalls: Array<{
    tabLabel: string | null;
    checkingName: string | null;
    deferred: Deferred<SearchResult>;
  }> = [];
  const fetchCalls: Array<{
    queryId: string;
    ids: string[];
    tabLabel: string | null;
    checkingName: string | null;
    deferred: Deferred<PricingResult[]>;
  }> = [];
  const snapshotActions: Array<"snapshot" | "cancel"> = [];
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>();

  const store = createStashPriceCheckStore({
    now: () => clock,
    requestTimeoutMs: 0,
    sleep: async (ms) => {
      clock += ms;
    },
    hasHeadroom: () => true,
    getWidget: () => ({
      wmId: 3,
      wmType: "stash-price-check",
      wmTitle: "{icon=fa-boxes}",
      wmWants: "hide",
      wmZorder: null,
      wmFlags: ["menu::skip"],
      minPriceThresholdChaos: 5,
      gridMode: "auto",
      paceSeconds: 5,
      showBelowThreshold: true,
      showCompletionToast: true,
      snapshotKey: null,
      toggleOverlayKey: null,
      hoverDelayMs: 45,
      customRegion: null,
    }),
    getPriceCheckConfig: () =>
      ({
        wmId: 1,
        wmType: "price-check",
        wmTitle: "",
        wmWants: "hide",
        wmZorder: "exclusive",
        wmFlags: ["hide-on-blur", "menu::skip"],
        defaultAllSelected: false,
        listingType: "securable",
        defaultCurrency: null,
      }) as unknown as PriceCheckWidget,
    getAccountName: () => "my-account",
    getLeague: () => "Standard",
    getRates: () => ({ chaos: 25, exalted: 350 }),
    findPrice: (q) =>
      q.name === "Polcirkeln" ? { primaryValue: 0.6 } : null,
    queuePricesFetch: () => {},
    sendSnapshotAction: (action) => {
      snapshotActions.push(action);
    },
    onHostEvent: (name, cb) => {
      const list = eventHandlers.get(name) ?? [];
      list.push(cb as (payload: unknown) => void);
      eventHandlers.set(name, list);
    },
    requestTradeResultList: () => {
      const deferred = createDeferred<SearchResult>();
      searchCalls.push({
        tabLabel: store.processingTab.value?.label ?? null,
        checkingName: store.checkingName.value,
        deferred,
      });
      return deferred.promise;
    },
    requestResults: (queryId, ids) => {
      const deferred = createDeferred<PricingResult[]>();
      fetchCalls.push({
        queryId,
        ids,
        tabLabel: store.processingTab.value?.label ?? null,
        checkingName: store.checkingName.value,
        deferred,
      });
      return deferred.promise;
    },
    ...overrides,
  });

  function emitHost<Name extends IpcEvent["name"]>(
    name: Name,
    payload: IpcEventPayload<Name>,
  ) {
    for (const handler of eventHandlers.get(name) ?? []) {
      handler(payload);
    }
  }

  return {
    store,
    searchCalls,
    fetchCalls,
    snapshotActions,
    emitHost,
    getClock: () => clock,
  };
}

describe("stash multi-tab queue", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("processes tabs in strict FIFO order and announces the next tab on completion", async () => {
    const h = createTestHarness();

    h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Sapphire Ring", 36) },
        { col: 1, row: 0, clipboard: makeRareRingClipboard("Amethyst Ring", 38) },
      ]),
    );
    await flushMicrotasks();

    expect(h.searchCalls).toHaveLength(1);
    expect(h.searchCalls[0].tabLabel).toBe("Tab 1");
    expect(h.searchCalls[0].checkingName).toBe("Sapphire Ring");

    // Snapshot Tab 2 while Tab 1 is mid-request
    h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Emerald Ring", 40) },
      ]),
    );
    await flushMicrotasks();

    expect(h.store.tabs.value).toHaveLength(2);
    expect(h.store.tabs.value[0].queueState).toBe("processing");
    expect(h.store.tabs.value[1].queueState).toBe("queued");
    expect(h.store.queuedTabCount.value).toBe(1);
    expect(h.store.completionToast.value).toContain("Tab 2 queued behind Tab 1");
    // Strictly one trade request in flight
    expect(h.searchCalls).toHaveLength(1);

    // Finish Tab 1 item 1
    h.searchCalls[0].deferred.resolve({ id: "s1", total: 2, result: ["a", "b"] });
    await flushMicrotasks();
    h.fetchCalls[0].deferred.resolve([
      makeResult("a", 10, "s1"),
      makeResult("b", 12, "s2"),
    ]);
    await flushMicrotasks();

    // Must move to Tab 1 item 2 (not Tab 2)
    expect(h.searchCalls).toHaveLength(2);
    expect(h.searchCalls[1].tabLabel).toBe("Tab 1");
    expect(h.searchCalls[1].checkingName).toBe("Amethyst Ring");

    // Finish Tab 1 item 2 -> toast announces Tab 1 done & starting Tab 2
    h.searchCalls[1].deferred.resolve({ id: "s2", total: 2, result: ["c", "d"] });
    await flushMicrotasks();
    h.fetchCalls[1].deferred.resolve([
      makeResult("c", 20, "s3"),
      makeResult("d", 22, "s4"),
    ]);
    await flushMicrotasks();

    expect(h.store.tabs.value[0].queueState).toBe("done");
    expect(h.store.tabs.value[0].hitCount).toBe(2);
    expect(h.store.completionToast.value).toContain("Tab 1 done (2 items)");
    expect(h.store.completionToast.value).toContain("— starting Tab 2");

    // Now Tab 2 starts and finishes
    expect(h.searchCalls).toHaveLength(3);
    expect(h.searchCalls[2].tabLabel).toBe("Tab 2");
    expect(h.searchCalls[2].checkingName).toBe("Emerald Ring");
    expect(h.store.tabs.value[1].queueState).toBe("processing");

    h.searchCalls[2].deferred.resolve({ id: "s3", total: 2, result: ["e", "f"] });
    await flushMicrotasks();
    h.fetchCalls[2].deferred.resolve([
      makeResult("e", 30, "s5"),
      makeResult("f", 32, "s6"),
    ]);
    await flushMicrotasks();

    expect(h.store.tabs.value[1].queueState).toBe("done");
    expect(h.store.tabs.value[1].hitCount).toBe(1);
    expect(h.store.isProcessing.value).toBe(false);
    expect(h.store.completionToast.value).toContain("Tab 2 done (1 items)");
    expect(h.store.completionToast.value).not.toContain("starting");
  });

  it("keeps relaxation retries inside Tab 1 before starting Tab 2", async () => {
    const h = createTestHarness();

    h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Sapphire Ring", 36) },
      ]),
    );
    h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Emerald Ring", 38) },
      ]),
    );
    await flushMicrotasks();

    expect(h.searchCalls).toHaveLength(1);
    expect(h.searchCalls[0].tabLabel).toBe("Tab 1");
    expect(h.searchCalls[0].checkingName).toBe("Sapphire Ring");

    // Step 0 returns 0 hits -> relaxes to step 1 within Tab 1
    h.searchCalls[0].deferred.resolve({ id: "empty", total: 0, result: [] });
    await flushMicrotasks();

    expect(h.searchCalls).toHaveLength(2);
    expect(h.searchCalls[1].tabLabel).toBe("Tab 1");
    expect(h.searchCalls[1].checkingName).toBe("Sapphire Ring");

    // Step 1 finds hits and finishes Tab 1
    h.searchCalls[1].deferred.resolve({ id: "relaxed", total: 2, result: ["r1", "r2"] });
    await flushMicrotasks();
    h.fetchCalls[0].deferred.resolve([
      makeResult("r1", 15, "s1"),
      makeResult("r2", 18, "s2"),
    ]);
    await flushMicrotasks();

    expect(h.store.tabs.value[0].queueState).toBe("done");
    expect(h.store.tabs.value[0].hitCount).toBe(1);
    expect(h.searchCalls).toHaveLength(3);
    expect(h.searchCalls[2].tabLabel).toBe("Tab 2");
    expect(h.searchCalls[2].checkingName).toBe("Emerald Ring");
  });

  it("keeps rate-limit retries inside Tab 1 before starting Tab 2", async () => {
    const h = createTestHarness();

    h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Sapphire Ring", 36) },
      ]),
    );
    h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Gold Ring", 38) },
      ]),
    );
    await flushMicrotasks();

    expect(h.searchCalls).toHaveLength(1);
    expect(h.searchCalls[0].checkingName).toBe("Sapphire Ring");

    // Simulate HTTP 429 retry-after error
    h.searchCalls[0].deferred.reject(new Error("Retry after 5 seconds"));
    await flushMicrotasks();

    // Retry must happen for Tab 1 (Sapphire Ring), not Tab 2
    expect(h.searchCalls).toHaveLength(2);
    expect(h.searchCalls[1].tabLabel).toBe("Tab 1");
    expect(h.searchCalls[1].checkingName).toBe("Sapphire Ring");

    h.searchCalls[1].deferred.resolve({ id: "ok", total: 2, result: ["x1", "x2"] });
    await flushMicrotasks();
    h.fetchCalls[0].deferred.resolve([
      makeResult("x1", 9, "s1"),
      makeResult("x2", 11, "s2"),
    ]);
    await flushMicrotasks();

    expect(h.store.tabs.value[0].queueState).toBe("done");
    expect(h.searchCalls).toHaveLength(3);
    expect(h.searchCalls[2].tabLabel).toBe("Tab 2");
    expect(h.searchCalls[2].checkingName).toBe("Gold Ring");
  });

  it("marks instant-priced Tab 2 as done immediately while Tab 1 keeps processing", async () => {
    const h = createTestHarness();

    const tab1 = h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Sapphire Ring", 36) },
      ]),
    );
    await flushMicrotasks();

    h.store.ingestSnapshot(
      makeSnapshot([{ col: 2, row: 3, clipboard: UNIQUE_RING_CLIPBOARD }]),
    );
    await flushMicrotasks();

    expect(h.store.tabs.value[0].queueState).toBe("processing");
    expect(h.store.tabs.value[1].queueState).toBe("done");
    expect(h.store.tabs.value[1].hitCount).toBe(1);
    expect(h.store.completionToast.value).toContain("Tab 2 complete (1 items)");
    expect(h.searchCalls).toHaveLength(1);
    expect(h.searchCalls[0].tabLabel).toBe("Tab 1");

    // Removing the only pending tab immediately clears isProcessing even while Tab 2 remains
    h.store.removeTab(tab1.id);
    expect(h.store.tabs.value).toHaveLength(1);
    expect(h.store.isProcessing.value).toBe(false);
  });

  it("toggles, switches, restores hotkey overlay, and hides overlay during startSnapshot without deleting tabs", async () => {
    const h = createTestHarness();
    const region1 = { x: 0.01, y: 0.12, width: 0.3, height: 0.5 };
    const region2 = { x: 0.03, y: 0.15, width: 0.35, height: 0.6 };

    const tab1 = h.store.ingestSnapshot(
      makeSnapshot(
        [{ col: 0, row: 0, clipboard: UNIQUE_RING_CLIPBOARD }],
        12,
        region1,
      ),
    );
    const tab2 = h.store.ingestSnapshot(
      makeSnapshot(
        [
          { col: 1, row: 1, clipboard: UNIQUE_RING_CLIPBOARD },
          { col: 2, row: 2, clipboard: UNIQUE_RING_CLIPBOARD },
        ],
        24,
        region2,
      ),
    );

    expect(h.store.overlayApplied.value).toBe(false);

    // Show Tab 1
    h.store.toggleTabOverlay(tab1.id);
    expect(h.store.activeTabId.value).toBe(tab1.id);
    expect(h.store.overlayApplied.value).toBe(true);
    expect(h.store.gridSize.value).toBe(12);
    expect(h.store.region.value).toEqual(region1);
    expect(h.store.items.value).toHaveLength(1);
    expect(h.store.items.value[0].id).toMatch(new RegExp(`^${tab1.id}:`));

    // Switch directly to Tab 2
    h.store.toggleTabOverlay(tab2.id);
    expect(h.store.activeTabId.value).toBe(tab2.id);
    expect(h.store.gridSize.value).toBe(24);
    expect(h.store.region.value).toEqual(region2);
    expect(h.store.items.value).toHaveLength(2);
    expect(h.store.items.value[0].id).toMatch(new RegExp(`^${tab2.id}:`));

    // Toggle off and restore via hotkey toggleOverlay()
    h.store.toggleTabOverlay(tab2.id);
    expect(h.store.overlayApplied.value).toBe(false);
    h.store.toggleOverlay();
    expect(h.store.activeTabId.value).toBe(tab2.id);

    // startSnapshot hides active overlay without deleting saved tabs
    h.store.startSnapshot();
    expect(h.store.overlayApplied.value).toBe(false);
    expect(h.store.tabs.value).toHaveLength(2);
    expect(h.snapshotActions).toEqual(["snapshot"]);
  });

  it("does not wipe existing tabs on empty or cancelled snapshot results", () => {
    const h = createTestHarness();
    h.store.attachListeners();

    const tab1 = h.store.ingestSnapshot(
      makeSnapshot([{ col: 0, row: 0, clipboard: UNIQUE_RING_CLIPBOARD }]),
    );
    h.store.toggleTabOverlay(tab1.id);

    h.emitHost(
      "MAIN->OVERLAY::stash-snapshot-result",
      makeSnapshot([]),
    );
    expect(h.store.tabs.value).toHaveLength(1);
    expect(h.store.activeTabId.value).toBe(tab1.id);
    expect(h.store.completionToast.value).toBe("No items found in stash tab");

    h.store.completionToast.value = "Previous toast";
    h.emitHost("MAIN->OVERLAY::stash-snapshot-result", {
      ...makeSnapshot([]),
      cancelled: true,
    });
    expect(h.store.tabs.value).toHaveLength(1);
    expect(h.store.completionToast.value).toBe("Previous toast");
  });

  it("handles removing queued Tab 2, removing active Tab 1 mid-request, and clearAllTabs+resnapshot mid-flight", async () => {
    // (a) Remove queued Tab 2 while Tab 1 runs
    const h1 = createTestHarness();
    h1.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Sapphire Ring", 36) },
      ]),
    );
    const tab2 = h1.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Emerald Ring", 38) },
      ]),
    );
    await flushMicrotasks();

    h1.store.removeTab(tab2.id);
    expect(h1.store.tabs.value).toHaveLength(1);

    h1.searchCalls[0].deferred.resolve({ id: "k1", total: 2, result: ["k1a", "k1b"] });
    await flushMicrotasks();
    h1.fetchCalls[0].deferred.resolve([
      makeResult("k1a", 12, "s1"),
      makeResult("k1b", 14, "s2"),
    ]);
    await flushMicrotasks();

    expect(h1.searchCalls).toHaveLength(1);
    expect(h1.store.tabs.value[0].queueState).toBe("done");
    expect(h1.store.isProcessing.value).toBe(false);

    // (b) Remove actively-processing Tab 1 mid-request while Tab 2 is queued
    const h2 = createTestHarness();
    const activeTab1 = h2.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Sapphire Ring", 36) },
      ]),
    );
    h2.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Amethyst Ring", 40) },
      ]),
    );
    await flushMicrotasks();

    expect(h2.searchCalls[0].checkingName).toBe("Sapphire Ring");
    h2.store.removeTab(activeTab1.id);
    expect(h2.store.tabs.value).toHaveLength(1);
    expect(h2.store.tabs.value[0].label).toBe("Tab 2");

    // Old request resolves after Tab 1 removed -> discarded, loop moves to Tab 2
    h2.searchCalls[0].deferred.resolve({ id: "g1", total: 2, result: ["g1a", "g1b"] });
    await flushMicrotasks();

    expect(h2.fetchCalls).toHaveLength(0);
    expect(h2.searchCalls).toHaveLength(2);
    expect(h2.searchCalls[1].tabLabel).toBe("Tab 2");
    expect(h2.searchCalls[1].checkingName).toBe("Amethyst Ring");

    h2.searchCalls[1].deferred.resolve({ id: "sv1", total: 2, result: ["sv1a", "sv1b"] });
    await flushMicrotasks();
    h2.fetchCalls[0].deferred.resolve([
      makeResult("sv1a", 25, "s1"),
      makeResult("sv1b", 28, "s2"),
    ]);
    await flushMicrotasks();

    expect(h2.store.tabs.value[0].queueState).toBe("done");
    expect(h2.store.tabs.value[0].hitCount).toBe(1);
    expect(h2.store.isProcessing.value).toBe(false);

    // (c) clearAllTabs() mid-request followed immediately by new Tab 1 BEFORE old request settles
    const h3 = createTestHarness();
    h3.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Sapphire Ring", 36) },
      ]),
    );
    await flushMicrotasks();
    expect(h3.searchCalls).toHaveLength(1);

    h3.store.clearAllTabs();
    expect(h3.store.tabs.value).toHaveLength(0);
    expect(h3.store.isProcessing.value).toBe(false);

    // Re-snapshot before old request settles
    h3.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Gold Ring", 42) },
      ]),
    );
    await flushMicrotasks();

    expect(h3.store.isProcessing.value).toBe(true);
    expect(h3.store.tabs.value).toHaveLength(1);
    expect(h3.searchCalls).toHaveLength(1); // still waiting on old request

    // Old request settles -> discarded, loop immediately restarts for Gold Ring
    h3.searchCalls[0].deferred.resolve({ id: "old", total: 2, result: ["o1", "o2"] });
    await flushMicrotasks();

    expect(h3.fetchCalls).toHaveLength(0);
    expect(h3.searchCalls).toHaveLength(2);
    expect(h3.searchCalls[1].checkingName).toBe("Gold Ring");

    h3.searchCalls[1].deferred.resolve({ id: "new", total: 2, result: ["n1", "n2"] });
    await flushMicrotasks();
    h3.fetchCalls[0].deferred.resolve([
      makeResult("n1", 30, "s1"),
      makeResult("n2", 34, "s2"),
    ]);
    await flushMicrotasks();

    expect(h3.store.tabs.value[0].queueState).toBe("done");
    expect(h3.store.tabs.value[0].hitCount).toBe(1);
    expect(h3.store.isProcessing.value).toBe(false);
  });

  it("numbers tabs based on max existing tabNumber + 1 and resets after clearAllTabs", () => {
    const h = createTestHarness();
    const item = [{ col: 0, row: 0, clipboard: UNIQUE_RING_CLIPBOARD }];

    expect(h.store.nextTabNumber.value).toBe(1);
    const t1 = h.store.ingestSnapshot(makeSnapshot(item));
    const t2 = h.store.ingestSnapshot(makeSnapshot(item));
    expect(t1.label).toBe("Tab 1");
    expect(t2.label).toBe("Tab 2");

    // Delete Tab 2 -> next is Tab 2
    h.store.removeTab(t2.id);
    expect(h.store.nextTabNumber.value).toBe(2);
    const t2Again = h.store.ingestSnapshot(makeSnapshot(item));
    expect(t2Again.label).toBe("Tab 2");

    // Delete Tab 1 -> remaining is [Tab 2] -> next is Tab 3
    h.store.removeTab(t1.id);
    expect(h.store.nextTabNumber.value).toBe(3);
    const t3 = h.store.ingestSnapshot(makeSnapshot(item));
    expect(t3.label).toBe("Tab 3");

    // Clear all -> next is Tab 1
    h.store.clearAllTabs();
    expect(h.store.nextTabNumber.value).toBe(1);
  });

  it("times out a stalled trade request instead of freezing subsequent queued items", async () => {
    let callCount = 0;
    const h = createTestHarness({
      requestTimeoutMs: 25,
      requestTradeResultList: () => {
        callCount++;
        if (callCount === 1) {
          return new Promise<SearchResult>(() => {});
        }
        return Promise.resolve({ id: "t2", total: 2, result: ["z1", "z2"] });
      },
      requestResults: () =>
        Promise.resolve([
          makeResult("z1", 18, "s1"),
          makeResult("z2", 20, "s2"),
        ]),
    });

    h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: makeRareRingClipboard("Sapphire Ring", 36) },
        { col: 1, row: 0, clipboard: makeRareRingClipboard("Emerald Ring", 40) },
      ]),
    );
    await flushMicrotasks();

    // First call never resolves -> times out at 25ms and advances cleanly to item 2
    expect(callCount).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    await flushMicrotasks();

    expect(callCount).toBe(2);
    h.store.toggleTabOverlay(h.store.tabs.value[0].id);
    expect(h.store.items.value[0].status).toBe("error");
    expect(h.store.items.value[0].error).toBe("Trade search timed out");
    expect(h.store.items.value[1].status).toBe("priced");
    expect(h.store.items.value[1].chaosPrice).toBeCloseTo(19, 5);
    expect(h.store.isProcessing.value).toBe(false);
  });

  it("deduplicates overlapping sub-cell duplicates of a 2x4 Svalinn while keeping distinct Svalinns", () => {
    const h = createTestHarness();
    const svalinnA = `Item Class: Tower Shields
Rarity: Unique
Svalinn
Crucible Tower Shield
--------
Quality: +20% (augmented)
Armour: 150 (augmented)
--------
Item Level: 82
--------
+10% to Block chance`;
    const svalinnB = `Item Class: Tower Shields
Rarity: Unique
Svalinn
Crucible Tower Shield
--------
Item Level: 81
--------
+12% to Block chance`;

    const tab = h.store.ingestSnapshot(
      makeSnapshot([
        { col: 0, row: 0, clipboard: svalinnA },
        { col: 1, row: 0, clipboard: svalinnA },
        { col: 0, row: 3, clipboard: svalinnA },
        { col: 1, row: 3, clipboard: svalinnA },
        { col: 0, row: 4, clipboard: svalinnB },
        { col: 4, row: 0, clipboard: svalinnA },
      ]),
    );

    expect(tab.items).toHaveLength(3);
    expect(tab.items.map((it) => [it.col, it.row, it.w, it.h])).toEqual([
      [0, 0, 2, 4],
      [0, 4, 2, 4],
      [4, 0, 2, 4],
    ]);
  });
});

describe("stash item footprint resolution and scanning", () => {
  const index = loadItemFootprintIndex("en");

  it("resolves PoE 2 split shield classes, CANNOT_USE_ITEM headers, magic wands, relics, and ores", () => {
    expect(index).not.toBeNull();

    const svalinn = `Item Class: Tower Shields
Rarity: Unique
Svalinn
Crucible Tower Shield
--------
Item Level: 82`;
    expect(resolveClipboardItemFootprint(svalinn, index)).toEqual({
      minW: 2,
      minH: 4,
      maxW: 2,
      maxH: 4,
    });
    expect(resolveClipboardItemFootprint(svalinn, null)).toEqual({
      minW: 2,
      minH: 4,
      maxW: 2,
      maxH: 4,
    });

    const targe = `Item Class: Targes
Rarity: Rare
Storm Guard
Aureate Targe
--------
Item Level: 80`;
    expect(resolveClipboardItemFootprint(targe, index)).toEqual({
      minW: 2,
      minH: 3,
      maxW: 2,
      maxH: 3,
    });

    const crestShield = `Item Class: Crest Shields
Rarity: Rare
Iron Ward
Blazon Crest Shield
--------
Item Level: 80`;
    expect(resolveClipboardItemFootprint(crestShield, index)).toEqual({
      minW: 2,
      minH: 3,
      maxW: 2,
      maxH: 3,
    });

    const redTwoHandSword = `Item Class: Two Hand Swords
Rarity: Unique
You cannot use this item. Its stats will be ignored
--------
Edge of Confluence
Arced Blade
--------
Item Level: 82`;
    expect(resolveClipboardItemFootprint(redTwoHandSword, index)).toEqual({
      minW: 2,
      minH: 4,
      maxW: 2,
      maxH: 4,
    });

    const magicRunicFork = `Item Class: Wands
Rarity: Magic
Runic Fork of Skill
--------
Item Level: 82`;
    expect(resolveClipboardItemFootprint(magicRunicFork, index)).toEqual({
      minW: 2,
      minH: 3,
      maxW: 2,
      maxH: 3,
    });

    const magicSiphoningWand = `Item Class: Wands
Rarity: Magic
Siphoning Wand of Skill
--------
Item Level: 82`;
    expect(resolveClipboardItemFootprint(magicSiphoningWand, index)).toEqual({
      minW: 1,
      minH: 3,
      maxW: 1,
      maxH: 3,
    });

    const incenseRelic = `Item Class: Relics
Rarity: Normal
Incense Relic
--------
Item Level: 80`;
    expect(resolveClipboardItemFootprint(incenseRelic, index)).toEqual({
      minW: 4,
      minH: 1,
      maxW: 4,
      maxH: 1,
    });

    const starlitOre = `Item Class: Stackable Currency
Rarity: Currency
Revered Starlit Ore
--------
Stack Size: 1/1`;
    expect(resolveClipboardItemFootprint(starlitOre, index)).toEqual({
      minW: 2,
      minH: 4,
      maxW: 2,
      maxH: 4,
    });
  });

  it("scans the 8-item SV tab layout (5 Svalinns + 3 red Two Hand Swords) into 8 entries with 8 probes", async () => {
    const placements = [
      {
        col: 0,
        row: 0,
        w: 2,
        h: 4,
        text: `Item Class: Tower Shields\nRarity: Unique\nSvalinn\nCrucible Tower Shield\n--------\nItem Level: 82\n--------\n#1`,
      },
      {
        col: 0,
        row: 4,
        w: 2,
        h: 4,
        text: `Item Class: Tower Shields\nRarity: Unique\nSvalinn\nCrucible Tower Shield\n--------\nItem Level: 82\n--------\n#2`,
      },
      {
        col: 4,
        row: 0,
        w: 2,
        h: 4,
        text: `Item Class: Tower Shields\nRarity: Unique\nSvalinn\nCrucible Tower Shield\n--------\nItem Level: 82\n--------\n#3`,
      },
      {
        col: 10,
        row: 0,
        w: 2,
        h: 4,
        text: `Item Class: Tower Shields\nRarity: Unique\nSvalinn\nCrucible Tower Shield\n--------\nItem Level: 82\n--------\n#4`,
      },
      {
        col: 10,
        row: 4,
        w: 2,
        h: 4,
        text: `Item Class: Tower Shields\nRarity: Unique\nSvalinn\nCrucible Tower Shield\n--------\nItem Level: 82\n--------\n#5`,
      },
      {
        col: 0,
        row: 8,
        w: 2,
        h: 4,
        text: `Item Class: Two Hand Swords\nRarity: Unique\nYou cannot use this item. Its stats will be ignored\n--------\nEdge of Confluence\nArced Blade\n--------\n#6`,
      },
      {
        col: 4,
        row: 8,
        w: 2,
        h: 4,
        text: `Item Class: Two Hand Swords\nRarity: Unique\nYou cannot use this item. Its stats will be ignored\n--------\nEdge of Confluence\nArced Blade\n--------\n#7`,
      },
      {
        col: 6,
        row: 8,
        w: 2,
        h: 4,
        text: `Item Class: Two Hand Swords\nRarity: Unique\nYou cannot use this item. Its stats will be ignored\n--------\nEdge of Confluence\nArced Blade\n--------\n#8`,
      },
    ];

    const grid = new Map<string, string>();
    const occupied: Array<{ col: number; row: number }> = [];
    for (const p of placements) {
      for (let dy = 0; dy < p.h; dy++) {
        for (let dx = 0; dx < p.w; dx++) {
          grid.set(`${p.col + dx},${p.row + dy}`, p.text);
        }
      }
    }
    for (let row = 0; row < 12; row++) {
      for (let col = 0; col < 12; col++) {
        if (grid.has(`${col},${row}`)) occupied.push({ col, row });
      }
    }
    expect(occupied).toHaveLength(64);

    const probed: string[] = [];
    const res = await scanOccupiedStashCells({
      occupied,
      gridSize: 12,
      footprintIndex: index,
      probeCell: async (col, row) => {
        probed.push(`${col},${row}`);
        const text = grid.get(`${col},${row}`);
        return text ? { status: "item", text } : { status: "empty" };
      },
    });

    expect(res.cancelled).toBe(false);
    expect(res.items).toHaveLength(8);
    expect(res.items.map((it) => [it.col, it.row])).toEqual([
      [0, 0],
      [4, 0],
      [10, 0],
      [0, 4],
      [10, 4],
      [0, 8],
      [4, 8],
      [6, 8],
    ]);
    const occupiedSet = new Set(occupied.map((c) => `${c.col},${c.row}`));
    expect(probed.filter((k) => occupiedSet.has(k))).toEqual([
      "0,0",
      "4,0",
      "10,0",
      "0,4",
      "10,4",
      "0,8",
      "4,8",
      "6,8",
    ]);
  });

  it("handles two identical variable-footprint items in the same row and two adjacent identical 1x3 wands", async () => {
    const unknownShield = `Item Class: Shields\nRarity: Rare\nIdentical Mystery Shield\nMystery Base\n--------\nItem Level: 80`;
    const shieldGrid = new Map<string, string>();
    for (const originCol of [0, 2]) {
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          shieldGrid.set(`${originCol + dx},${dy}`, unknownShield);
        }
      }
    }
    const shieldOccupied: Array<{ col: number; row: number }> = [];
    for (let row = 0; row < 12; row++) {
      for (let col = 0; col < 12; col++) {
        if (shieldGrid.has(`${col},${row}`)) {
          shieldOccupied.push({ col, row });
        }
      }
    }
    const shieldProbes: string[] = [];
    const shieldRes = await scanOccupiedStashCells({
      occupied: shieldOccupied,
      gridSize: 12,
      footprintIndex: index,
      probeCell: async (col, row) => {
        shieldProbes.push(`${col},${row}`);
        const text = shieldGrid.get(`${col},${row}`);
        return text ? { status: "item", text } : { status: "empty" };
      },
    });
    expect(shieldRes.items).toHaveLength(2);
    expect(shieldRes.items.map((it) => [it.col, it.row])).toEqual([
      [0, 0],
      [2, 0],
    ]);
    // Full width along extra row 3 should be claimed on first duplicate match (only 4 probes total: (0,0), (2,0), (0,3), (2,3))
    expect(shieldProbes).toEqual(["0,0", "2,0", "0,3", "2,3"]);

    const wand = `Item Class: Wands\nRarity: Rare\nMirrored Wand\nSiphoning Wand\n--------\nItem Level: 80`;
    const wandGrid = new Map<string, string>();
    for (const originCol of [0, 1]) {
      for (let dy = 0; dy < 3; dy++) {
        wandGrid.set(`${originCol},${dy}`, wand);
      }
    }
    const wandOccupied: Array<{ col: number; row: number }> = [];
    for (let row = 0; row < 12; row++) {
      for (let col = 0; col < 12; col++) {
        if (wandGrid.has(`${col},${row}`)) {
          wandOccupied.push({ col, row });
        }
      }
    }
    const wandRes = await scanOccupiedStashCells({
      occupied: wandOccupied,
      gridSize: 12,
      footprintIndex: index,
      probeCell: async (col, row) => {
        const text = wandGrid.get(`${col},${row}`);
        return text ? { status: "item", text } : { status: "empty" };
      },
    });
    expect(wandRes.items).toHaveLength(2);
    expect(wandRes.items.map((it) => [it.col, it.row])).toEqual([
      [0, 0],
      [1, 0],
    ]);
  });
});
