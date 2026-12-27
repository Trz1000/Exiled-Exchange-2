import fs from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import type { ExpeditionOcrRow } from "@ipc/types";
import type { PriceIndexEntry } from "@/web/background/Prices";
import {
  buildDatasetIndex,
  type ExpeditionDataset,
} from "@/web/expedition-overlay/expedition-data";
import {
  computeRemnantAdvice,
  formatCompactAmount,
  isGenericUnpricedReward,
  matchExpeditionRows,
  parseRewardLine,
  resolveEffectiveQty,
} from "@/web/expedition-overlay/expedition-matcher";
import type * as ConfigModule from "@/web/Config";
import {
  analyzeParchmentCrop,
  computeCaptureRect,
  computeInteriorStripHash,
  cropBgraWithHash,
  detectLeftPillarboxOffset,
  detectRowGildedTiles,
  downscaleBgraIfNeeded,
  encodeTopDownBgraBmp,
  estimatePanelLayout,
  findParchmentRightEdge,
  hasDarkTooltipOcclusion,
  hasParchmentPanel,
  hasRuneshapeBookStructure,
  isLineOnParchment,
} from "../../../main/src/expedition/pixel-analysis";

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
    ],
  },
}));

const datasetRaw = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, "../../public/data/en/expedition-runes.json"),
    "utf8",
  ),
) as ExpeditionDataset;
const dataset = buildDatasetIndex(datasetRaw);

const SAMPLE_RATES = { chaos: 25, exalted: 350 };

const SAMPLE_PRICES: PriceIndexEntry[] = [
  {
    name: "Divine Orb",
    normalizedName: "divine orb",
    ns: "ITEM",
    primaryValue: 1,
    url: "https://poe.ninja/poe2/economy/test/currency",
  },
  {
    name: "Chaos Orb",
    normalizedName: "chaos orb",
    ns: "ITEM",
    primaryValue: 1 / 25,
    url: "https://poe.ninja/poe2/economy/test/currency",
  },
  {
    name: "Exalted Orb",
    normalizedName: "exalted orb",
    ns: "ITEM",
    primaryValue: 1 / 350,
    url: "https://poe.ninja/poe2/economy/test/currency",
  },
  {
    name: "Greater Exalted Orb",
    normalizedName: "greater exalted orb",
    ns: "ITEM",
    primaryValue: 0.02, // 7 ex each
    url: "https://poe.ninja/poe2/economy/test/currency",
  },
  {
    name: "Uhtred's Saga",
    normalizedName: "uhtred's saga",
    ns: "ITEM",
    primaryValue: 3.2,
    url: "https://poe.ninja/poe2/economy/test/omens",
  },
  {
    name: "Celestial Alloy",
    normalizedName: "celestial alloy",
    ns: "ITEM",
    primaryValue: 0.56, // 14 c
    url: "https://poe.ninja/poe2/economy/test/verisium",
  },
  {
    name: "Ancient Rune of Decay",
    normalizedName: "ancient rune of decay",
    ns: "ITEM",
    primaryValue: 0.008, // 2.8 ex
    url: "https://poe.ninja/poe2/economy/test/runes",
  },
  {
    name: "Ancient Rune of Detonation",
    normalizedName: "ancient rune of detonation",
    ns: "ITEM",
    primaryValue: 0.08, // 2 c each
    url: "https://poe.ninja/poe2/economy/test/runes",
  },
  {
    name: "Uncut Skill Gem (Level 20)",
    normalizedName: "uncut skill gem (level 20)",
    ns: "ITEM",
    primaryValue: 3.1,
    url: "https://poe.ninja/poe2/economy/test/uncut-gems",
  },
  {
    name: "Armourer's Scrap",
    normalizedName: "armourer's scrap",
    ns: "ITEM",
    primaryValue: 0.00657, // ~2.3 ex each
    url: "https://poe.ninja/poe2/economy/test/currency",
  },
  {
    name: "Ancient Rune of Splinters",
    normalizedName: "ancient rune of splinters",
    ns: "ITEM",
    primaryValue: 0.0114, // ~4 ex
    url: "https://poe.ninja/poe2/economy/test/runes",
  },
  {
    name: "Liquid Verisium",
    normalizedName: "liquid verisium",
    ns: "ITEM",
    primaryValue: 0.0533, // ~1.33 c
    url: "https://poe.ninja/poe2/economy/test/verisium",
  },
  {
    name: "Perfect Chaos Orb",
    normalizedName: "perfect chaos orb",
    ns: "ITEM",
    primaryValue: 0.2, // 5 c each
    url: "https://poe.ninja/poe2/economy/test/currency",
  },
  {
    name: "Perfect Regal Orb",
    normalizedName: "perfect regal orb",
    ns: "ITEM",
    primaryValue: 0.08, // 2 c each
    url: "https://poe.ninja/poe2/economy/test/currency",
  },
  {
    name: "Masterwork Rune",
    normalizedName: "masterwork rune",
    ns: "ITEM",
    primaryValue: 0.43, // ~10.75 c (10x would wrongly show 4.3 div)
    url: "https://poe.ninja/poe2/economy/test/runes",
  },
  {
    name: "Greater Chaos Orb",
    normalizedName: "greater chaos orb",
    ns: "ITEM",
    primaryValue: 0.12, // 3 c each
    url: "https://poe.ninja/poe2/economy/test/currency",
  },
];

function makeOcrRow(
  text: string,
  rowIdx: number,
  gildedIndices: number[] = [],
  detectedTileCount = 0,
): ExpeditionOcrRow {
  const rowTop = 0.14 + rowIdx * 0.07;
  return {
    text,
    y: rowTop + 0.015,
    height: 0.025,
    centerY: rowTop + 0.026,
    rowTop,
    rowHeight: 0.055,
    textXLeft: 0.18,
    xRight: 0.3,
    gildedIndices,
    detectedTileCount,
  };
}

