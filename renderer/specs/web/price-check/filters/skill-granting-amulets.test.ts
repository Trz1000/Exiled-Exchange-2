import { beforeEach, describe, expect, it } from "vitest";
import { init } from "@/assets/data";
import { ItemCategory, ItemRarity, parseClipboard } from "@/parser";
import { createFilters } from "@/web/price-check/filters/create-item-filters";
import { createPresets } from "@/web/price-check/filters/create-presets";
import {
  createExactStatFilters,
  initUiModFilters,
} from "@/web/price-check/filters/create-stat-filters";
import { FilterTag } from "@/web/price-check/filters/interfaces";
import { createTradeRequest } from "@/web/price-check/trade/pathofexile-trade";
import { createTestCreateOptions } from "@specs/helper";
import { setupTests } from "@specs/vitest.setup";

const PORTENT_AMULET = `Item Class: Amulets
Rarity: Rare
Cataclysm Braid
Portent Amulet
--------
Quality (Attack Modifiers): +35% (augmented)
--------
Requires: Level 60
--------
Item Level: 80
--------
{ Enhancement }
Allocates Augmented Flesh
--------
{ Implicit Modifier }
-1 Suffix Modifier allowed
--------
Grants Skill: Level 18 Grim Bargain
--------
{ Fractured Prefix Modifier "Mirage's" (Tier: 1) — Evasion }
48(45-50)% increased Evasion Rating
{ Fractured Crafted Prefix Modifier "Breachlord's" (Tier: 1) }
+20% to Maximum Quality — Unscalable Value
{ Prefix Modifier "Marchioness'" (Tier: 2) }
+46(43-46) to Spirit
{ Suffix Modifier "of Battle" (Tier: 1) — Attack — 35% Increased }
+3 to Level of all Melee Skills
{ Desecrated Suffix Modifier "of Ferocity" (Tier: 2) — Damage, Critical }
30(30-34)% increased Critical Damage Bonus
--------
We reach for the promises lost...
--------
Fractured Item`;

const LAMENT_AMULET_LOW_LEVEL = `Item Class: Amulets
Rarity: Rare
Gloom Collar
Lament Amulet
--------
Requires: Level 40
--------
Item Level: 60
--------
{ Implicit Modifier }
-1 Prefix Modifier allowed
--------
Grants Skill: Level 11 Arctic Armour
--------
{ Prefix Modifier "Marchioness'" (Tier: 2) }
+46(43-46) to Spirit
{ Suffix Modifier "of Ferocity" (Tier: 2) — Damage, Critical }
30(30-34)% increased Critical Damage Bonus`;

const LAMENT_AMULET_HIGH_LEVEL = `Item Class: Amulets
Rarity: Rare
Soul Pendant
Lament Amulet
--------
Requires: Level 60
--------
Item Level: 80
--------
{ Implicit Modifier }
-1 Prefix Modifier allowed
--------
Grants Skill: Level 18 Raging Spirits
--------
{ Prefix Modifier "Marchioness'" (Tier: 2) }
+46(43-46) to Spirit
{ Suffix Modifier "of Ferocity" (Tier: 2) — Damage, Critical }
30(30-34)% increased Critical Damage Bonus`;

const NORMAL_LAMENT_AMULET = `Item Class: Amulets
Rarity: Normal
Lament Amulet
--------
Requires: Level 40
--------
Item Level: 75
--------
{ Implicit Modifier }
-1 Prefix Modifier allowed
--------
Grants Skill: Level 14 Arctic Armour`;

const ABSENT_AMULET_VEILED = `Item Class: Amulets
Rarity: Rare
Hollow Medallion
Absent Amulet
--------
Requires: Level 60
--------
Item Level: 80
--------
{ Implicit Modifier }
-1 Prefix Modifier allowed
-1 Suffix Modifier allowed
--------
Grants Skill: Level 18 Cast on Dodge
--------
{ Prefix Modifier "Veiled" }
Desecrated Prefix
{ Suffix Modifier "of Ferocity" (Tier: 2) — Damage, Critical }
30(30-34)% increased Critical Damage Bonus`;

