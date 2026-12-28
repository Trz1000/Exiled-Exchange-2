import { computed, shallowRef, triggerRef } from "vue";
import { createGlobalState } from "@vueuse/core";
import type {
  IpcEvent,
  IpcEventPayload,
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
  relaxSmartStashPlan,
  type PriceLookupFn,
  type SmartStashPlan,
} from "./smart-filter";
import { getCurrencyDetailsId } from "@/web/price-check/trends/getDetailsId";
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
  relaxStep?: 0 | 1 | 2;
}

const DEFAULT_REGION: StashGridRegion = {
  x: 0.016,
  y: 0.132,
  width: 0.33,
  height: 0.585,
};

const MANUAL_PAUSE_MS = 12_000;
const TOAST_DURATION_MS = 8_000;
const REQUEST_TIMEOUT_MS = 30_000;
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
 * Falls back to poe.ninja currency lookup for non-core currencies (annul, regal,
 * perfect-exalted-orb, etc.) when `findPrice` is provided.
 */
export function listingToChaos(
  amount: number,
  currency: string,
  rates: ExchangeRates,
  findPrice?: PriceLookupFn,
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
  if (findPrice && chaosPerDiv && chaosPerDiv > 0) {
    const details = getCurrencyDetailsId(c);
    const entry = findPrice(details);
    if (entry && Number.isFinite(entry.primaryValue) && entry.primaryValue > 0) {
      return amount * entry.primaryValue * chaosPerDiv;
    }
  }
  return null;
}

function isFreshListing(relativeDate?: string): boolean {
  if (!relativeDate) return false;
  const s = relativeDate.toLowerCase();
  if (s.includes("second") || s.includes("just now") || s.includes("a minute")) {
    return true;
  }
  const m = s.match(/(\d+)\s*minute/);
  return Boolean(m && Number(m[1]) < 15);
}

function isStaleListing(relativeDate?: string): boolean {
  if (!relativeDate) return false;
  const s = relativeDate.toLowerCase();
  return (
    s.includes("hour") ||
    s.includes("day") ||
    s.includes("week") ||
    s.includes("month")
  );
}

/**
 * Estimates a realistic Chaos Orb market sell price from fetched trade results:
 * - Drops gone / unpriced listings
 * - Excludes own (`isMine`) listings whenever other sellers exist
 * - Collapses duplicate accounts (keeps cheapest per seller)
 * - Uses instant-buyout (`securable`) logic when listings are instant buyout:
 *   only discards a single extreme snipe/typo (`< 25%` of 2nd seller, or `< 55%`
 *   when listed `< 15 min` ago), respects a stale (`>= 1h`) buyout sitting below
 *   a >= 2x price cliff (e.g. 7c vs 1d), and never double-shifts past 2nd seller
 * - For whisper-trade listings, guards against up to 2 low price-fixers cleanly
 *   without double-shifting
 */