describe("expedition overlay - dataset & parsing", () => {
  it("loads all 34 valid Ezomyte runeshapes and 324 clean PoE2DB recipes", () => {
    expect(Object.keys(dataset.runes)).toHaveLength(34);
    expect(dataset.recipes.length).toBeGreaterThanOrEqual(320);
    expect(dataset.runes.Opulent?.rating).toBe("great");
    expect(dataset.runes.Opulent?.tier).toBe("gold");
    expect(dataset.runes.Oath?.rating).toBe("caution");
    // Ensure non-Ezomyte socketable reward links were stripped from recipe rune lists
    const validSet = new Set(Object.keys(dataset.runes));
    for (const r of dataset.recipes) {
      for (const rune of r.recipe.runes) {
        expect(validSet.has(rune)).toBe(true);
      }
    }
    const greaterAdept = dataset.byNormName.get("greater adept rune")?.[0];
    expect(greaterAdept?.recipe.runes).toEqual(["Moon", "Vision", "Lightning"]);
  });

  it("parses Fontin serif OCR stack-prefix misreads and tight stacks cleanly", () => {
    expect(parseRewardLine("IX Ancient Rune of Decay")).toMatchObject({
      qty: 1,
      hasExplicitQty: true,
      name: "Ancient Rune of Decay",
      isUnmarketableSkill: false,
    });
    expect(parseRewardLine("lx Celestial Alloy")).toMatchObject({
      qty: 1,
      hasExplicitQty: true,
      name: "Celestial Alloy",
    });
    expect(parseRewardLine("l0x Chaos Orb")).toMatchObject({
      qty: 10,
      hasExplicitQty: true,
      name: "Chaos Orb",
    });
    expect(parseRewardLine("1Ox Chaos Orb")).toMatchObject({
      qty: 10,
      hasExplicitQty: true,
      name: "Chaos Orb",
    });
    // Lowercase 'o' speck artifact must NOT decode to '0' (10x)
    expect(parseRewardLine("1ox Chaos Orb")).toMatchObject({
      qty: 1,
      hasExplicitQty: false,
      name: "Chaos Orb",
    });
    expect(parseRewardLine("3xDivine Orb")).toMatchObject({
      qty: 3,
      hasExplicitQty: true,
      name: "Divine Orb",
    });
    expect(parseRewardLine("6x Armourer's Scrap")).toMatchObject({
      qty: 6,
      hasExplicitQty: true,
      name: "Armourer's Scrap",
    });
    expect(parseRewardLine("Divine Orb x3")).toMatchObject({
      qty: 3,
      hasExplicitQty: true,
      name: "Divine Orb",
    });
    expect(parseRewardLine("Level 20 Uncut Skill Gem")).toMatchObject({
      qty: 1,
      name: "Uncut Skill Gem (Level 20)",
      level: 20,
    });
    expect(parseRewardLine("Skill Level 20: Rain of Blades")).toMatchObject({
      qty: 1,
      name: "Rain of Blades",
      level: 20,
      isUnmarketableSkill: true,
    });
  });

  it("identifies generic unpriced reward pools", () => {
    expect(isGenericUnpricedReward("Unique Jewellery")).toBe(true);
    expect(isGenericUnpricedReward("Unique Ring")).toBe(true);
    expect(isGenericUnpricedReward("Random Currency")).toBe(true);
    expect(isGenericUnpricedReward("Ancient Rune of Decay")).toBe(false);
  });

  it("formats compact amounts cleanly without redundant currency words", () => {
    expect(formatCompactAmount({ min: 3.24, max: 3.24, currency: "div" })).toBe(
      "3.2",
    );
    expect(formatCompactAmount({ min: 14.3, max: 14.3, currency: "chaos" })).toBe(
      "14",
    );
    expect(
      formatCompactAmount({ min: 0.4, max: 0.4, currency: "exalted" }),
    ).toBe("<1");
  });
});

