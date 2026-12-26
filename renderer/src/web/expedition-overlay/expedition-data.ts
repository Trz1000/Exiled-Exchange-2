export type RuneTier = "gold" | "rare" | "standard";
export type RuneRating = "great" | "good" | "caution" | "neutral";

export interface RuneshapeMeta {
  name: string;
  tier: RuneTier;
  rating: RuneRating;
  effect: string;
}

export interface RuneshapeRecipe {
  name: string;
  qty: number;
  runes: string[];
}

export interface ExpeditionDataset {
  schemaVersion: number;
  runes: Record<string, RuneshapeMeta>;
  recipes: RuneshapeRecipe[];
}

export interface IndexedRecipe {
  recipe: RuneshapeRecipe;
  normName: string;
  normBaseName: string; // with trailing "(level N)" stripped
  level: number | null;
}

export interface ExpeditionDatasetIndex {
  runes: Record<string, RuneshapeMeta>;
  recipes: IndexedRecipe[];
  byNormNameAndQty: Map<string, IndexedRecipe[]>;
  byNormName: Map<string, IndexedRecipe[]>;
  byNormBaseName: Map<string, IndexedRecipe[]>;
}

export function normalizeLookupName(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’`]/g, "'")
    .replace(/[^a-z0-9'() ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripLevelSuffix(name: string): {
  baseName: string;
  level: number | null;
} {
  const m = name.match(/^(.+?)\s*\(level\s*(\d+)\)\s*$/i);
  if (!m) {
    return { baseName: name.trim(), level: null };
  }
  return { baseName: m[1].trim(), level: Number(m[2]) };
}

export function buildDatasetIndex(
  dataset: ExpeditionDataset,
): ExpeditionDatasetIndex {
  const byNormNameAndQty = new Map<string, IndexedRecipe[]>();
  const byNormName = new Map<string, IndexedRecipe[]>();
  const byNormBaseName = new Map<string, IndexedRecipe[]>();
  const indexed: IndexedRecipe[] = [];

  for (const recipe of dataset.recipes) {
    const normName = normalizeLookupName(recipe.name);
    const { baseName, level } = stripLevelSuffix(recipe.name);
    const normBaseName = normalizeLookupName(baseName);
    const entry: IndexedRecipe = {
      recipe,
      normName,
      normBaseName,
      level,
    };
    indexed.push(entry);

    const exactKey = `${normName}|${recipe.qty}`;
    const exactList = byNormNameAndQty.get(exactKey);
    if (exactList) exactList.push(entry);
    else byNormNameAndQty.set(exactKey, [entry]);

    const list = byNormName.get(normName);
    if (list) list.push(entry);
    else byNormName.set(normName, [entry]);

    const baseList = byNormBaseName.get(normBaseName);
    if (baseList) baseList.push(entry);
    else byNormBaseName.set(normBaseName, [entry]);
  }

  return {
    runes: dataset.runes,
    recipes: indexed,
    byNormNameAndQty,
    byNormName,
    byNormBaseName,
  };
}

let cachedPromise: Promise<ExpeditionDatasetIndex | null> | null = null;

export async function loadExpeditionDataset(): Promise<ExpeditionDatasetIndex | null> {
  if (!cachedPromise) {
    cachedPromise = (async () => {
      try {
        const res = await fetch(
          `${import.meta.env.BASE_URL}data/en/expedition-runes.json`,
        );
        if (!res.ok) return null;
        const json = (await res.json()) as ExpeditionDataset;
        if (!json || !Array.isArray(json.recipes)) return null;
        return buildDatasetIndex(json);
      } catch {
        return null;
      }
    })();
  }
  return await cachedPromise;
}
