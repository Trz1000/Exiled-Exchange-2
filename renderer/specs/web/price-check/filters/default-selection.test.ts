import { beforeEach, describe, expect, it, vi } from "vitest";
import { init } from "@/assets/data";
import { parseClipboard } from "@/parser";
import { createPresets } from "@/web/price-check/filters/create-presets";
import {
  createExactStatFilters,
  initUiModFilters,
} from "@/web/price-check/filters/create-stat-filters";
import { FilterTag, StatFilter } from "@/web/price-check/filters/interfaces";
import type * as ConfigModule from "@/web/Config";
import type { PriceCheckWidget } from "@/web/overlay/widgets";
import { createTestCreateOptions } from "@specs/helper";
import { setupTests } from "@specs/vitest.setup";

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
    getWidgetComponent: () => undefined,
  },
}));

const OPTS = { searchStatRange: 10, defaultAllSelected: false };

function parseFilters(rawText: string, mutate?: (item: ReturnType<typeof parseItem>) => void) {
  const item = parseItem(rawText);
  mutate?.(item);
  return { item, filters: initUiModFilters(item, OPTS) };
}

function parseItem(rawText: string) {
  const result = parseClipboard(rawText);
  if (result.isErr()) {
    throw new Error(`Failed to parse item: ${result.error}\n${rawText}`);
  }
  return result.value;
}

function checkedFilters(filters: StatFilter[]) {
  return filters.filter((f) => !f.disabled);
}