describe("expedition overlay - pricing, smart currency & gilded rune matching", () => {
  it("prices rows using Div -> Chaos -> Exalted, marks Best, and resolves gilded runes", () => {
    const ocrRows: ExpeditionOcrRow[] = [
      makeOcrRow("1x Uhtred's Saga", 0, [], 6),
      makeOcrRow("1x Celestial Alloy", 1, [4], 7), // Power (great)
      makeOcrRow("3x Ancient Rune of Detonation", 2, [3], 4), // Opulent (great, gold)
      makeOcrRow("IX Ancient Rune of Decav", 3, [2], 4), // typo -> Decay, gilded[2] = Arcane
      makeOcrRow("Unique Jewellery", 4, [2], 4), // unpriced, gilded[2] = Wisdom (good)
      makeOcrRow("3x Greater Exalted Orb (Level 20)", 5, [], 5), // fallback strip (Level 20)
      makeOcrRow("Skill Level 20: Rain of Blades", 6, [0], 6), // unmarketable skill
      makeOcrRow("C.aOimü0W6", 7, [], 0), // pure OCR garbage -> filtered out
    ];

    const matched = matchExpeditionRows(
      ocrRows,
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );

    // Garbage line is filtered out; 7 real reward rows remain
    expect(matched).toHaveLength(7);

    // Row 0: 3.2 div (Best)
    expect(matched[0].price?.currency).toBe("div");
    expect(matched[0].formattedAmount).toBe("3.2");
    expect(matched[0].isBest).toBe(true);

    // Row 1: Celestial Alloy -> 14 c, gilded Power (great)
    expect(matched[1].price?.currency).toBe("chaos");
    expect(matched[1].formattedAmount).toBe("14");
    expect(matched[1].priceTier).toBe("high-chaos");
    expect(matched[1].isBest).toBe(false);
    expect(matched[1].gildedRunes.map((r) => r.name)).toEqual(["Power"]);
    expect(matched[1].gildedRunes[0].rating).toBe("great");

    // Row 2: Ancient Rune of Detonation only has qty=1 in PoE2DB -> snaps 3x -> 1x (2 c), gilded Opulent
    expect(matched[2].qty).toBe(1);
    expect(matched[2].price?.currency).toBe("chaos");
    expect(matched[2].formattedAmount).toBe("2");
    expect(matched[2].gildedRunes.map((r) => r.name)).toEqual(["Opulent"]);
    expect(matched[2].gildedRunes[0].tier).toBe("gold");

    // Row 3: OCR typo "IX Ancient Rune of Decav" -> 1x Ancient Rune of Decay (~2.8 ex)
    expect(matched[3].displayName).toBe("Ancient Rune of Decay");
    expect(matched[3].qty).toBe(1);
    expect(matched[3].price?.currency).toBe("exalted");
    expect(matched[3].formattedAmount).toBe("2.8");
    expect(matched[3].gildedRunes.map((r) => r.name)).toEqual(["Arcane"]);

    // Row 4: Unique Jewellery -> unpriced ("—"), still gets gilded Wisdom
    expect(matched[4].price).toBeNull();
    expect(matched[4].formattedAmount).toBe("—");
    expect(matched[4].gildedRunes.map((r) => r.name)).toEqual(["Wisdom"]);
    expect(matched[4].gildedRunes[0].rating).toBe("good");

    // Row 5: 3x Greater Exalted Orb (Level 20) -> strips (Level 20), 3 * 0.02 = 0.06 div = 1.5 c
    expect(matched[5].price?.currency).toBe("chaos");
    expect(matched[5].formattedAmount).toBe("1.5");

    // Row 6: Skill Level 20: Rain of Blades -> unpriced
    expect(matched[6].price).toBeNull();
    expect(matched[6].formattedAmount).toBe("—");
  });

  it("supports multiple gilded runes on the same row sorted by priority", () => {
    // Mirror of Kalandra runes (9): ['Power', 'Opulent', 'Time', 'Oath', 'Death', 'Soul', 'Bond', 'Earth', 'Stone']
    const ocrRows = [makeOcrRow("1x Mirror of Kalandra", 0, [7, 3, 1], 9)];
    const matched = matchExpeditionRows(
      ocrRows,
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    expect(matched).toHaveLength(1);
    // Priority order: great (Opulent) -> caution (Oath) -> neutral (Earth)
    expect(matched[0].gildedRunes.map((r) => r.name)).toEqual([
      "Opulent",
      "Oath",
      "Earth",
    ]);
  });

  it("multiplies stacked resources accurately and infers unique recipe stack when OCR drops prefix", () => {
    const ocrRows = [
      makeOcrRow("6x Armourer's Scrap", 0, []),
      makeOcrRow("4x Armourer's Scrap", 1, []),
      makeOcrRow("3x Perfect Chaos Orb", 2, []),
      makeOcrRow("Perfect Regal Orb", 3, []), // sole PoE2DB recipe grants 3x
    ];
    const matched = matchExpeditionRows(
      ocrRows,
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    expect(matched).toHaveLength(4);
    // 6 * 0.00657 = 0.03942 div = ~13.8 ex
    expect(matched[0].qty).toBe(6);
    expect(matched[0].price?.currency).toBe("exalted");
    expect(matched[0].formattedAmount).toBe("14");
    // 4 * 0.00657 = 0.02628 div = ~9.2 ex
    expect(matched[1].qty).toBe(4);
    expect(matched[1].formattedAmount).toBe("9.2");
    // Explicit 3x Perfect Chaos Orb -> 3 * 5c = 15 c
    expect(matched[2].qty).toBe(3);
    expect(matched[2].price?.currency).toBe("chaos");
    expect(matched[2].formattedAmount).toBe("15");
    // Sole-recipe inferred 3x Perfect Regal Orb -> 3 * 2c = 6 c
    expect(matched[3].qty).toBe(3);
    expect(matched[3].price?.currency).toBe("chaos");
    expect(matched[3].formattedAmount).toBe("6");
  });

  it("snaps bogus OCR stack prefixes to valid PoE2DB recipe quantities", () => {
    // Masterwork Rune only exists as qty=1; "10x"/"1Ox" must NEVER multiply to 4.3 div
    const masterworkMatched = matchExpeditionRows(
      [
        makeOcrRow("10x Masterwork Rune", 0, []),
        makeOcrRow("1Ox Masterwork Rune", 1, []),
        makeOcrRow("10x Chaos Orb", 2, []),
        makeOcrRow("1Ox Divine Orb", 3, []),
        makeOcrRow("13x Greater Chaos Orb", 4, []),
        makeOcrRow("10x Exalted Orb", 5, []),
      ],
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    expect(masterworkMatched).toHaveLength(6);

    // Masterwork Rune stays qty=1 (~11 c, not 4.3 div)
    expect(masterworkMatched[0].qty).toBe(1);
    expect(masterworkMatched[0].price?.currency).toBe("chaos");
    expect(masterworkMatched[1].qty).toBe(1);
    expect(masterworkMatched[1].price?.currency).toBe("chaos");

    // Legitimate 10x stacks for Chaos Orb & Divine Orb remain qty=10
    expect(masterworkMatched[2].qty).toBe(10);
    expect(masterworkMatched[3].qty).toBe(10);

    // Multi-qty snapping via stripped digits: 13x Greater Chaos Orb -> 3, 10x Exalted Orb -> 1
    expect(masterworkMatched[4].qty).toBe(3);
    expect(masterworkMatched[5].qty).toBe(1);

    // Direct resolveEffectiveQty verification
    const parsedGc = parseRewardLine("13x Greater Chaos Orb")!;
    const gcRecipe = dataset.byNormName.get("greater chaos orb")![0];
    expect(resolveEffectiveQty(parsedGc, gcRecipe, dataset)).toBe(3);
  });

  it("advises Take Opulent, Reroll, Keep Best, and High-Slot Caution intelligently", () => {
    // 1. User screenshot scenario: low rewards (< 1 c) BUT Row 0 passes on gilded Opulent -> Take Opulent!
    const opulentPanel = matchExpeditionRows(
      [
        makeOcrRow("lx Ancient Rune of Splinters", 0, [3]), // slot 3 = Opulent
        makeOcrRow("6x Armourer's Scrap", 1, []),
      ],
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    expect(opulentPanel[0].gildedRunes.map((r) => r.name)).toEqual(["Opulent"]);
    expect(opulentPanel[0].isRecommendedRune).toBe(true);
    const advOpulent = computeRemnantAdvice(
      opulentPanel,
      SAMPLE_PRICES,
      SAMPLE_RATES,
    );
    expect(advOpulent?.verdict).toBe("take-rune");
    expect(advOpulent?.headline).toBe("Take ★ Opulent");

    // 2. Low rewards AND no good carry-over rune -> Reroll with Liquid Verisium cost!
    const trashPanel = matchExpeditionRows(
      [
        makeOcrRow("1x Ancient Rune of Decay", 0, [2]), // Arcane (neutral)
        makeOcrRow("6x Armourer's Scrap", 1, []), // ~14 ex (< 2 c)
      ],
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    const advReroll = computeRemnantAdvice(
      trashPanel,
      SAMPLE_PRICES,
      SAMPLE_RATES,
    );
    expect(advReroll?.verdict).toBe("reroll");
    expect(advReroll?.headline).toBe("Reroll Remnant");
    expect(advReroll?.rerollCost?.currency).toBe("chaos");
    expect(advReroll?.rerollCostFormatted).toBe("1.3");

    // 3. Strong reward (>= threshold) -> Keep Best!
    const richPanel = matchExpeditionRows(
      [makeOcrRow("1x Uhtred's Saga", 0, [])],
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    const advKeep = computeRemnantAdvice(
      richPanel,
      SAMPLE_PRICES,
      SAMPLE_RATES,
    );
    expect(advKeep?.verdict).toBe("keep-reward");
    expect(advKeep?.bestFormatted).toBe("3.2");

    // 4. Moderate reward (< 1 div, >= threshold) + Opulent on another row -> Keep or Take Opulent
    const bothPanel = matchExpeditionRows(
      [
        makeOcrRow("1x Celestial Alloy", 0, []), // 14 c
        makeOcrRow("1x Ancient Rune of Splinters", 1, [3]), // Opulent
      ],
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    const advBoth = computeRemnantAdvice(
      bothPanel,
      SAMPLE_PRICES,
      SAMPLE_RATES,
    );
    expect(advBoth?.verdict).toBe("take-reward-or-rune");
    expect(advBoth?.headline).toContain("Opulent");

    // 5. High-slot remnant (7+ slots) with low visible reward -> warn before randomizing slots
    const highSlotPanel = matchExpeditionRows(
      [makeOcrRow("1x Mirror of Kalandra", 0, [])], // unpriced in SAMPLE_PRICES, 9 runes
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    const advHighSlot = computeRemnantAdvice(
      highSlotPanel,
      SAMPLE_PRICES,
      SAMPLE_RATES,
    );
    expect(advHighSlot?.verdict).toBe("caution-high-slot");
    expect(advHighSlot?.maxSlots).toBe(9);
  });

  it("falls back to generic Gilded label when detected tile count mismatches recipe length", () => {
    // Ancient Rune of Decay has 4 runes; if only 3 plates are detected, don't guess shifted rune names
    const ocrRows = [makeOcrRow("1x Ancient Rune of Decay", 0, [1], 3)];
    const matched = matchExpeditionRows(
      ocrRows,
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    expect(matched).toHaveLength(1);
    expect(matched[0].gildedRunes).toHaveLength(1);
    expect(matched[0].gildedRunes[0].name).toBe("Gilded");
  });

  it("migrates older fork configs and strips transient calibration flags", async () => {
    const actualConfig =
      await vi.importActual<typeof ConfigModule>("@/web/Config");
    const legacy = actualConfig.defaultConfig();
    legacy.forkConfigVersion = 1;
    legacy.widgets = legacy.widgets.filter(
      (w) => w.wmType !== "expedition-overlay",
    );

    const upgraded = actualConfig.__testExports.upgradeConfig(legacy);
    expect(upgraded.forkConfigVersion).toBeGreaterThanOrEqual(2);
    const widget = upgraded.widgets.find(
      (w) => w.wmType === "expedition-overlay",
    ) as { enabled?: boolean; mode?: string; wmFlags: string[]; wmWants: string } | undefined;
    expect(widget).toBeDefined();
    expect(widget?.enabled).toBe(false);
    expect(widget?.mode).toBe("auto");

    // Verify transient calibration flag & stale wmWants are cleaned on load
    widget!.wmFlags.push("expedition::calibrating");
    widget!.wmWants = "show";
    const reloaded = actualConfig.__testExports.upgradeConfig(upgraded);
    const reloadedWidget = reloaded.widgets.find(
      (w) => w.wmType === "expedition-overlay",
    )!;
    expect(reloadedWidget.wmFlags).not.toContain("expedition::calibrating");
    expect(reloadedWidget.wmWants).toBe("hide");
  });
});

describe("expedition pixel analysis (main-process image helpers)", () => {
  it("computes height-proportional auto capture rect across aspect ratios", () => {
    const r1080 = computeCaptureRect(1920, 1080, null);
    const rUltra = computeCaptureRect(3440, 1440, null);
    expect(r1080.x).toBe(0);
    expect(r1080.width).toBe(Math.round(1080 * 0.6));
    expect(rUltra.x).toBe(0);
    expect(rUltra.width).toBe(Math.round(1440 * 0.6));

    const custom = computeCaptureRect(1920, 1080, {
      x: 0.1,
      y: 0.2,
      width: 0.3,
      height: 0.5,
    });
    expect(custom).toEqual({ x: 192, y: 216, width: 576, height: 540 });

    // Non-finite custom region values safely fall back to auto region
    const invalid = computeCaptureRect(1920, 1080, {
      x: Number.NaN,
      y: 0,
      width: Number.POSITIVE_INFINITY,
      height: 0.5,
    });
    expect(invalid).toEqual(r1080);

    // Downscaler enforces maxDim cleanly
    const bigBuf = Buffer.alloc(300 * 100 * 4, 128);
    const scaled = downscaleBgraIfNeeded(bigBuf, 300, 100, 150);
    expect(scaled.width).toBe(150);
    expect(scaled.height).toBe(50);
    expect(scaled.scale).toBeCloseTo(0.5, 5);
  });

  it("distinguishes bright HDR cream parchment from dark gameplay & HUD areas", () => {
    const w = 200;
    const h = 200;
    const dark = Buffer.alloc(w * h * 4, 24);
    expect(hasParchmentPanel(dark, w, h)).toBe(false);
    expect(
      isLineOnParchment(dark, w, h, {
        text: "Reserved",
        x: 20,
        y: 120,
        width: 80,
        height: 14,
      }),
    ).toBe(false);

    // Fill bright HDR cream parchment BGRA: B=212, G=236, R=246
    const warm = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      warm[i * 4] = 212;
      warm[i * 4 + 1] = 236;
      warm[i * 4 + 2] = 246;
      warm[i * 4 + 3] = 255;
    }
    expect(hasParchmentPanel(warm, w, h)).toBe(true);
    expect(
      isLineOnParchment(warm, w, h, {
        text: "1x Ancient Rune of Splinters",
        x: 40,
        y: 80,
        width: 120,
        height: 14,
      }),
    ).toBe(true);
  });

  it("detects frame hash changes and encodes valid 32-bpp top-down BMP header", () => {
    const w = 100;
    const h = 80;
    const bufA = Buffer.alloc(w * h * 4, 64);
    const bufB = Buffer.alloc(w * h * 4, 64);
    bufB.fill(200, 10 * w * 4, 30 * w * 4);

    const cropA = cropBgraWithHash(bufA, w, h, { x: 0, y: 0, width: 80, height: 60 });
    const cropA2 = cropBgraWithHash(bufA, w, h, { x: 0, y: 0, width: 80, height: 60 });
    const cropB = cropBgraWithHash(bufB, w, h, { x: 0, y: 0, width: 80, height: 60 });

    expect(cropA.hash).toBe(cropA2.hash);
    expect(cropA.hash).not.toBe(cropB.hash);

    const bmp = encodeTopDownBgraBmp(cropA.data, cropA.width, cropA.height);
    expect(bmp[0]).toBe(0x42);
    expect(bmp[1]).toBe(0x4d);
    expect(bmp.readUInt32LE(2)).toBe(54 + cropA.data.length);
    expect(bmp.readInt32LE(18)).toBe(80);
    expect(bmp.readInt32LE(22)).toBe(-60);
    expect(bmp.readUInt16LE(28)).toBe(32);
  });

  it("detects paired vertical gold cages while ignoring non-gilded interior Opulent gold ink", () => {
    const w = 420;
    const h = 120;
    const bgra = Buffer.alloc(w * h * 4);

    const setPx = (x: number, y: number, r: number, g: number, b: number) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return;
      const off = (y * w + x) * 4;
      bgra[off] = b;
      bgra[off + 1] = g;
      bgra[off + 2] = r;
      bgra[off + 3] = 255;
    };

    // Dark book margin x < 39, bright cream parchment strip x=39..400, y=30..66
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        setPx(x, y, 25, 25, 28);
      }
    }
    for (let y = 30; y <= 66; y++) {
      for (let x = 39; x <= 400; x++) {
        setPx(x, y, 240, 232, 208);
      }
    }

    // Row pitch = 44, tileStride = 37.6, firstTileLeft = 44.7
    // 4 tiles at x0 = 45, 82, 120, 158 (width 30)
    const plateStarts = [45, 82, 120, 158];
    for (let slot = 0; slot < plateStarts.length; slot++) {
      const x0 = plateStarts[slot];
      const x1 = x0 + 30;
      // Sparse gold interior glyph on slot 3 (non-gilded Opulent — only 10px tall, < 34%)
      if (slot === 3) {
        for (let y = 43; y <= 51; y++) {
          for (let x = x0 + 10; x <= x0 + 20; x++) {
            setPx(x, y, 235, 198, 72);
          }
        }
      }
      // Tall vertical gilded cage bars strictly outside slots 1 and 2
      if (slot === 1 || slot === 2) {
        for (let y = 32; y <= 64; y++) {
          setPx(x0 - 2, y, 240, 205, 78);
          setPx(x0 - 1, y, 240, 205, 78);
          setPx(x1 + 2, y, 240, 205, 78);
          setPx(x1 + 3, y, 240, 205, 78);
        }
      }
    }

    const res = detectRowGildedTiles(
      bgra,
      w,
      h,
      { text: "1x Ancient Rune of Decay", x: 220, y: 41, width: 160, height: 14 },
      400,
      { stripLeft: 39, rowPitch: 44 },
    );

    // Exact OCR-locked centerY (~47.3)
    expect(res.centerY).toBeCloseTo(41 + 14 * 0.45, 3);
    // Slots 1 & 2 gilded; slot 0 plain and slot 3 interior-gold Opulent NOT gilded!
    expect(res.gildedIndices).toEqual([1, 2]);
  });

  it("detects 32:9+ black pillarbox offset and skips it in auto capture rect", () => {
    const w = 1000;
    const h = 300; // 3.33:1 > 2.15:1
    const bgra = Buffer.alloc(w * h * 4, 0);
    // Fill active viewport starting at x=200 with non-black scene pixels
    for (let y = 0; y < h; y++) {
      for (let x = 200; x < 800; x++) {
        const off = (y * w + x) * 4;
        bgra[off] = 40;
        bgra[off + 1] = 50;
        bgra[off + 2] = 60;
        bgra[off + 3] = 255;
      }
    }
    const pillar = detectLeftPillarboxOffset(bgra, w, h);
    expect(pillar).toBe(200);
    const rect = computeCaptureRect(w, h, null, pillar);
    expect(rect.x).toBe(200);
    expect(rect.width).toBe(Math.round(h * 0.6));

    // Normal 16:9 stays at 0 without scanning
    expect(detectLeftPillarboxOffset(Buffer.alloc(640 * 360 * 4, 0), 640, 360)).toBe(0);
    // All-black 32:9 frame returns 0 instead of offsetting blindly
    expect(detectLeftPillarboxOffset(Buffer.alloc(w * h * 4, 0), w, h)).toBe(0);
  });

  it("passes HDR-ivory and short upper-panel crops while flagging all-black captures", () => {
    const w = 200;
    const h = 200;

    // All-black frame (e.g., fullscreen exclusive / protected capture failure)
    const black = Buffer.alloc(w * h * 4, 0);
    const blackStats = analyzeParchmentCrop(black, w, h);
    expect(blackStats.allBlack).toBe(true);
    expect(hasParchmentPanel(black, w, h)).toBe(false);

    // HDR-clipped ivory parchment with a small warm strip (>= 4% warm)
    const hdr = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        if (y < 60) {
          // warm tan header accent
          hdr[off] = 175;
          hdr[off + 1] = 205;
          hdr[off + 2] = 225;
        } else {
          // bright HDR ivory (R-B = 8, low saturation)
          hdr[off] = 238;
          hdr[off + 1] = 242;
          hdr[off + 2] = 246;
        }
        hdr[off + 3] = 255;
      }
    }
    const hdrStats = analyzeParchmentCrop(hdr, w, h);
    expect(hdrStats.hdrIvoryRatio).toBeGreaterThan(0.5);
    expect(hasParchmentPanel(hdr, w, h)).toBe(true);
    expect(
      isLineOnParchment(hdr, w, h, {
        text: "1x Greater Orb of Augmentation",
        x: 30,
        y: 120,
        width: 120,
        height: 14,
      }),
    ).toBe(true);

    // Short 2-row panel only in upper half (overall warm < 16% if dark below, upperWarm >= 24%)
    const shortPanel = Buffer.alloc(w * h * 4, 20);
    for (let y = 25; y <= 65; y++) {
      for (let x = 20; x <= 160; x++) {
        const off = (y * w + x) * 4;
        shortPanel[off] = 170;
        shortPanel[off + 1] = 195;
        shortPanel[off + 2] = 210;
        shortPanel[off + 3] = 255;
      }
    }
    const shortStats = analyzeParchmentCrop(shortPanel, w, h);
    expect(shortStats.upperWarmRatio).toBeGreaterThanOrEqual(0.24);
    expect(hasParchmentPanel(shortPanel, w, h, 0.25)).toBe(true);
  });

  it("rejects patchy sandy Atlas/desert terrain while accepting structured Runeshape books", () => {
    const w = 480;
    const h = 640;

    // 1. Patchy Atlas desert map (~35% warm sand in center/diagonal, dark mountains/water around it, 0 horizontal dividers)
    const atlas = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        // Diagonal sandy desert patch + rocky mountains/water elsewhere
        const inSand =
          x > w * 0.2 &&
          x < w * 0.78 &&
          y > h * 0.22 &&
          y < h * 0.72 &&
          (x + y) % 5 !== 0;
        if (inSand) {
          atlas[off] = 155;
          atlas[off + 1] = 195;
          atlas[off + 2] = 225;
        } else {
          atlas[off] = 65;
          atlas[off + 1] = 75;
          atlas[off + 2] = 70;
        }
        atlas[off + 3] = 255;
      }
    }
    const atlasAnalysis = analyzeParchmentCrop(atlas, w, h);
    expect(atlasAnalysis.warmRatio).toBeGreaterThan(0.2);
    expect(atlasAnalysis.horizontalDividers).toBe(0);
    expect(hasRuneshapeBookStructure(atlasAnalysis, false)).toBe(false);
    expect(hasRuneshapeBookStructure(atlasAnalysis, true)).toBe(false);

    // 2. Real Runeshape Combinations book: full parchment interior + horizontal dark row dividers
    const book = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        const inBook = x >= 24 && x <= 420 && y >= 40 && y <= 580;
        const isDivider =
          inBook && y >= 90 && y <= 340 && (y - 90) % 42 === 0;
        if (isDivider) {
          book[off] = 75;
          book[off + 1] = 95;
          book[off + 2] = 110;
        } else if (inBook) {
          book[off] = 185;
          book[off + 1] = 210;
          book[off + 2] = 228;
        } else {
          book[off] = 28;
          book[off + 1] = 30;
          book[off + 2] = 34;
        }
        book[off + 3] = 255;
      }
    }
    const bookAnalysis = analyzeParchmentCrop(book, w, h);
    expect(bookAnalysis.horizontalDividers).toBeGreaterThanOrEqual(4);
    expect(bookAnalysis.minQuadRatio).toBeGreaterThan(0.75);
    expect(hasRuneshapeBookStructure(bookAnalysis, false)).toBe(true);
    expect(hasRuneshapeBookStructure(bookAnalysis, true)).toBe(true);
  });

  it("detects dark hover tooltips and ignores shimmer outside the interior strip hash", () => {
    const w = 400;
    const h = 200;
    const bgra = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      bgra[i * 4] = 165;
      bgra[i * 4 + 1] = 185;
      bgra[i * 4 + 2] = 200;
      bgra[i * 4 + 3] = 255;
    }

    const hashA = computeInteriorStripHash(bgra, w, h, 40, 40, 300, 140);
    // Modify pixels strictly outside the strip bounds
    for (let y = 0; y < 20; y++) {
      for (let x = 330; x < w; x++) {
        const off = (y * w + x) * 4;
        bgra[off] = 10;
        bgra[off + 1] = 250;
        bgra[off + 2] = 10;
      }
    }
    expect(computeInteriorStripHash(bgra, w, h, 40, 40, 300, 140)).toBe(hashA);
    expect(
      hasDarkTooltipOcclusion(bgra, w, h, 40, 300, [60, 110], 50),
    ).toBe(false);

    // Draw a dark hover tooltip across row 1 center (y=50..70, x=120..240)
    for (let y = 50; y <= 70; y++) {
      for (let x = 120; x <= 240; x++) {
        const off = (y * w + x) * 4;
        bgra[off] = 18;
        bgra[off + 1] = 18;
        bgra[off + 2] = 20;
      }
    }
    expect(
      hasDarkTooltipOcclusion(bgra, w, h, 40, 300, [60, 110], 50),
    ).toBe(true);
    expect(computeInteriorStripHash(bgra, w, h, 40, 40, 300, 140)).not.toBe(
      hashA,
    );
  });

  it("stabilizes stripLeft (lower quartile) and anchors panelRightX to stripRight + rowPitch * 1.03", () => {
    const w = 520;
    const h = 520; // realistic ratio so rowPitch=60 < 14% of crop height
    const bgra = Buffer.alloc(w * h * 4);
    const setPx = (x: number, y: number, r: number, g: number, b: number) => {
      const off = (y * w + x) * 4;
      bgra[off] = b;
      bgra[off + 1] = g;
      bgra[off + 2] = r;
      bgra[off + 3] = 255;
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) setPx(x, y, 22, 24, 26);
    }

    // Cream reward strips from x=50..380 on 4 rows spaced by 60px
    const rowCenters = [50, 110, 170, 230];
    for (let idx = 0; idx < rowCenters.length; idx++) {
      const cy = rowCenters[idx];
      const leftEdge = idx === 3 ? 62 : 50; // simulate 1 partially occluded row
      for (let y = cy - 22; y <= cy + 22; y++) {
        for (let x = leftEdge; x <= 380; x++) setPx(x, y, 192, 180, 160);
      }
    }

    // Add warm brown world rock further right (x=450..500) that must NOT pull panelRightX
    for (let y = 0; y < h; y++) {
      for (let x = 450; x <= 500; x++) setPx(x, y, 110, 90, 68);
    }

    const lines = rowCenters.map((cy, i) => ({
      text: `1x Reward Row ${i}`,
      x: 190,
      y: cy - 8,
      width: 170,
      height: 16,
    }));

    const layout = estimatePanelLayout(bgra, w, h, lines);
    expect(layout.stripLeft).toBe(50);
    expect(layout.rowPitch).toBe(60);

    const rightEdge = findParchmentRightEdge(bgra, w, h, lines, layout.rowPitch);
    expect(rightEdge).toBe(Math.round(380 + 60 * 1.03));
  });

  it("handles mixed wrapped 2-line + single-line rows without inflating rowPitch or leaking cages", () => {
    const w = 800;
    const h = 1267;
    const bgra = Buffer.alloc(w * h * 4);
    const setPx = (x: number, y: number, r: number, g: number, b: number) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return;
      const off = (y * w + x) * 4;
      bgra[off] = b;
      bgra[off + 1] = g;
      bgra[off + 2] = r;
      bgra[off + 3] = 255;
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) setPx(x, y, 22, 24, 26);
    }

    const stripLeft = 60;
    const panelRightX = 640;
    const rowPitch = 63;
    const tileStride = rowPitch * 0.855;
    const firstTileLeft = stripLeft + rowPitch * 0.13;
    const slot3Center = firstTileLeft + tileStride * 3.45;
    const slot3Left = Math.round(slot3Center - 24);
    const slot3Right = slot3Left + 48;

    const lines = [
      // 3 wrapped 2-line rows (108px gaps); row 0 box has a descender height=30
      { text: "1x Sovereign Alloy", x: 110, y: 190, width: 220, height: 30 },
      { text: "1x Perfect Chaos Orb", x: 110, y: 298, width: 240, height: 24 },
      { text: "1x Perfect Exalted Orb", x: 110, y: 406, width: 245, height: 24 },
      // 6 single-line rows (63px gaps)
      { text: "1x Reward Row 3", x: 260, y: 469, width: 190, height: 24 },
      { text: "1x Reward Row 4", x: 260, y: 532, width: 190, height: 24 },
      { text: "1x Reward Row 5", x: 260, y: 595, width: 190, height: 24 },
      { text: "1x Reward Row 6", x: 260, y: 658, width: 190, height: 24 },
      { text: "1x Reward Row 7", x: 260, y: 721, width: 190, height: 24 },
      { text: "1x Reward Row 8", x: 260, y: 784, width: 190, height: 24 },
    ];

    // Cream parchment interior covering all rows and upper wrapped icon bands
    for (let y = 100; y <= 840; y++) {
      for (let x = stripLeft; x <= 575; x++) {
        setPx(x, y, 232, 222, 198);
      }
    }

    // Draw gilded cages on slot 3 at the true wrapped upper center (centerY - rowPitch * 0.8)
    for (const rowIdx of [0, 1, 2]) {
      const textCenterY = lines[rowIdx].y + lines[rowIdx].height * 0.45;
      const cageCenterY = Math.round(textCenterY - rowPitch * 0.8);
      for (let y = cageCenterY - 22; y <= cageCenterY + 22; y++) {
        setPx(slot3Left, y, 242, 205, 76);
        setPx(slot3Left + 1, y, 242, 205, 76);
        setPx(slot3Right, y, 242, 205, 76);
        setPx(slot3Right + 1, y, 242, 205, 76);
      }
    }

    // Draw a decoy cage immediately above row 3's text (overlapping row 2's text bottom band)
    // to confirm row 3 refuses to scan upward into the prior row's space.
    for (let y = 408; y <= 448; y++) {
      setPx(slot3Left, y, 242, 205, 76);
      setPx(slot3Left + 1, y, 242, 205, 76);
      setPx(slot3Right, y, 242, 205, 76);
      setPx(slot3Right + 1, y, 242, 205, 76);
    }

    const layout = estimatePanelLayout(bgra, w, h, lines);
    expect(layout.stripLeft).toBe(stripLeft);
    expect(layout.rowPitch).toBe(63);

    // findParchmentRightEdge must also infer the same single-row pitch when omitted
    expect(findParchmentRightEdge(bgra, w, h, lines)).toBe(
      Math.round(575 + 63 * 1.03),
    );

    let prevLineBottomY: number | undefined;
    const detections = lines.map((line) => {
      const det = detectRowGildedTiles(
        bgra,
        w,
        h,
        line,
        panelRightX,
        layout,
        prevLineBottomY,
      );
      prevLineBottomY = line.y + line.height;
      return det;
    });

    expect(detections[0].gildedIndices).toEqual([3]);
    expect(detections[0].wrapped).toBe(true);
    expect(detections[1].gildedIndices).toEqual([3]);
    expect(detections[1].wrapped).toBe(true);
    expect(detections[2].gildedIndices).toEqual([3]);
    expect(detections[2].wrapped).toBe(true);
    expect(detections[3].gildedIndices).toEqual([]);
    expect(detections[3].wrapped).toBe(false);
  });

  it("converts all-wrapped 2-line panel pitch to single-row pitch", () => {
    const w = 640;
    const h = 1267;
    const bgra = Buffer.alloc(w * h * 4, 24);
    for (let y = 100; y <= 700; y++) {
      for (let x = 60; x <= 560; x++) {
        const off = (y * w + x) * 4;
        bgra[off] = 198;
        bgra[off + 1] = 222;
        bgra[off + 2] = 232;
        bgra[off + 3] = 255;
      }
    }

    const lines = [0, 1, 2, 3].map((i) => ({
      text: `1x Sovereign Alloy ${i}`,
      x: 110,
      y: 190 + i * 108,
      width: 240,
      height: 24,
    }));

    const layout = estimatePanelLayout(bgra, w, h, lines);
    expect(layout.rowPitch).toBe(63);
  });

  it("merges double-bevel right cage border and prevents stray left bar or adjacent Opulent false positives", () => {
    const w = 620;
    const h = 180;
    const bgra = Buffer.alloc(w * h * 4);
    const setPx = (x: number, y: number, r: number, g: number, b: number) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return;
      const off = (y * w + x) * 4;
      bgra[off] = b;
      bgra[off + 1] = g;
      bgra[off + 2] = r;
      bgra[off + 3] = 255;
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) setPx(x, y, 22, 24, 26);
    }
    for (let y = 24; y <= 104; y++) {
      for (let x = 60; x <= 580; x++) setPx(x, y, 238, 228, 204);
    }

    const stripLeft = 60;
    const rowPitch = 63;
    const line = {
      text: "5x Random Currency",
      x: 420,
      y: 50,
      width: 150,
      height: 24,
    };
    const centerY = Math.round(line.y + line.height * 0.45);
    const halfTile = Math.round(rowPitch * 0.36); // 23 -> band y=38..84 (47px)

    // Slot 2 cage centered around ~200: left bar x=175..176, double-bevel right bar x=223,
    // 1px dark groove x=224, outer bevel x=225..227.
    for (let y = centerY - halfTile + 1; y <= centerY + halfTile - 1; y++) {
      setPx(175, y, 242, 205, 76);
      setPx(176, y, 242, 205, 76);
      setPx(223, y, 242, 205, 76);
      setPx(224, y, 60, 48, 20); // 1px groove inside double-bevel
      setPx(225, y, 242, 205, 76);
      setPx(226, y, 242, 205, 76);
      setPx(227, y, 242, 205, 76);
    }

    // Stray lower-density left noise bar (x=165, 22px / 47px = ~0.47) within maxCageW of x=223
    for (let y = centerY - 11; y <= centerY + 10; y++) {
      setPx(165, y, 242, 205, 76);
    }

    // Adjacent non-gilded Opulent rune on slot 3: sparse interior glyph + faint right edge (20px / 47px = ~0.43)
    // that would pair with outer bevel x=225..227 if the double-bevel were split into two bars.
    for (let y = centerY - 5; y <= centerY + 4; y++) {
      for (let x = 246; x <= 262; x++) setPx(x, y, 236, 198, 72);
    }
    for (let y = centerY - 10; y <= centerY + 9; y++) {
      setPx(278, y, 242, 205, 76);
    }

    const res = detectRowGildedTiles(bgra, w, h, line, 580, {
      stripLeft,
      rowPitch,
    });
    expect(res.gildedIndices).toEqual([2]);
  });

  it("prefers bestRow when equal-priority great runes tie across rows", () => {
    const tiedPanel = matchExpeditionRows(
      [
        makeOcrRow("1x Ancient Rune of Splinters", 0, [3]), // ~4 ex, Opulent (prio 0)
        makeOcrRow("1x Ancient Rune of Detonation", 1, [3]), // 2 c (bestRow), Opulent (prio 0)
      ],
      SAMPLE_PRICES,
      dataset,
      SAMPLE_RATES,
    );
    expect(tiedPanel[1].isBest).toBe(true);
    expect(tiedPanel[0].gildedRunes.map((r) => r.name)).toEqual(["Opulent"]);
    expect(tiedPanel[1].gildedRunes.map((r) => r.name)).toEqual(["Opulent"]);

    const adv = computeRemnantAdvice(tiedPanel, SAMPLE_PRICES, SAMPLE_RATES);
    expect(adv?.verdict).toBe("keep-reward");
    expect(adv?.headline).toBe("Keep Best");
    expect(adv?.reason).toContain("Opulent");
  });
});