const BLOODFORGED_AZURE_AMULET = `Item Class: Amulets
Rarity: Rare
Crimson Talisman
Azure Amulet
--------
Requires: Level 60
--------
Item Level: 80
--------
{ Implicit Modifier — Mana }
24(20-30)% increased Mana Regeneration Rate
--------
Grants Skill: Level 17 Unleash
--------
{ Prefix Modifier "Marchioness'" (Tier: 2) }
+46(43-46) to Spirit
{ Fractured Suffix Modifier "of Blood" (Tier: 1) }
Grants Skill: Unleash (fractured)
--------
Fractured Item`;

const REGULAR_GOLD_AMULET = `Item Class: Amulets
Rarity: Rare
Blight Choker
Gold Amulet
--------
Requires: Level 50
--------
Item Level: 78
--------
{ Implicit Modifier }
15(12-20)% increased Rarity of Items found
--------
{ Prefix Modifier "Marchioness'" (Tier: 2) }
+46(43-46) to Spirit`;

function makeWand(skillLevel: number) {
  return `Item Class: Wands
Rarity: Rare
Brimstone Branch
Withered Wand
--------
Requires: Level 60
--------
Item Level: 82
--------
Grants Skill: Level ${skillLevel} Chaos Bolt
--------
{ Prefix Modifier "Marchioness'" (Tier: 2) }
+46(43-46) to Spirit`;
}

const CHOIR_OF_THE_STORM = `Item Class: Amulets
Rarity: Unique
Choir of the Storm
Jade Amulet
--------
Requires: Level 60
--------
Item Level: 80
--------
{ Implicit Modifier — Attribute }
+12(10-15) to Dexterity
--------
Grants Skill: Level 13 Lightning Bolt
--------
{ Unique Modifier — Elemental, Lightning, Resistance }
+25(20-30)% to Lightning Resistance`;

