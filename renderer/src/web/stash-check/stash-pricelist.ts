import { computed, shallowRef, triggerRef } from "vue";
import { createGlobalState } from "@vueuse/core";
import type {
  StashGridRegion,
  StashSnapshotProgress,
  StashSnapshotResult,
} from "@ipc/types";
import { parseClipboard, type ParsedItem } from "@/parser";
import { Host } from "@/web/background/IPC";
import { useLeagues } from "@/web/background/Leagues";
import { usePoeninja, type ExchangeRates } from "@/web/background/Prices";
import { AppConfig } from "@/web/Config";
import type { PriceCheckWidget } from "@/web/overlay/widgets";
import { RATE_LIMIT_RULES } from "@/web/price-check/trade/common";
import {
  createTradeRequest,
  requestResults,
  requestTradeResultList,
  type PricingResult,
} from "@/web/price-check/trade/pathofexile-trade";
import type { RateLimiter } from "@/web/price-check/trade/RateLimiter";
import {
  buildSmartStashPlan,
  type SmartStashPlan,
} from "./smart-filter";
import type { StashPriceCheckWidget } from "./widget";

export type StashItemStatus =
  | "queued"
  | "checking"
  | "priced"
  | "base"
  | "no-match"
  | "trimmed"
  | "skipped"
  | "error";

export interface StashEvaluatedItem {
  id: string;
  col: number;
  row: number;
  w: number;
  h: number;
  clipboard: string;
  parsed?: ParsedItem;
  name: string;
  status: StashItemStatus;
  reason: string;
  chaosPrice?: number;
  totalHits?: number;
  isRareBase: boolean;
  isSpecialBase: boolean;
  openMods: number;
  keptStatCount: number;
  keptStatLabels: string[];
  error?: string;
  plan?: SmartStashPlan;
}

const DEFAULT_REGION: StashGridRegion = {
  x: 0.016,
  y: 0.132,
  width: 0.33,
  height: 0.585,
};

const MANUAL_PAUSE_MS = 12_000;
const TOAST_DURATION_MS = 8_000;
const MIN_PACE_SECONDS = 5;
const MAX_PACE_SECONDS = 60;

/**
 * Checks whether every limiter in a set retains conservative user headroom.
 * Reserves `max(2, ceil(max * 0.35))` tokens so manual price checks never hit
 * trade rate-limit exhaustion. Safely allows `available >= 1` for tiny (`max <= 2`)
 * bootstrap limiters before server headers arrive.
 */
export function hasRateLimitHeadroom(
  limiters: Iterable<Pick<RateLimiter, "max" | "available">>,
): boolean {
  for (const l of limiters) {
    if (l.max <= 2) {
      if (l.available < 1) return false;
      continue;
    }
    const reserve = Math.max(2, Math.ceil(l.max * 0.35));
    const minAvailable = Math.min(l.max, reserve + 1);
    if (l.available < minAvailable) {
      return false;
    }
  }
  return true;
}

/**
 * Converts a trade listing price to Chaos Orbs using live poe.ninja rates.
 */
export function listingToChaos(
  amount: number,
  currency: string,
  rates: ExchangeRates,
): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const c = currency.toLowerCase().trim();
  if (c === "chaos") return amount;

  const chaosPerDiv = rates.chaos;
  const exPerDiv = rates.exalted;

  if (c === "divine" || c === "div") {
    return chaosPerDiv && chaosPerDiv > 0 ? amount * chaosPerDiv : null;
  }
  if (c === "exalted" || c === "ex" || c === "exa") {
    if (chaosPerDiv && chaosPerDiv > 0 && exPerDiv && exPerDiv > 0) {
      return amount * (chaosPerDiv / exPerDiv);
    }
    return null;
  }
  return null;
}

/**
 * Estimates a robust Chaos Orb price from fetched trade results:
 * - Drops gone / unpriced listings
 * - Collapses duplicate accounts (keeps cheapest per seller)
 * - Filters extreme low outliers (< 55% of 3rd-cheapest seller when >= 4 sellers)
 * - Returns 3rd-cheapest (>= 4 sellers) or median of up to 5 cheapest sellers
 */
export function estimatePriceInChaos(
  results: readonly Pick<
    PricingResult,
    "accountName" | "priceAmount" | "priceCurrency" | "gone"
  >[],
  rates: ExchangeRates,
): number | null {
  const bestBySeller = new Map<string, number>();

  for (const res of results) {
    if (res.gone) continue;
    const chaos = listingToChaos(res.priceAmount, res.priceCurrency, rates);
    if (chaos == null || chaos <= 0) continue;
    const seller = res.accountName || `anon:${bestBySeller.size}`;
    const prev = bestBySeller.get(seller);
    if (prev == null || chaos < prev) {
      bestBySeller.set(seller, chaos);
    }
  }

  let prices = Array.from(bestBySeller.values()).sort((a, b) => a - b);
  if (prices.length === 0) return null;

  if (prices.length >= 4) {
    const anchor = prices[2];
    const filtered = prices.filter((p) => p >= anchor * 0.55);
    if (filtered.length >= 3) {
      prices = filtered;
    }
    return prices.length >= 3 ? prices[2] : median(prices.slice(0, 5));
  }

  return median(prices.slice(0, 5));
}