export function estimatePriceInChaos(
  results: readonly (Pick<
    PricingResult,
    "accountName" | "priceAmount" | "priceCurrency" | "gone"
  > &
    Partial<Pick<PricingResult, "isMine" | "isInstantBuyout" | "relativeDate">>)[],
  rates: ExchangeRates,
  findPrice?: PriceLookupFn,
): number | null {
  interface SellerQuote {
    chaos: number;
    isInstantBuyout: boolean;
    fresh: boolean;
    stale: boolean;
  }

  const collectQuotes = (excludeMine: boolean) => {
    const bestBySeller = new Map<string, SellerQuote>();
    for (const res of results) {
      if (res.gone) continue;
      if (excludeMine && res.isMine) continue;
      const chaos = listingToChaos(
        res.priceAmount,
        res.priceCurrency,
        rates,
        findPrice,
      );
      if (chaos == null || chaos <= 0) continue;
      const seller = res.accountName || `anon:${bestBySeller.size}`;
      const prev = bestBySeller.get(seller);
      if (prev == null || chaos < prev.chaos) {
        bestBySeller.set(seller, {
          chaos,
          isInstantBuyout: Boolean(res.isInstantBuyout),
          fresh: isFreshListing(res.relativeDate),
          stale: isStaleListing(res.relativeDate),
        });
      }
    }
    return Array.from(bestBySeller.values()).sort((a, b) => a.chaos - b.chaos);
  };

  let quotes = collectQuotes(true);
  if (quotes.length === 0) {
    quotes = collectQuotes(false);
  }
  if (quotes.length === 0) return null;
  if (quotes.length === 1) return quotes[0].chaos;

  const isBuyoutMarket = quotes[0].isInstantBuyout;

  if (isBuyoutMarket) {
    // Instant buyouts cannot be fake price-fixed; only drop a single extreme snipe/typo.
    if (
      quotes[0].chaos < quotes[1].chaos * 0.25 ||
      (quotes[0].chaos < quotes[1].chaos * 0.55 && quotes[0].fresh)
    ) {
      quotes = quotes.slice(1);
    }
    if (quotes.length === 1) return quotes[0].chaos;
    // If a stale (>= 1h) sub-divine instant buyout (>= 2c) sits below a >= 2x cliff
    // (e.g. a 7c coin unsold for hours in front of a 1 div dump-tab wall), that buyout
    // IS the competitive floor. In multi-divine markets, keep seller #2 to ignore lone low rolls.
    const subDivineCap =
      rates.chaos && rates.chaos > 0 ? rates.chaos * 0.85 : Infinity;
    if (
      quotes[0].stale &&
      quotes[0].chaos >= 2 &&
      quotes[0].chaos < subDivineCap &&
      quotes[1].chaos >= quotes[0].chaos * 2.0
    ) {
      return quotes[0].chaos;
    }
    if (quotes.length === 2) {
      return (quotes[0].chaos + quotes[1].chaos) / 2;
    }
    return quotes[1].chaos;
  }

  // Non-buyout (whisper-trade) market: drop up to 2 extreme low price-fixers without double-shifting
  if (quotes.length >= 4) {
    const anchor = quotes[2].chaos;
    const filtered = quotes.filter((q) => q.chaos >= anchor * 0.55);
    if (filtered.length >= 2) {
      quotes = filtered;
    }
    if (quotes.length === 2) {
      return (quotes[0].chaos + quotes[1].chaos) / 2;
    }
    return quotes[1].chaos;
  }

  return median(quotes.map((q) => q.chaos).slice(0, 5));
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

export type StashTabQueueState = "processing" | "queued" | "done";

export interface StashTabSnapshot {
  id: number;
  tabNumber: number;
  label: string;
  createdAt: number;
  gridSize: 12 | 24;
  region: StashGridRegion;
  items: StashEvaluatedItem[];
  hadQueuedInRun: boolean;
  completionNotified: boolean;
}

export interface StashTabSummary {
  id: number;
  tabNumber: number;
  label: string;
  gridSize: 12 | 24;
  totalCount: number;
  doneCount: number;
  queuedCount: number;
  hitCount: number;
  baseCount: number;
  noMatchCount: number;
  trimmedCount: number;
  skippedCount: number;
  queueState: StashTabQueueState;
  isActiveOverlay: boolean;
  checkingName: string | null;
}

export interface StashPriceCheckDeps {
  requestTradeResultList: typeof requestTradeResultList;
  requestResults: typeof requestResults;
  requestTimeoutMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  hasHeadroom: () => boolean;
  getWidget: () => StashPriceCheckWidget | undefined;
  getPriceCheckConfig: () => PriceCheckWidget | undefined;
  getAccountName: () => string;
  getLeague: () => string;
  getRates: () => ExchangeRates;
  findPrice: PriceLookupFn;
  queuePricesFetch: () => void;
  sendSnapshotAction: (action: "snapshot" | "cancel") => void;
  onHostEvent: <Name extends IpcEvent["name"]>(
    name: Name,
    cb: (payload: IpcEventPayload<Name>) => void,
  ) => void;
}

function isPendingStatus(status: StashItemStatus): boolean {
  return status === "queued" || status === "checking";
}

function hasPendingItems(tab: StashTabSnapshot): boolean {
  return tab.items.some((it) => isPendingStatus(it.status));
}

function countTabStats(tab: StashTabSnapshot, minChaos: number) {
  let doneCount = 0;
  let queuedCount = 0;
  let hitCount = 0;
  let baseCount = 0;
  let noMatchCount = 0;
  let trimmedCount = 0;
  let skippedCount = 0;
  let checkingName: string | null = null;

  for (const it of tab.items) {
    if (isPendingStatus(it.status)) {
      queuedCount++;
      if (it.status === "checking" && checkingName === null) {
        checkingName = it.name;
      }
    } else {
      doneCount++;
    }
    if (
      it.status === "priced" &&
      it.chaosPrice != null &&
      it.chaosPrice >= minChaos
    ) {
      hitCount++;
    }
    if (it.status === "base") baseCount++;
    if (it.status === "no-match") noMatchCount++;
    if (it.status === "trimmed") trimmedCount++;
    if (it.status === "skipped") skippedCount++;
  }

  return {
    totalCount: tab.items.length,
    doneCount,
    queuedCount,
    hitCount,
    baseCount,
    noMatchCount,
    trimmedCount,
    skippedCount,
    checkingName,
  };
}

export function createStashPriceCheckStore(
  overrides?: Partial<StashPriceCheckDeps>,
) {
  const defaultDeps: StashPriceCheckDeps = {
    requestTradeResultList,
    requestResults,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    sleep,
    now: () => Date.now(),
    hasHeadroom: () =>
      hasRateLimitHeadroom(RATE_LIMIT_RULES.SEARCH) &&
      hasRateLimitHeadroom(RATE_LIMIT_RULES.FETCH),
    getWidget: () => AppConfig<StashPriceCheckWidget>("stash-price-check"),
    getPriceCheckConfig: () => AppConfig<PriceCheckWidget>("price-check"),
    getAccountName: () => AppConfig().accountName,
    getLeague: () => useLeagues().selectedId.value ?? "Standard",
    getRates: () => usePoeninja().allRates.value,
    findPrice: (q) => usePoeninja().findPriceByQuery(q),
    queuePricesFetch: () => usePoeninja().queuePricesFetch(),
    sendSnapshotAction: (action) => {
      Host.sendEvent({
        name: "CLIENT->MAIN::stash-snapshot",
        payload: { action },
      });
    },
    onHostEvent: (name, cb) => {
      Host.onEvent(name, cb);
    },
  };
  const deps: StashPriceCheckDeps = { ...defaultDeps, ...overrides };

  const rawTabs = shallowRef<StashTabSnapshot[]>([]);
  const activeTabId = shallowRef<number | null>(null);
  const itemRevision = shallowRef(0);
  const isSnapshotting = shallowRef(false);
  const snapshotProgress = shallowRef<StashSnapshotProgress | null>(null);
  const isProcessing = shallowRef(false);
  const pausedReason = shallowRef<string | null>(null);
  const completionToast = shallowRef<string | null>(null);
  const lastError = shallowRef<string | null>(null);

  let lastOverlayTabId: number | null = null;
  let nextId = 1;
  let manualPauseUntil = 0;
  let lastApiCallAt = 0;
  let retryAfterUntil = 0;
  let loopRunning = false;
  let generation = 0;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let listenersAttached = false;

  function commitTabChanges() {
    itemRevision.value++;
    triggerRef(rawTabs);
  }

  function isTabAlive(tab: StashTabSnapshot): boolean {
    return rawTabs.value.some((t) => t.id === tab.id);
  }

  function findNextQueued(): { tab: StashTabSnapshot; itemIdx: number } | null {
    for (const tab of rawTabs.value) {
      const itemIdx = tab.items.findIndex((it) => it.status === "queued");
      if (itemIdx !== -1) return { tab, itemIdx };
    }
    return null;
  }

  function findNextQueuedTab(): StashTabSnapshot | null {
    return findNextQueued()?.tab ?? null;
  }

  const nextTabNumber = computed(() =>
    rawTabs.value.length === 0
      ? 1
      : Math.max(...rawTabs.value.map((t) => t.tabNumber)) + 1,
  );

  const processingTabId = computed<number | null>(() => {
    if (itemRevision.value < 0) return null;
    const checking = rawTabs.value.find((t) =>
      t.items.some((it) => it.status === "checking"),
    );
    if (checking) return checking.id;
    const queued = rawTabs.value.find((t) =>
      t.items.some((it) => it.status === "queued"),
    );
    return queued?.id ?? null;
  });

  const tabs = computed<StashTabSummary[]>(() => {
    if (itemRevision.value < 0) return [];
    const minChaos = deps.getWidget()?.minPriceThresholdChaos ?? 5;
    const activeId = activeTabId.value;
    const procId = processingTabId.value;
    return rawTabs.value.map((tab) => {
      const stats = countTabStats(tab, minChaos);
      let queueState: StashTabQueueState;
      if (stats.queuedCount === 0) {
        queueState = "done";
      } else if (tab.id === procId) {
        queueState = "processing";
      } else {
        queueState = "queued";
      }
      return {
        id: tab.id,
        tabNumber: tab.tabNumber,
        label: tab.label,
        gridSize: tab.gridSize,
        ...stats,
        queueState,
        isActiveOverlay: tab.id === activeId,
      };
    });
  });

  const activeTabRaw = computed<StashTabSnapshot | null>(() => {
    const id = activeTabId.value;
    if (id == null) return null;
    return rawTabs.value.find((t) => t.id === id) ?? null;
  });

  const activeTab = computed<StashTabSummary | null>(() => {
    const id = activeTabId.value;
    if (id == null) return null;
    return tabs.value.find((t) => t.id === id) ?? null;
  });

  const processingTab = computed<StashTabSummary | null>(
    () => tabs.value.find((t) => t.queueState === "processing") ?? null,
  );

  const queuedTabCount = computed(
    () => tabs.value.filter((t) => t.queueState === "queued").length,
  );

  const items = computed<StashEvaluatedItem[]>(() => {
    if (itemRevision.value < 0) return [];
    return activeTabRaw.value ? [...activeTabRaw.value.items] : [];
  });
  const gridSize = computed<12 | 24>(() => activeTabRaw.value?.gridSize ?? 12);
  const region = computed<StashGridRegion>(
    () => activeTabRaw.value?.region ?? DEFAULT_REGION,
  );
  const overlayApplied = computed(() => activeTabRaw.value != null);
  const hasSnapshot = computed(() => rawTabs.value.length > 0);

  const totalCount = computed(() => activeTab.value?.totalCount ?? 0);
  const doneCount = computed(() => activeTab.value?.doneCount ?? 0);
  const queuedCount = computed(() => activeTab.value?.queuedCount ?? 0);
  const hitCount = computed(() => activeTab.value?.hitCount ?? 0);
  const baseCount = computed(() => activeTab.value?.baseCount ?? 0);
  const noMatchCount = computed(() => activeTab.value?.noMatchCount ?? 0);
  const trimmedCount = computed(() => activeTab.value?.trimmedCount ?? 0);
  const skippedCount = computed(() => activeTab.value?.skippedCount ?? 0);
  const checkingName = computed(
    () => processingTab.value?.checkingName ?? null,
  );

  function showToast(msg: string, ms = TOAST_DURATION_MS) {
    completionToast.value = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      completionToast.value = null;
      toastTimer = null;
    }, ms);
  }

  function maybeNotifyTabComplete(tab: StashTabSnapshot) {
    if (!isTabAlive(tab)) return;
    if (hasPendingItems(tab)) return;
    if (!tab.hadQueuedInRun || tab.completionNotified) return;
    tab.completionNotified = true;
    if (deps.getWidget()?.showCompletionToast === false) return;

    const minChaos = deps.getWidget()?.minPriceThresholdChaos ?? 5;
    const stats = countTabStats(tab, minChaos);
    const parts = [`${stats.hitCount} hits`, `${stats.baseCount} bases`];
    if (stats.noMatchCount > 0) {
      parts.push(`${stats.noMatchCount} no-match`);
    }
    const nextTab = findNextQueuedTab();
    const suffix = nextTab ? ` — starting ${nextTab.label}` : "";
    showToast(
      `${tab.label} done (${tab.items.length} items): ${parts.join(" · ")}${suffix}`,
    );
  }

  function attachListeners() {
    if (listenersAttached) return;
    listenersAttached = true;

    deps.onHostEvent("MAIN->OVERLAY::stash-snapshot-progress", (p) => {
      snapshotProgress.value = p;
    });

    deps.onHostEvent("MAIN->OVERLAY::stash-snapshot-result", (res) => {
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
        showToast("No items found in stash tab", 4000);
      }
    });

    deps.onHostEvent("MAIN->CLIENT::item-text", (e) => {
      if (e.target === "price-check") {
        manualPauseUntil = deps.now() + MANUAL_PAUSE_MS;
      }
    });
  }

  function ingestSnapshot(res: StashSnapshotResult): StashTabSnapshot {
    deps.queuePricesFetch();

    const cfg = deps.getWidget();
    const pcCfg = deps.getPriceCheckConfig();
    const league = deps.getLeague();
    const listingType = pcCfg?.listingType ?? "securable";
    const minThreshold = cfg?.minPriceThresholdChaos ?? 5;
    const rates = deps.getRates();

    const tabId = nextId++;
    const tabNumber = nextTabNumber.value;
    const label = `Tab ${tabNumber}`;

    const evaluated: StashEvaluatedItem[] = [];
    for (let i = 0; i < res.items.length; i++) {
      const raw = res.items[i];
      const itemId = `${tabId}:${raw.col},${raw.row}-${i}`;
      const parsedRes = parseClipboard(raw.clipboard);
      if (parsedRes.isErr()) {
        evaluated.push({
          id: itemId,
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
      const w = parsed.info.w ?? 1;
      const h = parsed.info.h ?? 1;
      // Defense-in-depth: collapse overlapping sub-cell duplicates of the same multi-cell item.
      if (
        (w > 1 || h > 1) &&
        evaluated.some(
          (prev) =>
            (prev.w > 1 || prev.h > 1) &&
            prev.clipboard === raw.clipboard &&
            raw.col >= prev.col &&
            raw.col < prev.col + prev.w &&
            raw.row >= prev.row &&
            raw.row < prev.row + prev.h,
        )
      ) {
        continue;
      }

      const plan = buildSmartStashPlan(parsed, {
        league,
        listingType,
        minPriceThresholdChaos: minThreshold,
        findPrice: deps.findPrice,
        rates,
      });

      const entry: StashEvaluatedItem = {
        id: itemId,
        col: raw.col,
        row: raw.row,
        w,
        h,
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

    const queued = evaluated.filter((e) => e.status === "queued").length;
    const instant = evaluated.filter(
      (e) => e.status === "priced" || e.status === "base",
    ).length;

    const tab: StashTabSnapshot = {
      id: tabId,
      tabNumber,
      label,
      createdAt: deps.now(),
      gridSize: res.gridSize,
      region: { ...res.region },
      items: evaluated,
      hadQueuedInRun: queued > 0,
      completionNotified: queued === 0,
    };

    const ahead = rawTabs.value.find((t) => hasPendingItems(t));
    rawTabs.value = [...rawTabs.value, tab];

    const stats = countTabStats(tab, minThreshold);
    if (queued === 0) {
      if (cfg?.showCompletionToast !== false) {
        const parts = [`${stats.hitCount} hits`, `${stats.baseCount} bases`];
        if (stats.trimmedCount > 0) parts.push(`${stats.trimmedCount} low-roll`);
        if (stats.skippedCount > 0) parts.push(`${stats.skippedCount} skipped`);
        showToast(
          `${tab.label} complete (${evaluated.length} items): ${parts.join(" · ")}`,
        );
      }
    } else {
      const parts = [`${queued} queued`];
      if (instant > 0) parts.push(`${instant} instant`);
      if (stats.trimmedCount > 0) parts.push(`${stats.trimmedCount} low-roll`);
      if (stats.skippedCount > 0) parts.push(`${stats.skippedCount} skipped`);
      if (ahead) {
        showToast(
          `${tab.label} queued behind ${ahead.label} (${evaluated.length} items): ${parts.join(" · ")}`,
          5000,
        );
      } else {
        showToast(
          `${tab.label} snapshotted (${evaluated.length} items): ${parts.join(" · ")}`,
          5000,
        );
      }
      ensureLoopRunning();
    }

    return tab;
  }

  function ensureLoopRunning() {
    if (!findNextQueuedTab()) return;
    isProcessing.value = true;
    if (loopRunning) return;
    runLoop(generation).catch(() => {});
  }

  async function runLoop(runGen: number) {
    if (loopRunning) return;
    loopRunning = true;
    isProcessing.value = true;

    try {
      while (true) {
        if (runGen !== generation) break;
        const next = findNextQueued();
        if (!next) {
          pausedReason.value = null;
          break;
        }

        // Wait for manual price-check pause, retry backoff, pace delay, and rate-limit headroom
        const now = deps.now();
        if (now < manualPauseUntil) {
          pausedReason.value = "Paused for manual check";
          await deps.sleep(Math.min(1000, manualPauseUntil - now));
          continue;
        }
        if (now < retryAfterUntil) {
          const secs = Math.ceil((retryAfterUntil - now) / 1000);
          pausedReason.value = `Cooling down (${secs}s)`;
          await deps.sleep(Math.min(1000, retryAfterUntil - now));
          continue;
        }

        const paceSec = Math.min(
          MAX_PACE_SECONDS,
          Math.max(MIN_PACE_SECONDS, deps.getWidget()?.paceSeconds ?? 14),
        );
        const paceWaitMs = lastApiCallAt + paceSec * 1000 - now;
        if (paceWaitMs > 0) {
          pausedReason.value = `Throttled (${Math.ceil(paceWaitMs / 1000)}s)`;
          await deps.sleep(Math.min(1000, paceWaitMs));
          continue;
        }

        if (!deps.hasHeadroom()) {
          pausedReason.value = "Waiting for rate-limit headroom";
          await deps.sleep(1000);
          continue;
        }

        pausedReason.value = null;
        const currentTab = next.tab;
        const entry = currentTab.items[next.itemIdx];
        if (!entry.parsed || !entry.plan?.filters || !entry.plan.stats) {
          entry.status = "skipped";
          commitTabChanges();
          maybeNotifyTabComplete(currentTab);
          continue;
        }

        entry.status = "checking";
        commitTabChanges();
        lastApiCallAt = deps.now();

        try {
          const league = deps.getLeague();
          const step = entry.relaxStep ?? 0;
          const activeQuery =
            step === 0
              ? {
                  filters: entry.plan.filters,
                  stats: entry.plan.stats,
                  keptStatLabels: entry.plan.keptStatLabels,
                  label: null as string | null,
                }
              : relaxSmartStashPlan(entry.parsed, entry.plan, step);

          if (!activeQuery) {
            entry.status =
              entry.plan.kind === "base-trade-search" ? "base" : "no-match";
            commitTabChanges();
            maybeNotifyTabComplete(currentTab);
            continue;
          }

          const tryQueueRelaxed = (): boolean => {
            if (step >= 2 || !entry.parsed || !entry.plan) return false;
            const nextStep = (step + 1) as 1 | 2;
            const nextPlan = relaxSmartStashPlan(
              entry.parsed,
              entry.plan,
              nextStep,
            );
            if (!nextPlan) return false;
            entry.relaxStep = nextStep;
            entry.status = "queued";
            commitTabChanges();
            return true;
          };

          const req = createTradeRequest(
            activeQuery.filters,
            activeQuery.stats,
            entry.parsed,
          );
          const searchRes = await withTimeout(
            deps.requestTradeResultList(req, league),
            deps.requestTimeoutMs,
            "Trade search timed out",
          );
          if (runGen !== generation) break;
          if (!isTabAlive(currentTab)) continue;

          if (searchRes.total === 0 || searchRes.result.length === 0) {
            if (tryQueueRelaxed()) continue;
            entry.totalHits = 0;
            entry.status =
              entry.plan.kind === "base-trade-search" ? "base" : "no-match";
            commitTabChanges();
            maybeNotifyTabComplete(currentTab);
            continue;
          }

          const slice = searchRes.result.slice(0, 10);
          const fetched = await withTimeout(
            deps.requestResults(searchRes.id, slice, {
              accountName: deps.getAccountName(),
            }),
            deps.requestTimeoutMs,
            "Trade fetch timed out",
          );
          if (runGen !== generation) break;
          if (!isTabAlive(currentTab)) continue;

          // If all returned non-gone results belong to the user's own account,
          // relax once to find real external market comparables before settling.
          const externalPriced = fetched.filter(
            (r) => !r.gone && !r.isMine && r.priceAmount > 0,
          );
          if (externalPriced.length === 0 && tryQueueRelaxed()) {
            continue;
          }

          const rates = deps.getRates();
          entry.totalHits = searchRes.total;
          const estimated = estimatePriceInChaos(
            fetched,
            rates,
            deps.findPrice,
          );
          const chaosPerDiv = rates.chaos ?? 0;
          // Guard against a lone mirror/meme listing (>= 100 div from a single seller)
          // on strict primary searches by relaxing once for realistic comparables.
          if (
            step === 0 &&
            externalPriced.length === 1 &&
            estimated != null &&
            chaosPerDiv > 0 &&
            estimated >= chaosPerDiv * 100 &&
            tryQueueRelaxed()
          ) {
            continue;
          }
          if (estimated != null) {
            entry.chaosPrice = estimated;
            if (activeQuery.label) {
              entry.reason = activeQuery.label;
              entry.keptStatLabels = activeQuery.keptStatLabels;
            }
            entry.status =
              entry.plan.kind === "base-trade-search" ? "base" : "priced";
          } else {
            if (tryQueueRelaxed()) continue;
            entry.status =
              entry.plan.kind === "base-trade-search" ? "base" : "no-match";
          }
          commitTabChanges();
          maybeNotifyTabComplete(currentTab);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const retryMatch = msg.match(/Retry after (\d+) seconds/i);
          if (retryMatch) {
            const waitSec = Number(retryMatch[1]);
            retryAfterUntil = deps.now() + (waitSec + 2) * 1000;
            if (runGen !== generation) break;
            if (!isTabAlive(currentTab)) continue;
            entry.status = "queued";
            commitTabChanges();
          } else if (/rate limit/i.test(msg)) {
            retryAfterUntil = deps.now() + 20_000;
            if (runGen !== generation) break;
            if (!isTabAlive(currentTab)) continue;
            entry.status = "queued";
            commitTabChanges();
          } else {
            if (runGen !== generation) break;
            if (!isTabAlive(currentTab)) continue;
            entry.status = "error";
            entry.error = msg;
            commitTabChanges();
            maybeNotifyTabComplete(currentTab);
          }
        }
      }
    } finally {
      loopRunning = false;
      if (findNextQueuedTab()) {
        ensureLoopRunning();
      } else {
        isProcessing.value = false;
        pausedReason.value = null;
      }
    }
  }

  function startSnapshot() {
    attachListeners();
    if (isSnapshotting.value) return;
    if (activeTabId.value != null) {
      lastOverlayTabId = activeTabId.value;
      activeTabId.value = null;
    }
    isSnapshotting.value = true;
    lastError.value = null;
    snapshotProgress.value = {
      phase: "detecting",
      scanned: 0,
      total: 0,
      found: 0,
    };
    deps.sendSnapshotAction("snapshot");
  }

  function cancelSnapshot() {
    if (!isSnapshotting.value) return;
    deps.sendSnapshotAction("cancel");
  }

  function toggleTabOverlay(tabId: number) {
    if (activeTabId.value === tabId) {
      lastOverlayTabId = tabId;
      activeTabId.value = null;
      return;
    }
    if (rawTabs.value.some((t) => t.id === tabId)) {
      activeTabId.value = tabId;
      lastOverlayTabId = tabId;
      ensureLoopRunning();
    }
  }

  function selectTabOverlay(tabId: number) {
    if (rawTabs.value.some((t) => t.id === tabId)) {
      activeTabId.value = tabId;
      lastOverlayTabId = tabId;
      ensureLoopRunning();
    }
  }

  function hideOverlay() {
    if (activeTabId.value != null) {
      lastOverlayTabId = activeTabId.value;
      activeTabId.value = null;
    }
  }

  function toggleOverlay() {
    if (activeTabId.value != null) {
      hideOverlay();
      return;
    }
    if (rawTabs.value.length === 0) return;
    const preferred =
      lastOverlayTabId != null &&
      rawTabs.value.some((t) => t.id === lastOverlayTabId)
        ? lastOverlayTabId
        : rawTabs.value[0].id;
    activeTabId.value = preferred;
    lastOverlayTabId = preferred;
    ensureLoopRunning();
  }

  function removeTab(tabId: number) {
    if (!rawTabs.value.some((t) => t.id === tabId)) return;
    const nextTabs = rawTabs.value.filter((t) => t.id !== tabId);
    rawTabs.value = nextTabs;
    if (activeTabId.value === tabId) activeTabId.value = null;
    if (lastOverlayTabId === tabId) lastOverlayTabId = null;
    if (nextTabs.length === 0) {
      generation++;
      isProcessing.value = false;
      pausedReason.value = null;
    } else if (!nextTabs.some((t) => hasPendingItems(t))) {
      isProcessing.value = false;
      pausedReason.value = null;
    }
  }

  function clearAllTabs() {
    generation++;
    rawTabs.value = [];
    activeTabId.value = null;
    lastOverlayTabId = null;
    isProcessing.value = false;
    pausedReason.value = null;
    completionToast.value = null;
    lastError.value = null;
  }

  return {
    attachListeners,
    ingestSnapshot,
    tabs,
    activeTabId,
    activeTab,
    processingTab,
    queuedTabCount,
    nextTabNumber,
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
    toggleTabOverlay,
    selectTabOverlay,
    hideOverlay,
    toggleOverlay,
    removeTab,
    clearAllTabs,
    clearSnapshot: clearAllTabs,
  };
}

export const useStashPriceCheck = createGlobalState(() =>
  createStashPriceCheckStore(),
);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