describe("skill-granting Amulets", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("keeps base type and exact skill level enabled for Rare Portent Amulet presets", () => {
    const item = parseClipboard(PORTENT_AMULET)._unsafeUnwrap();
    expect(item.unknownModifiers).toHaveLength(0);
    expect(item.category).toBe(ItemCategory.Amulet);
    expect(item.info.refName).toBe("Portent Amulet");
    expect(item.isFractured).toBe(true);

    const opts = createTestCreateOptions();
    const result = createPresets(item, opts);
    expect(result.active).toBe("filters.preset_pseudo");

    const pseudoPreset = result.presets.find(
      (p) => p.id === "filters.preset_pseudo",
    )!;
    expect(pseudoPreset.filters.searchExact.baseType).toBe("Portent Amulet");
    expect(pseudoPreset.filters.searchRelaxed).toEqual({
      category: ItemCategory.Amulet,
      disabled: true,
    });

    const skillFilter = pseudoPreset.stats.find(
      (f) => f.statRef === "Grants Skill: Level # Grim Bargain",
    );
    expect(skillFilter).toBeDefined();
    expect(skillFilter!.tag).toBe(FilterTag.Skill);
    expect(skillFilter!.disabled).toBe(false);
    expect(skillFilter!.hidden).toBeUndefined();
    expect(skillFilter!.tradeId).toEqual(["skill.grim_bargain"]);
    expect(skillFilter!.roll?.value).toBe(18);
    expect(skillFilter!.roll?.min).toBe(18);
    expect(skillFilter!.roll?.max).toBeUndefined();
    expect(skillFilter!.roll?.default.min).toBe(18);

    const req = createTradeRequest(
      pseudoPreset.filters,
      pseudoPreset.stats,
      item,
    );
    expect(req.query.type).toBe("Portent Amulet");
    expect(req.query.filters.type_filters?.filters.category).toBeUndefined();
    expect(req.query.stats[0].filters).toContainEqual({
      id: "skill.grim_bargain",
      value: { min: 18, max: undefined },
      disabled: false,
    });

    // Clicking the header in FilterName.vue relaxes the search to Category: Amulet
    pseudoPreset.filters.searchRelaxed!.disabled = false;
    const relaxedReq = createTradeRequest(
      pseudoPreset.filters,
      pseudoPreset.stats,
      item,
    );
    expect(relaxedReq.query.type).toBeUndefined();
    expect(relaxedReq.query.filters.type_filters?.filters.category?.option).toBe(
      "accessory.amulet",
    );

    const basePreset = result.presets.find(
      (p) => p.id === "filters.preset_base_item",
    );
    expect(basePreset).toBeDefined();
    expect(basePreset!.filters.searchExact.baseType).toBe("Portent Amulet");
    expect(basePreset!.filters.searchRelaxed).toEqual({
      category: ItemCategory.Amulet,
      disabled: true,
    });

    const baseSkillFilter = basePreset!.stats.find(
      (f) => f.statRef === "Grants Skill: Level # Grim Bargain",
    );
    expect(baseSkillFilter).toBeDefined();
    expect(baseSkillFilter!.tag).toBe(FilterTag.Skill);
    expect(baseSkillFilter!.disabled).toBe(false);
    expect(baseSkillFilter!.hidden).toBeUndefined();
    expect(baseSkillFilter!.tradeId).toEqual(["skill.grim_bargain"]);
    expect(baseSkillFilter!.roll?.value).toBe(18);
    expect(baseSkillFilter!.roll?.min).toBe(18);
    expect(baseSkillFilter!.roll?.max).toBeUndefined();
    expect(baseSkillFilter!.roll?.default.min).toBe(18);
  });

  it.each([
    [
      "low-level Arctic Armour",
      LAMENT_AMULET_LOW_LEVEL,
      "Grants Skill: Level # Arctic Armour",
      "skill.new_new_arctic_armour",
      11,
    ],
    [
      "high-level Raging Spirits",
      LAMENT_AMULET_HIGH_LEVEL,
      "Grants Skill: Level # Raging Spirits",
      "skill.raging_spirits",
      18,
    ],
  ])(
    "keeps base type and exact skill level enabled for Lament Amulet (%s)",
    (_label, raw, statRef, tradeId, level) => {
      const item = parseClipboard(raw)._unsafeUnwrap();
      expect(item.unknownModifiers).toHaveLength(0);

      const opts = createTestCreateOptions();
      const itemFilters = createFilters(item, opts);
      const statFilters = initUiModFilters(item, opts);

      expect(itemFilters.searchExact.baseType).toBe("Lament Amulet");
      expect(itemFilters.searchRelaxed).toEqual({
        category: ItemCategory.Amulet,
        disabled: true,
      });

      const skillFilter = statFilters.find((f) => f.statRef === statRef);
      expect(skillFilter).toBeDefined();
      expect(skillFilter!.tag).toBe(FilterTag.Skill);
      expect(skillFilter!.disabled).toBe(false);
      expect(skillFilter!.hidden).toBeUndefined();
      expect(skillFilter!.tradeId).toEqual([tradeId]);
      expect(skillFilter!.roll?.value).toBe(level);
      expect(skillFilter!.roll?.min).toBe(level);
      expect(skillFilter!.roll?.max).toBeUndefined();
      expect(skillFilter!.roll?.default.min).toBe(level);

      const req = createTradeRequest(itemFilters, statFilters, item);
      expect(req.query.type).toBe("Lament Amulet");
      expect(req.query.stats[0].filters).toContainEqual({
        id: tradeId,
        value: { min: level, max: undefined },
        disabled: false,
      });
    },
  );

  it("keeps base type and exact skill level enabled for Normal Lament Amulet", () => {
    const item = parseClipboard(NORMAL_LAMENT_AMULET)._unsafeUnwrap();
    expect(item.unknownModifiers).toHaveLength(0);
    expect(item.rarity).toBe(ItemRarity.Normal);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, { ...opts, exact: true });
    const statFilters = createExactStatFilters(item, item.statsByType, opts);

    expect(itemFilters.searchExact.baseType).toBe("Lament Amulet");
    expect(itemFilters.searchRelaxed).toEqual({
      category: ItemCategory.Amulet,
      disabled: true,
    });

    const skillFilter = statFilters.find(
      (f) => f.statRef === "Grants Skill: Level # Arctic Armour",
    );
    expect(skillFilter).toBeDefined();
    expect(skillFilter!.tag).toBe(FilterTag.Skill);
    expect(skillFilter!.disabled).toBe(false);
    expect(skillFilter!.hidden).toBeUndefined();
    expect(skillFilter!.roll?.value).toBe(14);
    expect(skillFilter!.roll?.min).toBe(14);
    expect(skillFilter!.roll?.max).toBeUndefined();
    expect(skillFilter!.roll?.default.min).toBe(14);
  });

  it("keeps Absent Amulet base type and Cast on Dodge skill enabled even when veiled", () => {
    const item = parseClipboard(ABSENT_AMULET_VEILED)._unsafeUnwrap();
    expect(item.unknownModifiers).toHaveLength(0);
    expect(item.isVeiled).toBe(true);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    const statFilters = initUiModFilters(item, opts);

    expect(itemFilters.searchExact.baseType).toBe("Absent Amulet");
    expect(itemFilters.searchRelaxed).toEqual({
      category: ItemCategory.Amulet,
      disabled: true,
    });

    const skillFilter = statFilters.find(
      (f) => f.statRef === "Grants Skill: Level # Cast on Dodge",
    );
    expect(skillFilter).toBeDefined();
    expect(skillFilter!.tag).toBe(FilterTag.Skill);
    expect(skillFilter!.disabled).toBe(false);
    expect(skillFilter!.hidden).toBeUndefined();
    expect(skillFilter!.tradeId).toEqual(["skill.cast_on_dodge"]);
    expect(skillFilter!.roll?.value).toBe(18);
    expect(skillFilter!.roll?.min).toBe(18);
    expect(skillFilter!.roll?.max).toBeUndefined();
    expect(skillFilter!.roll?.default.min).toBe(18);
  });

  it("keeps skill filter enabled on Bloodforged Azure Amulet without locking base type", () => {
    const item = parseClipboard(BLOODFORGED_AZURE_AMULET)._unsafeUnwrap();
    expect(item.unknownModifiers).toHaveLength(0);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    const statFilters = initUiModFilters(item, opts);

    expect(itemFilters.searchRelaxed).toEqual({
      category: ItemCategory.Amulet,
      disabled: false,
    });

    const skillFilter = statFilters.find(
      (f) => f.statRef === "Grants Skill: Level # Unleash",
    );
    expect(skillFilter).toBeDefined();
    expect(skillFilter!.tag).toBe(FilterTag.Skill);
    expect(skillFilter!.disabled).toBe(false);
    expect(skillFilter!.hidden).toBeUndefined();
    expect(skillFilter!.tradeId).toEqual(["skill.unleash"]);
    expect(skillFilter!.roll?.value).toBe(17);
    expect(skillFilter!.roll?.min).toBe(17);
    expect(skillFilter!.roll?.max).toBeUndefined();
    expect(skillFilter!.roll?.default.min).toBe(17);
  });

  it("still relaxes regular Gold Amulet to Category: Amulet", () => {
    const item = parseClipboard(REGULAR_GOLD_AMULET)._unsafeUnwrap();
    expect(item.unknownModifiers).toHaveLength(0);

    const itemFilters = createFilters(item, createTestCreateOptions());
    expect(itemFilters.searchRelaxed).toEqual({
      category: ItemCategory.Amulet,
      disabled: false,
    });
  });

  it("preserves < 19 hiding behavior for Withered Wand skills", () => {
    const opts = createTestCreateOptions();

    const wand18 = parseClipboard(makeWand(18))._unsafeUnwrap();
    expect(wand18.unknownModifiers).toHaveLength(0);
    const wand18Skill = initUiModFilters(wand18, opts).find(
      (f) => f.tag === FilterTag.Skill,
    );
    expect(wand18Skill).toBeDefined();
    expect(wand18Skill!.disabled).toBe(true);
    expect(wand18Skill!.hidden).toBe("filters.hide_not_max_level");

    const wand19 = parseClipboard(makeWand(19))._unsafeUnwrap();
    expect(wand19.unknownModifiers).toHaveLength(0);
    const wand19Skill = initUiModFilters(wand19, opts).find(
      (f) => f.tag === FilterTag.Skill,
    );
    expect(wand19Skill).toBeDefined();
    expect(wand19Skill!.disabled).toBe(false);
    expect(wand19Skill!.hidden).toBeUndefined();
  });

  it("preserves < 19 hiding behavior for Unique Amulets (Choir of the Storm)", () => {
    const item = parseClipboard(CHOIR_OF_THE_STORM)._unsafeUnwrap();
    expect(item.unknownModifiers).toHaveLength(0);
    expect(item.rarity).toBe(ItemRarity.Unique);
    expect(item.category).toBe(ItemCategory.Amulet);

    const skillFilter = initUiModFilters(item, createTestCreateOptions()).find(
      (f) => f.tag === FilterTag.Skill,
    );
    expect(skillFilter).toBeDefined();
    expect(skillFilter!.disabled).toBe(true);
    expect(skillFilter!.hidden).toBe("filters.hide_not_max_level");
  });
});