export function formatShortChaosPrice(
  chaos: number,
  rates: ExchangeRates,
): string {
  const chaosPerDiv = rates.chaos;
  if (chaosPerDiv && chaosPerDiv > 0 && chaos >= chaosPerDiv * 0.9) {
    const div = chaos / chaosPerDiv;
    const rounded = div >= 10 ? Math.round(div) : Number(div.toFixed(1));
    return `${rounded}d`;
  }
  if (chaos >= 10) return `${Math.round(chaos)}c`;
  if (chaos >= 1) return `${Number(chaos.toFixed(1))}c`;
  return "<1c";
}

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export const useStashPriceCheck = createGlobalState(() => {
  const poeninja = usePoeninja();
  const leagues = useLeagues();

  const items = shallowRef<StashEvaluatedItem[]>([]);
  const gridSize = shallowRef<12 | 24>(12);
  const region = shallowRef<StashGridRegion>({ ...DEFAULT_REGION });
  const overlayApplied = shallowRef(false);
  const isSnapshotting = shallowRef(false);
  const snapshotProgress = shallowRef<StashSnapshotProgress | null>(null);
  const isProcessing = shallowRef(false);
  const pausedReason = shallowRef<string | null>(null);
  const completionToast = shallowRef<string | null>(null);
  const lastError = shallowRef<string | null>(null);

  let manualPauseUntil = 0;
  let lastApiCallAt = 0;
  let retryAfterUntil = 0;
  let loopRunning = false;
  let generation = 0;
  let hadQueuedInRun = false;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let listenersAttached = false;

  const getWidget = () =>
    AppConfig<StashPriceCheckWidget>("stash-price-check");

  const totalCount = computed(() => items.value.length);
  const doneCount = computed(
    () =>
      items.value.filter(
        (it) => it.status !== "queued" && it.status !== "checking",
      ).length,
  );
  const queuedCount = computed(
    () =>
      items.value.filter(
        (it) => it.status === "queued" || it.status === "checking",
      ).length,
  );
  const hitCount = computed(() => {
    const minChaos = getWidget()?.minPriceThresholdChaos ?? 5;
    return items.value.filter(
      (it) =>
        it.status === "priced" &&
        it.chaosPrice != null &&
        it.chaosPrice >= minChaos,
    ).length;
  });
  const baseCount = computed(
    () => items.value.filter((it) => it.status === "base").length,
  );
  const checkingName = computed(
    () => items.value.find((it) => it.status === "checking")?.name ?? null,
  );
  const noMatchCount = computed(
    () => items.value.filter((it) => it.status === "no-match").length,
  );
  const trimmedCount = computed(
    () => items.value.filter((it) => it.status === "trimmed").length,
  );
  const skippedCount = computed(
    () => items.value.filter((it) => it.status === "skipped").length,
  );
  const hasSnapshot = computed(() => items.value.length > 0);

  function showToast(msg: string, ms = TOAST_DURATION_MS) {
    completionToast.value = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      completionToast.value = null;
      toastTimer = null;
    }, ms);
  }

  function attachListeners() {
    if (listenersAttached) return;
    listenersAttached = true;

    Host.onEvent("MAIN->OVERLAY::stash-snapshot-progress", (p) => {
      snapshotProgress.value = p;
    });

    Host.onEvent("MAIN->OVERLAY::stash-snapshot-result", (res) => {
      isSnapshotting.value = false;
      snapshotProgress.value = null;
      if (res.error) {
        lastError.value = res.error;
        showToast(res.error, 5000);
      } else {
        lastError.value = null;
      }
      if (res.items.length > 0) {
        ingestSnapshot(res);
      } else if (!res.error && !res.cancelled) {
        items.value = [];
        overlayApplied.value = false;
        showToast("No items found in stash tab", 4000);
      }
    });

    Host.onEvent("MAIN->CLIENT::item-text", (e) => {
      if (e.target === "price-check") {
        manualPauseUntil = Date.now() + MANUAL_PAUSE_MS;
      }
    });
  }

  function ingestSnapshot(res: StashSnapshotResult) {
    generation++;
    poeninja.queuePricesFetch();

    const cfg = getWidget();
    const pcCfg = AppConfig<PriceCheckWidget>("price-check");
    const league = leagues.selectedId.value ?? "Standard";
    const listingType = pcCfg?.listingType ?? "securable";
    const minThreshold = cfg?.minPriceThresholdChaos ?? 5;
    const rates = poeninja.allRates.value;

    gridSize.value = res.gridSize;
    region.value = { ...res.region };
    overlayApplied.value = false;

    const evaluated: StashEvaluatedItem[] = [];
    for (let i = 0; i < res.items.length; i++) {
      const raw = res.items[i];
      const parsedRes = parseClipboard(raw.clipboard);
      if (parsedRes.isErr()) {
        evaluated.push({
          id: `${raw.col},${raw.row}-${i}`,
          col: raw.col,
          row: raw.row,
          w: 1,
          h: 1,
          clipboard: raw.clipboard,
          name: "Unknown",
          status: "skipped",
          reason: "Unparseable",
          isRareBase: false,
          isSpecialBase: false,
          openMods: 0,
          keptStatCount: 0,
          keptStatLabels: [],
        });
        continue;
      }

      const parsed = parsedRes.value;
      const plan = buildSmartStashPlan(parsed, {
        league,
        listingType,
        minPriceThresholdChaos: minThreshold,
        findPrice: (q) => poeninja.findPriceByQuery(q),
        rates,
      });

      const entry: StashEvaluatedItem = {
        id: `${raw.col},${raw.row}-${i}`,
        col: raw.col,
        row: raw.row,
        w: parsed.info.w ?? 1,
        h: parsed.info.h ?? 1,
        clipboard: raw.clipboard,
        parsed,
        name: parsed.info.name,
        status: "skipped",
        reason: plan.reason,
        isRareBase: plan.isRareBase,
        isSpecialBase: plan.isSpecialBase,
        openMods: plan.openMods,
        keptStatCount: plan.keptStatCount,
        keptStatLabels: plan.keptStatLabels,
        plan,
      };

      switch (plan.kind) {
        case "skip":
          entry.status = "skipped";
          break;
        case "trimmed":
          entry.status = "trimmed";
          break;
        case "instant-price":
          entry.status = "priced";
          entry.chaosPrice = plan.instantChaosPrice;
          break;
        case "base-instant":
          entry.status = "base";
          entry.chaosPrice = plan.instantChaosPrice;
          break;
        case "trade-search":
        case "base-trade-search":
          entry.status = "queued";
          break;
      }

      evaluated.push(entry);
    }

    items.value = evaluated;
    const queued = evaluated.filter((e) => e.status === "queued").length;
    const instant = evaluated.filter(
      (e) => e.status === "priced" || e.status === "base",
    ).length;
    const trimmed = evaluated.filter((e) => e.status === "trimmed").length;
    const skipped = evaluated.filter((e) => e.status === "skipped").length;
    hadQueuedInRun = queued > 0;

    if (queued === 0) {
      isProcessing.value = false;
      pausedReason.value = null;
      if (cfg?.showCompletionToast !== false) {
        const parts = [`${hitCount.value} hits`, `${baseCount.value} bases`];
        if (trimmed > 0) parts.push(`${trimmed} low-roll`);
        if (skipped > 0) parts.push(`${skipped} skipped`);
        showToast(
          `Scan complete (${evaluated.length} items): ${parts.join(" · ")}`,
        );
      }
    } else {
      const parts = [`${queued} queued`];
      if (instant > 0) parts.push(`${instant} instant`);
      if (trimmed > 0) parts.push(`${trimmed} low-roll`);
      if (skipped > 0) parts.push(`${skipped} skipped`);
      showToast(
        `Snapshotted ${evaluated.length} items: ${parts.join(" · ")}`,
        5000,
      );
      startLoop(generation).catch(() => {});
    }
  }

  async function startLoop(runGen: number) {
    if (loopRunning) return;
    loopRunning = true;
    isProcessing.value = true;

    try {
      while (true) {
        if (runGen !== generation) break;
        const nextIdx = items.value.findIndex((it) => it.status === "queued");
        if (nextIdx === -1) {
          pausedReason.value = null;
          if (hadQueuedInRun && getWidget()?.showCompletionToast !== false) {
            const parts = [
              `${hitCount.value} hits`,
              `${baseCount.value} bases`,
            ];
            if (noMatchCount.value > 0) {
              parts.push(`${noMatchCount.value} no-match`);
            }
            showToast(
              `Stash pricing done (${totalCount.value} items): ${parts.join(" · ")}`,
            );
          }
          hadQueuedInRun = false;
          break;
        }

        // Wait for manual price-check pause, retry backoff, pace delay, and rate-limit headroom
        const now = Date.now();
        if (now < manualPauseUntil) {
          pausedReason.value = "Paused for manual check";
          await sleep(Math.min(1000, manualPauseUntil - now));
          continue;
        }
        if (now < retryAfterUntil) {
          const secs = Math.ceil((retryAfterUntil - now) / 1000);
          pausedReason.value = `Cooling down (${secs}s)`;
          await sleep(Math.min(1000, retryAfterUntil - now));
          continue;
        }

        const paceSec = Math.min(
          MAX_PACE_SECONDS,
          Math.max(MIN_PACE_SECONDS, getWidget()?.paceSeconds ?? 14),
        );
        const paceWaitMs = lastApiCallAt + paceSec * 1000 - now;
        if (paceWaitMs > 0) {
          pausedReason.value = `Throttled (${Math.ceil(paceWaitMs / 1000)}s)`;
          await sleep(Math.min(1000, paceWaitMs));
          continue;
        }

        if (
          !hasRateLimitHeadroom(RATE_LIMIT_RULES.SEARCH) ||
          !hasRateLimitHeadroom(RATE_LIMIT_RULES.FETCH)
        ) {
          pausedReason.value = "Waiting for rate-limit headroom";
          await sleep(1000);
          continue;
        }

        pausedReason.value = null;
        const entry = items.value[nextIdx];
        if (!entry.parsed || !entry.plan?.filters || !entry.plan.stats) {
          entry.status = "skipped";
          triggerRef(items);
          continue;
        }

        entry.status = "checking";
        triggerRef(items);
        lastApiCallAt = Date.now();

        try {
          const league = leagues.selectedId.value ?? "Standard";
          const req = createTradeRequest(
            entry.plan.filters,
            entry.plan.stats,
            entry.parsed,
          );
          const searchRes = await requestTradeResultList(req, league);
          if (runGen !== generation) break;

          if (searchRes.total === 0 || searchRes.result.length === 0) {
            entry.totalHits = 0;
            entry.status = entry.plan.kind === "base-trade-search" ? "base" : "no-match";
            triggerRef(items);
            continue;
          }

          const slice = searchRes.result.slice(0, 10);
          const fetched = await requestResults(searchRes.id, slice, {
            accountName: AppConfig().accountName,
          });
          if (runGen !== generation) break;

          entry.totalHits = searchRes.total;
          const estimated = estimatePriceInChaos(
            fetched,
            poeninja.allRates.value,
          );
          if (estimated != null) {
            entry.chaosPrice = estimated;
            entry.status =
              entry.plan.kind === "base-trade-search" ? "base" : "priced";
          } else {
            entry.status =
              entry.plan.kind === "base-trade-search" ? "base" : "no-match";
          }
          triggerRef(items);
        } catch (err) {
          if (runGen !== generation) break;
          const msg = err instanceof Error ? err.message : String(err);
          const retryMatch = msg.match(/Retry after (\d+) seconds/i);
          if (retryMatch) {
            const waitSec = Number(retryMatch[1]);
            retryAfterUntil = Date.now() + (waitSec + 2) * 1000;
            entry.status = "queued";
            triggerRef(items);
          } else if (/rate limit/i.test(msg)) {
            retryAfterUntil = Date.now() + 20_000;
            entry.status = "queued";
            triggerRef(items);
          } else {
            entry.status = "error";
            entry.error = msg;
            triggerRef(items);
          }
        }
      }
    } finally {
      loopRunning = false;
      isProcessing.value = false;
      pausedReason.value = null;
    }
  }

  function startSnapshot() {
    attachListeners();
    if (isSnapshotting.value) return;
    isSnapshotting.value = true;
    lastError.value = null;
    snapshotProgress.value = {
      phase: "detecting",
      scanned: 0,
      total: 0,
      found: 0,
    };
    Host.sendEvent({
      name: "CLIENT->MAIN::stash-snapshot",
      payload: { action: "snapshot" },
    });
  }

  function cancelSnapshot() {
    if (!isSnapshotting.value) return;
    Host.sendEvent({
      name: "CLIENT->MAIN::stash-snapshot",
      payload: { action: "cancel" },
    });
  }

  function toggleOverlay() {
    if (items.value.length === 0) return;
    overlayApplied.value = !overlayApplied.value;
  }

  function clearSnapshot() {
    generation++;
    items.value = [];
    overlayApplied.value = false;
    isProcessing.value = false;
    pausedReason.value = null;
    completionToast.value = null;
    lastError.value = null;
    hadQueuedInRun = false;
  }

  return {
    attachListeners,
    items,
    gridSize,
    region,
    overlayApplied,
    isSnapshotting,
    snapshotProgress,
    isProcessing,
    pausedReason,
    completionToast,
    lastError,
    totalCount,
    doneCount,
    queuedCount,
    hitCount,
    baseCount,
    checkingName,
    noMatchCount,
    trimmedCount,
    skippedCount,
    hasSnapshot,
    startSnapshot,
    cancelSnapshot,
    toggleOverlay,
    clearSnapshot,
  };
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
