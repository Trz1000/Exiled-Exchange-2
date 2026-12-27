import { beforeEach, describe, expect, it, vi } from "vitest";
import { init } from "@/assets/data";
import { parseClipboard } from "@/parser";
import { createTradeRequest } from "@/web/price-check/trade/pathofexile-trade";
import { buildSmartStashPlan } from "@/web/stash-check/smart-filter";
import {
  estimatePriceInChaos,
  formatShortChaosPrice,
  hasRateLimitHeadroom,
} from "@/web/stash-check/stash-pricelist";
import type * as ConfigModule from "@/web/Config";
import { setupTests } from "@specs/vitest.setup";
import {
  computeStashGridRect,
  detectOccupiedCells,
  detectStashGridSize,
} from "../../../main/src/stash-check/stash-grid-detector";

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
    const aActive = aPlan.stats!.filter((f) => !f.disabled);
    expect(aActive.some((f) => f.tradeId[0] === "item.armour")).toBe(true);
    expect(aActive.some((f) => f.statRef === "+# total maximum Life")).toBe(true);
    expect(aActive.some((f) => f.statRef === "# to Spirit")).toBe(true);
    expect(aActive.some((f) => f.statRef === "+# total to Attributes")).toBe(true);
    expect(aActive.some((f) => f.statRef === "#% total Elemental Resistance")).toBe(true);
    expect(aActive.some((f) => f.statRef === "#% total to Chaos Resistance")).toBe(true);
  });
});

describe("stash pricing valuation & rate-limit headroom", () => {
  it("collapses duplicate accounts, filters low outlier price-fixers, and formats prices", () => {
    const rates = { chaos: 25, exalted: 350 };
    const price = estimatePriceInChaos(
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
    // After collapsing fixer (1c) and filtering < 0.55 * 20c = 11c -> [18, 20, 25, 30] -> 3rd cheapest = 25c
    expect(price).toBeCloseTo(25, 5);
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

  it("migrates forkConfigVersion 2 -> 3 and strips transient stash calibration flags", async () => {
    const actualConfig =
      await vi.importActual<typeof ConfigModule>("@/web/Config");
    const legacy = actualConfig.defaultConfig();
    legacy.forkConfigVersion = 2;
    legacy.widgets = legacy.widgets.filter(
      (w) => w.wmType !== "stash-price-check",
    );

    const upgraded = actualConfig.__testExports.upgradeConfig(legacy);
    expect(upgraded.forkConfigVersion).toBe(3);
    const widget = upgraded.widgets.find(
      (w) => w.wmType === "stash-price-check",
    ) as { minPriceThresholdChaos?: number; paceSeconds?: number; wmFlags: string[]; wmWants: string } | undefined;
    expect(widget).toBeDefined();
    expect(widget?.minPriceThresholdChaos).toBe(5);
    expect(widget?.paceSeconds).toBe(14);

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