describe("category-aware default stat filter selection", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("checks only DPS, Crit, and APS on a rare Dagger with augments, Corrupted Blood, attributes, and resists", () => {
    const { item, filters } = parseFilters(`Item Class: Daggers
Rarity: Rare
Night Fang
Cinquedea
--------
Quality: +20% (augmented)
Physical Damage: 90-150 (augmented)
Critical Hit Chance: 10.00% (augmented)
Attacks per Second: 1.77 (augmented)
--------
Requires: Level 65, 90 Dex, 90 Int
--------
Sockets: S
--------
Item Level: 82
--------
20% increased Physical Damage (rune)
10% increased Rarity of Items found (rune)
--------
{ Prefix Modifier "Tyrannical" (Tier: 1) — Damage, Physical }
150% increased Physical Damage
{ Prefix Modifier "Bloodletting" (Tier: 2) — Physical }
Inflicts Corrupted Blood equal to 15% of Physical Hit Damage
{ Suffix Modifier "of Celebration" (Tier: 2) — Attack, Speed }
18% increased Attack Speed
{ Suffix Modifier "of Precision" (Tier: 2) — Attack, Critical }
+3.50% to Critical Hit Chance
{ Suffix Modifier "of the Lynx" (Tier: 3) — Attribute }
+25 to Dexterity
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+35% to Fire Resistance
`);

    expect(item.category).toBe("Dagger");
    const enabled = checkedFilters(filters).map((f) => f.tradeId[0]);
    expect(enabled).toEqual(
      expect.arrayContaining(["item.physical_dps", "item.aps", "item.crit"]),
    );
    expect(enabled).toHaveLength(3);

    expect(
      filters.find((f) => f.statRef.includes("Corrupted Blood"))?.disabled,
    ).toBe(true);
    const daggerAugments = filters.filter((f) => f.tag === FilterTag.Augment);
    expect(daggerAugments.length).toBeGreaterThan(0);
    expect(daggerAugments.every((f) => f.disabled)).toBe(true);
    expect(
      filters.find((f) => f.statRef === "+# total to Attributes")?.disabled,
    ).toBe(true);
    expect(
      filters.find((f) => f.statRef === "#% total Elemental Resistance")
        ?.disabled,
    ).toBe(true);
  });

  it("checks direct rarity, flat phys attack, flat ele attack pseudo, attributes, and resists on a rare Gold Ring", () => {
    const { filters } = parseFilters(`Item Class: Rings
Rarity: Rare
Sol Band
Gold Ring
--------
Requires: Level 60
--------
Item Level: 81
--------
{ Implicit Modifier — Rarity }
12(6-15)% increased Rarity of Items found
--------
{ Prefix Modifier "Flaring" (Tier: 2) — Damage, Physical, Attack }
Adds 12(10-14) to 22(18-26) Physical Damage to Attacks
{ Prefix Modifier "Incinerating" (Tier: 2) — Damage, Elemental, Fire, Attack }
Adds 15(12-18) to 28(24-32) Fire damage to Attacks
{ Prefix Modifier "Dragon's" (Tier: 2) — Rarity }
24(20-25)% increased Rarity of Items found
{ Suffix Modifier "of the Titan" (Tier: 2) — Attribute }
+28(25-30) to Strength
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+36(32-40)% to Fire Resistance
{ Suffix Modifier "of Light" (Tier: 5) }
15% increased Light Radius
`);

    const byId = (id: string) => filters.find((f) => f.tradeId[0] === id);
    const byRef = (ref: string) => filters.find((f) => f.statRef === ref);

    expect(byId("item.total_item_rarity")).toBeUndefined();
    const implicitRarity = filters.find(
      (f) =>
        f.statRef === "#% increased Rarity of Items found" &&
        f.tag === FilterTag.Implicit,
    );
    const explicitRarity = filters.find(
      (f) =>
        f.statRef === "#% increased Rarity of Items found" &&
        f.tag === FilterTag.Explicit,
    );
    expect(implicitRarity?.disabled).toBe(false);
    expect(implicitRarity?.roll?.value).toBe(12);
    expect(explicitRarity?.disabled).toBe(false);
    expect(explicitRarity?.roll?.value).toBe(24);

    expect(
      byRef("Adds # to # Physical Damage to Attacks")?.disabled,
    ).toBe(false);
    expect(byId("item.elemental_attack_damage")?.disabled).toBe(false);
    expect(byRef("+# total to Attributes")?.disabled).toBe(false);
    expect(byRef("#% total Elemental Resistance")?.disabled).toBe(false);
    expect(byRef("#% increased Light Radius")?.disabled).toBe(true);
  });

  it("does not auto-select Iron Ring implicit flat phys or Solar Amulet implicit Spirit", () => {
    const { filters: ringFilters } = parseFilters(`Item Class: Rings
Rarity: Rare
Grim Loop
Iron Ring
--------
Requires: Level 10
--------
Item Level: 75
--------
{ Implicit Modifier — Physical, Attack }
Adds 1 to 4 Physical Damage to Attacks
--------
{ Suffix Modifier "of the Volcano" (Tier: 3) — Elemental, Fire, Resistance }
+25% to Fire Resistance
`);
    const ironImplicit = ringFilters.find(
      (f) =>
        f.statRef === "Adds # to # Physical Damage to Attacks" &&
        f.tag === FilterTag.Implicit,
    );
    expect(ironImplicit?.disabled).toBe(true);

    const { filters: amuletFilters } = parseFilters(`Item Class: Amulets
Rarity: Rare
Sun Collar
Solar Amulet
--------
Requires: Level 40
--------
Item Level: 80
--------
{ Implicit Modifier — Spirit }
+15(10-15) to Spirit
--------
{ Suffix Modifier "of the Volcano" (Tier: 3) — Elemental, Fire, Resistance }
+25% to Fire Resistance
`);
    const solarImplicit = amuletFilters.find(
      (f) => f.statRef === "# to Spirit" && f.tag === FilterTag.Implicit,
    );
    expect(solarImplicit?.disabled).toBe(true);
  });

  it("checks explicit Spirit, +Skills, and rarity on a rare Amulet, but keeps veiled Amulet unchecked", () => {
    const amuletText = `Item Class: Amulets
Rarity: Rare
Storm Torc
Amber Amulet
--------
Requires: Level 60
--------
Item Level: 82
--------
{ Implicit Modifier — Attribute }
+15(10-15) to Strength
--------
{ Prefix Modifier "Commander's" (Tier: 2) — Spirit }
+42(36-45) to Spirit
{ Prefix Modifier "Dragon's" (Tier: 2) — Rarity }
25(20-30)% increased Rarity of Items found
{ Suffix Modifier "of the Brutal" (Tier: 1) — Attack, Gem }
+3 to Level of all Melee Skills
`;
    const { filters } = parseFilters(amuletText);
    expect(
      filters.find(
        (f) => f.statRef === "# to Spirit" && f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      filters.find(
        (f) =>
          f.statRef === "# to Level of all Melee Skills" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      filters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
    ).toBeUndefined();
    expect(
      filters.find(
        (f) =>
          f.statRef === "#% increased Rarity of Items found" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);

    const { filters: veiledFilters } = parseFilters(amuletText, (item) => {
      item.isVeiled = true;
    });
    expect(
      veiledFilters.find(
        (f) => f.statRef === "# to Spirit" && f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(true);
    expect(
      veiledFilters.find(
        (f) =>
          f.statRef === "# to Level of all Melee Skills" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(true);
    expect(
      veiledFilters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
    ).toBeUndefined();
    expect(
      veiledFilters.find(
        (f) =>
          f.statRef === "#% increased Rarity of Items found" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(true);
  });

  it("checks EV/ES, Spirit, resists, attributes, and life on a rare Body Armour while leaving augments unchecked", () => {
    const { filters } = parseFilters(`Item Class: Body Armours
Rarity: Rare
Dusk Vest
Adorned Coat
--------
Quality: +20% (augmented)
Evasion Rating: 850 (augmented)
Energy Shield: 310 (augmented)
--------
Requires: Level 65, 80 Dex, 80 Int
--------
Sockets: S
--------
Item Level: 82
--------
18% increased Armour, Evasion and Energy Shield (rune)
10% increased Rarity of Items found (rune)
--------
{ Prefix Modifier "Strong" (Tier: 2) — Life }
+110(100-119) to maximum Life
{ Prefix Modifier "Commander's" (Tier: 2) — Spirit }
+45(40-50) to Spirit
{ Suffix Modifier "of the Titan" (Tier: 2) — Attribute }
+26(25-30) to Strength
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+38(32-40)% to Fire Resistance
`);

    expect(
      filters.find((f) => f.tradeId[0] === "item.evasion_rating")?.disabled,
    ).toBe(false);
    expect(
      filters.find((f) => f.tradeId[0] === "item.energy_shield")?.disabled,
    ).toBe(false);
    expect(
      filters.find(
        (f) => f.statRef === "# to Spirit" && f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      filters.find((f) => f.statRef === "#% total Elemental Resistance")
        ?.disabled,
    ).toBe(false);
    expect(
      filters.find((f) => f.statRef === "+# total to Attributes")?.disabled,
    ).toBe(false);
    expect(
      filters.find((f) => f.statRef === "+# total maximum Life")?.disabled,
    ).toBe(false);
    const armourAugments = filters.filter((f) => f.tag === FilterTag.Augment);
    expect(armourAugments.length).toBeGreaterThan(0);
    expect(armourAugments.every((f) => f.disabled)).toBe(true);
  });

  it("checks Armour, flat phys attack, and flat ele attack pseudo on rare Gloves while leaving rarity unchecked", () => {
    const { filters } = parseFilters(`Item Class: Gloves
Rarity: Rare
Iron Grip
Adorned Gloves
--------
Quality: +20% (augmented)
Armour: 420 (augmented)
--------
Requires: Level 65, 80 Str
--------
Item Level: 82
--------
{ Prefix Modifier "Flaring" (Tier: 2) — Damage, Physical, Attack }
Adds 10(8-12) to 18(15-22) Physical Damage to Attacks
{ Prefix Modifier "Incinerating" (Tier: 2) — Damage, Elemental, Fire, Attack }
Adds 14(12-16) to 24(20-28) Fire damage to Attacks
{ Suffix Modifier "of Plunder" (Tier: 2) — Rarity }
20(18-24)% increased Rarity of Items found
`);

    expect(filters.find((f) => f.tradeId[0] === "item.armour")?.disabled).toBe(
      false,
    );
    expect(
      filters.find(
        (f) =>
          f.statRef === "Adds # to # Physical Damage to Attacks" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      filters.find((f) => f.tradeId[0] === "item.elemental_attack_damage")
        ?.disabled,
    ).toBe(false);
    expect(
      filters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
    ).toBeUndefined();
    expect(
      filters.find(
        (f) =>
          f.statRef === "#% increased Rarity of Items found" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(true);
  });

  it("leaves Rune/Augment rarity unchecked and auto-selects corrupted enchant rarity on a rare Ring", () => {
    const { filters } = parseFilters(`Item Class: Rings
Rarity: Rare
Grim Coil
Gold Ring
--------
Requires: Level 60
--------
Sockets: S
--------
Item Level: 82
--------
{ Corruption Enhancement }
8% increased Rarity of Items found
--------
10% increased Rarity of Items found (rune)
--------
{ Implicit Modifier — Rarity }
12(6-15)% increased Rarity of Items found
--------
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+30% to Fire Resistance
--------
Corrupted
`);

    expect(
      filters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
    ).toBeUndefined();
    const runeRarity = filters.find(
      (f) =>
        f.statRef === "#% increased Rarity of Items found" &&
        f.tag === FilterTag.Augment,
    );
    const corruptedRarity = filters.find(
      (f) =>
        f.statRef === "#% increased Rarity of Items found" &&
        f.tag === FilterTag.Corrupted,
    );
    expect(runeRarity?.disabled).toBe(true);
    expect(corruptedRarity?.disabled).toBe(false);
    expect(corruptedRarity?.tradeId).toEqual(["enchant.stat_3917489142"]);
  });

  it("leaves negative (reduced) rarity unchecked on a rare Ring", () => {
    const { filters } = parseFilters(`Item Class: Rings
Rarity: Rare
Cursed Loop
Ruby Ring
--------
Requires: Level 60
--------
Item Level: 82
--------
{ Prefix Modifier "of Scarcity" (Tier: 2) — Rarity }
5% reduced Rarity of Items found
--------
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+30% to Fire Resistance
`);

    expect(
      filters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
    ).toBeUndefined();
    const rarity = filters.find(
      (f) => f.statRef === "#% increased Rarity of Items found",
    );
    expect(rarity).toBeDefined();
    expect(rarity?.roll?.isNegated).toBe(true);
    expect(rarity?.disabled).toBe(true);
  });

  it("auto-selects implicit-only rarity on a rare Gold Ring and leaves explicit rarity unchecked on Helmet, Boots, and Weapon", () => {
    const { filters: ringFilters } = parseFilters(`Item Class: Rings
Rarity: Rare
Pure Band
Gold Ring
--------
Requires: Level 60
--------
Item Level: 82
--------
{ Implicit Modifier — Rarity }
14(6-15)% increased Rarity of Items found
--------
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+32% to Fire Resistance
`);
    const ringImplicitRarity = ringFilters.find(
      (f) =>
        f.statRef === "#% increased Rarity of Items found" &&
        f.tag === FilterTag.Implicit,
    );
    expect(ringImplicitRarity?.disabled).toBe(false);
    expect(ringImplicitRarity?.roll?.value).toBe(14);

    const nonJewelryItems = [
      `Item Class: Helmets
Rarity: Rare
Gilded Crown
Iron Crown
--------
Armour: 250
--------
Requires: Level 60, 80 Str
--------
Item Level: 82
--------
{ Suffix Modifier "of Plunder" (Tier: 2) — Rarity }
20(18-24)% increased Rarity of Items found
`,
      `Item Class: Boots
Rarity: Rare
Gilded Greaves
Iron Greaves
--------
Armour: 220
--------
Requires: Level 60, 80 Str
--------
Item Level: 82
--------
{ Suffix Modifier "of Plunder" (Tier: 2) — Rarity }
20(18-24)% increased Rarity of Items found
`,
      `Item Class: Daggers
Rarity: Rare
Gilded Fang
Cinquedea
--------
Physical Damage: 50-90
Critical Hit Chance: 10.00%
Attacks per Second: 1.50
--------
Requires: Level 60, 80 Dex, 80 Int
--------
Item Level: 82
--------
{ Suffix Modifier "of Plunder" (Tier: 2) — Rarity }
20(18-24)% increased Rarity of Items found
`,
    ];

    for (const raw of nonJewelryItems) {
      const { filters } = parseFilters(raw);
      expect(
        filters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
      ).toBeUndefined();
      const rarity = filters.find(
        (f) =>
          f.statRef === "#% increased Rarity of Items found" &&
          f.tag === FilterTag.Explicit,
      );
      expect(rarity?.disabled).toBe(true);
    }
  });

  it("checks +Skills on Wand, Staff, Sceptre, and Focus, Spirit on Sceptre, ES/Res/Attr on Focus, and suppresses weapon pseudos", () => {
    const { filters: wandFilters } = parseFilters(`Item Class: Wands
Rarity: Rare
Storm Branch
Withered Wand
--------
Requires: Level 70, 110 Int
--------
Sockets: S
--------
Item Level: 82
--------
+20 to Intelligence (rune)
10% increased Rarity of Items found (rune)
--------
{ Suffix Modifier "of the Magus" (Tier: 1) — Caster, Gem }
+4 to Level of all Spell Skills
{ Suffix Modifier "of the Titan" (Tier: 2) — Attribute }
+25 to Strength
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+30% to Fire Resistance
{ Prefix Modifier "Strong" (Tier: 2) — Life }
+70 to maximum Life
`);
    expect(
      wandFilters.find(
        (f) =>
          f.statRef === "# to Level of all Spell Skills" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      wandFilters.find((f) => f.statRef === "+# total to Attributes")?.disabled,
    ).toBe(true);
    expect(
      wandFilters.find((f) => f.statRef === "#% total Elemental Resistance")
        ?.disabled,
    ).toBe(true);
    expect(
      wandFilters.find((f) => f.statRef === "+# total maximum Life")?.disabled,
    ).toBe(true);
    const wandAugments = wandFilters.filter((f) => f.tag === FilterTag.Augment);
    expect(wandAugments.length).toBeGreaterThan(0);
    expect(wandAugments.every((f) => f.disabled)).toBe(true);

    const { filters: staffFilters } = parseFilters(`Item Class: Staves
Rarity: Rare
Rune Spire
Ashen Staff
--------
Requires: Level 70, 120 Int
--------
Item Level: 82
--------
{ Suffix Modifier "of the Magus" (Tier: 1) — Caster, Gem }
+6 to Level of all Fire Spell Skills
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+35% to Fire Resistance
`);
    expect(
      staffFilters.find(
        (f) =>
          f.statRef === "# to Level of all Fire Spell Skills" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      staffFilters.find((f) => f.statRef === "#% total Elemental Resistance")
        ?.disabled,
    ).toBe(true);

    const { filters: sceptreFilters } = parseFilters(`Item Class: Sceptres
Rarity: Rare
Soul Rod
Rattling Sceptre
--------
Spirit: 135 (augmented)
--------
Requires: Level 70, 90 Str, 90 Int
--------
Item Level: 82
--------
{ Prefix Modifier "Commander's" (Tier: 2) — Spirit }
35% increased Spirit
{ Suffix Modifier "of the Shepherd" (Tier: 1) — Minion, Gem }
+4 to Level of all Minion Skills
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+30% to Fire Resistance
`);
    expect(
      sceptreFilters.find((f) => f.tradeId[0] === "item.spirit")?.disabled,
    ).toBe(false);
    expect(
      sceptreFilters.find(
        (f) =>
          f.statRef === "# to Level of all Minion Skills" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      sceptreFilters.find((f) => f.statRef === "#% total Elemental Resistance")
        ?.disabled,
    ).toBe(true);

    const { filters: focusFilters } = parseFilters(`Item Class: Foci
Rarity: Rare
Mind Ward
Crystal Focus
--------
Quality: +20% (augmented)
Energy Shield: 350 (augmented)
--------
Requires: Level 70, 110 Int
--------
Item Level: 82
--------
{ Suffix Modifier "of the Magus" (Tier: 1) — Caster, Gem }
+2 to Level of all Spell Skills
{ Suffix Modifier "of the Titan" (Tier: 2) — Attribute }
+24 to Strength
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+32% to Fire Resistance
`);
    expect(
      focusFilters.find((f) => f.tradeId[0] === "item.energy_shield")?.disabled,
    ).toBe(false);
    expect(
      focusFilters.find(
        (f) =>
          f.statRef === "# to Level of all Spell Skills" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      focusFilters.find((f) => f.statRef === "+# total to Attributes")?.disabled,
    ).toBe(false);
    expect(
      focusFilters.find((f) => f.statRef === "#% total Elemental Resistance")
        ?.disabled,
    ).toBe(false);
  });

  it("keeps high-value oil anointment unchecked and visible on a modifiable rare Amulet and across fractured presets", () => {
    const { item, filters } = parseFilters(`Item Class: Amulets
Rarity: Rare
Storm Torc
Amber Amulet
--------
Requires: Level 60
--------
Item Level: 82
--------
{ Enhancement }
Allocates Augmented Flesh
--------
{ Implicit Modifier — Attribute }
+15(10-15) to Strength
--------
{ Prefix Modifier "Commander's" (Tier: 2) — Spirit }
+42(36-45) to Spirit
{ Prefix Modifier "Dragon's" (Tier: 2) — Rarity }
25(20-30)% increased Rarity of Items found
{ Suffix Modifier "of the Brutal" (Tier: 1) — Attack, Gem }
+3 to Level of all Melee Skills
`);
    expect(item.unknownModifiers).toHaveLength(0);

    const anoint = filters.find(
      (f) => f.tag === FilterTag.Enchant && f.statRef === "Allocates #",
    );
    expect(anoint).toBeDefined();
    expect(anoint!.disabled).toBe(true);
    expect(anoint!.hidden).toBeUndefined();
    expect(anoint!.oils).toBeDefined();
    expect(anoint!.oils).toContain("Potent Liquid Contempt");

    expect(
      filters.find(
        (f) => f.statRef === "# to Spirit" && f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      filters.find(
        (f) =>
          f.statRef === "# to Level of all Melee Skills" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);
    expect(
      filters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
    ).toBeUndefined();
    expect(
      filters.find(
        (f) =>
          f.statRef === "#% increased Rarity of Items found" &&
          f.tag === FilterTag.Explicit,
      )?.disabled,
    ).toBe(false);

    const fracturedItem = parseItem(`Item Class: Amulets
Rarity: Rare
Storm Torc
Amber Amulet
--------
Requires: Level 60
--------
Item Level: 82
--------
{ Enhancement }
Allocates Augmented Flesh
--------
{ Implicit Modifier — Attribute }
+15(10-15) to Strength
--------
{ Fractured Prefix Modifier "Commander's" (Tier: 2) — Spirit }
+42(36-45) to Spirit
{ Prefix Modifier "Dragon's" (Tier: 2) — Rarity }
25(20-30)% increased Rarity of Items found
{ Suffix Modifier "of the Brutal" (Tier: 1) — Attack, Gem }
+3 to Level of all Melee Skills
--------
Fractured Item
`);
    expect(fracturedItem.unknownModifiers).toHaveLength(0);

    const result = createPresets(fracturedItem, createTestCreateOptions());
    const pseudoPreset = result.presets.find(
      (p) => p.id === "filters.preset_pseudo",
    );
    const basePreset = result.presets.find(
      (p) => p.id === "filters.preset_base_item",
    );
    expect(pseudoPreset).toBeDefined();
    expect(basePreset).toBeDefined();

    for (const preset of [pseudoPreset!, basePreset!]) {
      const presetAnoint = preset.stats.find(
        (f) => f.tag === FilterTag.Enchant && f.statRef === "Allocates #",
      );
      expect(presetAnoint).toBeDefined();
      expect(presetAnoint!.disabled).toBe(true);
    }
  });

  it("keeps cheap oil anointment unchecked and hidden on a modifiable rare Amulet", () => {
    const { item, filters } = parseFilters(`Item Class: Amulets
Rarity: Rare
Storm Torc
Amber Amulet
--------
Requires: Level 60
--------
Item Level: 82
--------
Allocates Cooked (enchant)
--------
{ Implicit Modifier — Attribute }
+15(10-15) to Strength
--------
{ Prefix Modifier "Commander's" (Tier: 2) — Spirit }
+42(36-45) to Spirit
`);
    expect(item.unknownModifiers).toHaveLength(0);

    const anoint = filters.find(
      (f) => f.tag === FilterTag.Enchant && f.statRef === "Allocates #",
    );
    expect(anoint).toBeDefined();
    expect(anoint!.disabled).toBe(true);
    expect(anoint!.hidden).toBe("filters.hide_anointment");
  });

  it.each([
    ["cheap", "Allocates Cooked (enchant)"],
    ["high-value", "{ Enhancement }\nAllocates Augmented Flesh"],
  ])(
    "keeps %s anointment unchecked and visible on a corrupted rare Amulet",
    (_label, enchantBlock) => {
      const { item, filters } = parseFilters(`Item Class: Amulets
Rarity: Rare
Storm Torc
Amber Amulet
--------
Requires: Level 60
--------
Item Level: 82
--------
${enchantBlock}
--------
{ Implicit Modifier — Attribute }
+15(10-15) to Strength
--------
{ Prefix Modifier "Commander's" (Tier: 2) — Spirit }
+42(36-45) to Spirit
--------
Corrupted
`);
      expect(item.unknownModifiers).toHaveLength(0);

      const anoint = filters.find(
        (f) => f.tag === FilterTag.Enchant && f.statRef === "Allocates #",
      );
      expect(anoint).toBeDefined();
      expect(anoint!.disabled).toBe(true);
      expect(anoint!.hidden).toBeUndefined();
    },
  );

  it.each([
    ["high-value", "{ Enhancement }\nAllocates Augmented Flesh"],
    ["cheap", "Allocates Cooked (enchant)"],
  ])(
    "keeps %s anointment unchecked and visible on a Unique Amulet while auto-selecting up to 3 variable stats",
    (_label, enchantBlock) => {
      const { item, filters } = parseFilters(`Item Class: Amulets
Rarity: Unique
Choir of the Storm
Jade Amulet
--------
Requires: Level 60
--------
Item Level: 80
--------
${enchantBlock}
--------
{ Implicit Modifier — Mana }
24(20-30)% increased Mana Regeneration Rate
--------
Grants Skill: Level 13 Lightning Bolt
--------
{ Unique Modifier — Critical }
25(20-30)% increased Critical Hit Chance
{ Unique Modifier — Damage, Caster }
30(20-40)% increased Spell Damage
`);
      expect(item.unknownModifiers).toHaveLength(0);

      const anoint = filters.find(
        (f) => f.tag === FilterTag.Enchant && f.statRef === "Allocates #",
      );
      expect(anoint).toBeDefined();
      expect(anoint!.disabled).toBe(true);
      expect(anoint!.hidden).toBeUndefined();

      expect(
        filters.find(
          (f) =>
            f.statRef === "#% increased Mana Regeneration Rate" &&
            f.tag === FilterTag.Implicit,
        )?.disabled,
      ).toBe(false);
      expect(
        filters.find(
          (f) =>
            f.statRef === "#% increased Critical Hit Chance" &&
            f.tag === FilterTag.Explicit,
        )?.disabled,
      ).toBe(false);
      expect(
        filters.find(
          (f) =>
            f.statRef === "#% increased Spell Damage" &&
            f.tag === FilterTag.Explicit,
        )?.disabled,
      ).toBe(false);
    },
  );

  it("keeps anointment unchecked on a Normal Amulet via createExactStatFilters", () => {
    const item = parseItem(`Item Class: Amulets
Rarity: Normal
Amber Amulet
--------
Requires: Level 60
--------
Item Level: 80
--------
{ Enhancement }
Allocates Augmented Flesh
--------
{ Implicit Modifier — Attribute }
+15(10-15) to Strength
`);
    expect(item.unknownModifiers).toHaveLength(0);

    const filters = createExactStatFilters(item, item.statsByType, OPTS);
    const anoint = filters.find(
      (f) => f.tag === FilterTag.Enchant && f.statRef === "Allocates #",
    );
    expect(anoint).toBeDefined();
    expect(anoint!.disabled).toBe(true);
  });

  it("keeps explicit Allocates modifiers auto-selected on Megalomaniac", () => {
    const { item, filters } = parseFilters(`Item Class: Jewels
Rarity: Unique
Megalomaniac
Diamond
--------
Limited to: 1
--------
Item Level: 82
--------
{ Unique Modifier }
Allocates Cooked
Allocates Augmented Flesh
--------
Corrupted
`);
    expect(item.unknownModifiers).toHaveLength(0);

    const allocates = filters.filter((f) => f.statRef === "Allocates #");
    expect(allocates).toHaveLength(2);
    for (const filter of allocates) {
      expect(filter.disabled).toBe(false);
      expect(filter.tag).toBe(FilterTag.Variant);
      expect(filter.oils).toBeUndefined();
    }
  });
});

describe("fork config migration", () => {
  it("resets defaultAllSelected to false when forkConfigVersion is missing", async () => {
    const actualConfig =
      await vi.importActual<typeof ConfigModule>("@/web/Config");
    const legacy = actualConfig.defaultConfig();
    delete legacy.forkConfigVersion;
    const pc = legacy.widgets.find(
      (w) => w.wmType === "price-check",
    ) as PriceCheckWidget;
    pc.defaultAllSelected = true;

    const upgraded = actualConfig.__testExports.upgradeConfig(legacy);
    const upgradedPc = upgraded.widgets.find(
      (w) => w.wmType === "price-check",
    ) as PriceCheckWidget;

    expect(upgraded.forkConfigVersion).toBeGreaterThanOrEqual(1);
    expect(upgradedPc.defaultAllSelected).toBe(false);
  });

  it("preserves defaultAllSelected when forkConfigVersion is already 1", async () => {
    const actualConfig =
      await vi.importActual<typeof ConfigModule>("@/web/Config");
    const current = actualConfig.defaultConfig();
    current.forkConfigVersion = 1;
    const pc = current.widgets.find(
      (w) => w.wmType === "price-check",
    ) as PriceCheckWidget;
    pc.defaultAllSelected = true;

    const upgraded = actualConfig.__testExports.upgradeConfig(current);
    const upgradedPc = upgraded.widgets.find(
      (w) => w.wmType === "price-check",
    ) as PriceCheckWidget;

    expect(upgraded.forkConfigVersion).toBeGreaterThanOrEqual(1);
    expect(upgradedPc.defaultAllSelected).toBe(true);
  });
});
