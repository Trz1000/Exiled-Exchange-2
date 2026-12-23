import { BaseType, ITEM_BY_REF, ITEM_BY_TRANSLATED } from "@/assets/data";

export type RuneforgedTier = "Runeforged" | "Runemastered";

const RUNEFORGED_PREFIX_RE = /^(Runemastered|Runeforged)\s+/;

export function stripRuneforgedPrefix(name: string): string {
  return name.replace(RUNEFORGED_PREFIX_RE, "");
}

export function detectRuneforgedTier(item: {
  info?: BaseType;
  baseType?: string;
  name?: string;
}): RuneforgedTier | undefined {
  if (item.info?.namespace === "GEM") {
    return undefined;
  }

  const candidates = [
    item.info?.unique?.base,
    item.info?.refName,
    item.baseType,
    item.name,
  ];

  for (const candidate of candidates) {
    const match = candidate?.match(RUNEFORGED_PREFIX_RE);
    if (match) {
      return match[1] as RuneforgedTier;
    }
  }

  if (item.info?.tags?.includes("runeforged")) {
    return "Runeforged";
  }

  return undefined;
}

export function resolveRuneforgedUniqueInfo(
  info: BaseType[],
  baseType: string | undefined,
): BaseType[] {
  const exactMatch = info.filter((entry) => entry.unique!.base === baseType);
  if (exactMatch.length) {
    return exactMatch;
  }

  if (baseType) {
    const baseInfo = ITEM_BY_TRANSLATED("ITEM", baseType);
    if (baseInfo?.length) {
      const translatedMatch = info.filter(
        (entry) => entry.unique!.base === baseInfo[0].refName,
      );
      if (translatedMatch.length) {
        return translatedMatch;
      }
    }

    if (RUNEFORGED_PREFIX_RE.test(baseType)) {
      const resolvedBase =
        ITEM_BY_REF("ITEM", baseType)?.[0] ??
        ITEM_BY_TRANSLATED("ITEM", baseType)?.[0];
      return [
        {
          ...info[0],
          unique: {
            ...info[0].unique!,
            base: resolvedBase?.refName ?? baseType,
          },
          tags: info[0].tags.includes("runeforged")
            ? info[0].tags
            : [...info[0].tags, "runeforged"],
        },
      ];
    }
  }

  return info;
}
