# ![Perfect Jewelers Orb](../renderer/public/images/jeweler.png) Exiled Exchange 2 (Custom Fork)

[![Latest Fork Release](https://img.shields.io/github/v/release/Trz1000/Exiled-Exchange-2?style=plastic&label=latest%20release)](https://github.com/Trz1000/Exiled-Exchange-2/releases/latest)
[![Issues](https://img.shields.io/github/issues/Trz1000/Exiled-Exchange-2?style=plastic)](https://github.com/Trz1000/Exiled-Exchange-2/issues)

A custom Windows fork of [Exiled Exchange 2](https://github.com/Kvan7/Exiled-Exchange-2) (itself a fork of [Awakened PoE Trade](https://github.com/SnosMe/awakened-poe-trade)) for Path of Exile 2 price checking. It stays synced with upstream automatically twice a day and adds smarter default price-check filters, endgame crafting/unique support, and bug fixes.

## Why This Fork Exists (What's Different)

- **Smarter, category-aware default stat selection**
  - Automatically pre-selects high-value mods based on item slot so price checks require fewer manual clicks:
    - Flat Physical damage to Attacks on **Rings, Gloves, and Quivers**
    - `+ to Level of all ... Skills` on **Amulets, Wands, Staves, Sceptres, and Foci**
    - **Spirit** on **Amulets and Body Armours**
    - **Attack Speed** and **Critical Hit Chance** on martial weapons (when rolled outside augments)
  - Replaces individual Strength / Dexterity / Intelligence defaults with a single **`+# total to Attributes`** pseudo filter so searches aren't over-constrained by exact attribute types.
  - Adds weighted-sum pseudo filters for **`total Elemental damage to Attacks`** (Fire + Cold + Lightning flat attack damage combined) and **`total increased Rarity of Items found`** (summing explicit, implicit, corrupted, desecrated, and enchant sources).
  - Leaves defensive and attribute pseudo filters unchecked on weapons by default so weapon price checks focus on DPS and attack stats.
- **Runeforged, Runemastered & Mutated/Cultivated Vaal Uniques**
  - Detects **Runeforged**, **Runemastered**, and **Mutated / Cultivated** Vaal Uniques with dedicated filter pills in the price-check header.
  - Preserves and exposes armour defence filters (Armour / Evasion / Energy Shield / Block) on Runeforged/Runemastered and Mutated Uniques, plus weapon DPS and property filters on Unique weapons.
- **Skill-granting Amulets**
  - Recognizes granted skills (and skill level) on non-unique Amulets, keeps the granted skill filter available, and displays the granted skill in trade listings.
- **3-socket armour augment counting fix**
  - Fixes augment socket counting when multi-stat or negative-value augments are socketed in 3-socket armours.
- **Automated upstream sync & Windows auto-updates**
  - Rebases onto [Kvan7/Exiled-Exchange-2](https://github.com/Kvan7/Exiled-Exchange-2) twice daily and publishes updated Windows Setup (with built-in auto-updates) and Portable builds automatically.

## Download & Install (Windows)

1. Download **`Exiled-Exchange-2-Setup-<version>.exe`** from the **[Latest Release](https://github.com/Trz1000/Exiled-Exchange-2/releases/latest)** *(recommended over Portable so you get automatic updates)*.
2. If you already have official Exiled Exchange 2 installed, **quit it first**. Installing this Setup replaces it in-place and keeps all of your existing settings and hotkeys (`%APPDATA%\exiled-exchange-2`).
3. On first run, Windows Defender SmartScreen will likely show *"Windows protected your PC"* because builds are unsigned (same as upstream) — click **More info → Run anyway**.
4. Confirm you're running the fork by checking for `-fork.<N>` in the system tray tooltip or **Settings → About**.

> [!NOTE]
> - **One-time config change for existing EE2 users:** On first launch, a one-time migration sets *"Select all stats by default"* to off so the category-aware defaults take effect. You can toggle it back on anytime in **Settings → Price check**.
> - **Switching back to official EE2:** Quit the app and run the official installer from [Kvan7/Exiled-Exchange-2/releases](https://github.com/Kvan7/Exiled-Exchange-2/releases). Your settings remain intact.
> - **Platform & language:** Prebuilt releases currently target **Windows** only; new filter/item detection features are built primarily for the **English** game client.

## Bug Reports & Feedback

Please report bugs or suggestions for this fork on **[this repository's Issues page](https://github.com/Trz1000/Exiled-Exchange-2/issues)** rather than Kvan7's upstream tracker.

## Upstream & Acknowledgments

- [Exiled Exchange 2 (upstream)](https://github.com/Kvan7/Exiled-Exchange-2) — [FAQ](https://kvan7.github.io/Exiled-Exchange-2/faq)
- [Awakened PoE Trade](https://github.com/SnosMe/awakened-poe-trade)
- [libuiohook](https://github.com/kwhat/libuiohook)
- [RePoE](https://github.com/brather1ng/RePoE)
- [poeprices.info](https://www.poeprices.info/)
- [poe.ninja](https://poe.ninja/)
