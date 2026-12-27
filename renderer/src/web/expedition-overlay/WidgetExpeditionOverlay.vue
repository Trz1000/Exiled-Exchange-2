<template>
  <div class="pointer-events-none fixed inset-0 overflow-hidden" style="z-index: 40">
    <!-- Subtle status pill when Expedition Overlay is enabled -->
    <div
      v-if="config.enabled && config.showStatusPill && !isCalibrating"
      :class="wm.active.value ? 'pointer-events-auto' : 'pointer-events-none'"
      class="widget-default-style fixed right-3 top-3 flex items-center gap-2 border border-gray-700 px-2.5 py-1 text-xs text-gray-200"
      style="background: rgba(26, 32, 44, 0.9)"
    >
      <span
        class="inline-block h-2 w-2 rounded-full"
        :class="config.mode === 'auto' ? 'bg-green-400' : 'bg-blue-400'"
      />
      <span class="font-medium">{{ t("expedition_overlay.status_label") }}</span>
      <span class="text-gray-400">
        {{
          config.mode === "auto"
            ? t("expedition_overlay.mode_auto_short")
            : t("expedition_overlay.mode_hotkey_short")
        }}
      </span>
      <span
        v-if="activeHotkeyHint"
        class="rounded bg-gray-800 px-1 font-mono text-gray-400"
        >{{ activeHotkeyHint }}</span
      >
      <template v-if="wm.active.value">
        <button
          type="button"
          class="ml-1 rounded bg-gray-800 px-1.5 py-0.5 text-gray-200 hover:bg-gray-700"
          @click="triggerManualScan"
        >
          {{ t("expedition_overlay.scan_now") }}
        </button>
        <button
          type="button"
          class="rounded bg-gray-800 px-1.5 py-0.5 text-gray-300 hover:bg-gray-700"
          @click="openSettings"
        >
          <i class="fas fa-cog" />
        </button>
        <button
          type="button"
          class="rounded bg-gray-800 px-1.5 py-0.5 text-red-400 hover:bg-gray-700"
          @click="turnOff"
        >
          {{ t("expedition_overlay.turn_off") }}
        </button>
      </template>
    </div>

    <!-- Brief toast for manual scan errors / empty panel -->
    <div
      v-if="statusNotice && config.enabled && !isCalibrating"
      class="widget-default-style fixed right-3 top-11 border border-gray-700 px-2.5 py-1 text-xs text-gray-300"
      style="background: rgba(26, 32, 44, 0.94)"
    >
      {{ statusNotice }}
    </div>

    <!-- Compact loading spinner while OCR is actively scanning (stale cards hidden) -->
    <div
      v-if="config.enabled && !isCalibrating && isScanning"
      class="fixed flex items-center"
      :style="{
        left: `calc(${(panelRightX * 100).toFixed(3)}% + 8px)`,
        top: `${(spinnerCenterY * 100).toFixed(3)}%`,
        transform: 'translateY(-50%)',
      }"
    >
      <div
        class="widget-default-style flex items-center gap-2 border border-gray-600 px-2.5 py-1 text-xs text-gray-200"
        style="background: rgba(26, 32, 44, 0.96)"
      >
        <i class="fas fa-circle-notch fa-spin text-blue-400" />
        <span class="whitespace-nowrap">{{ t("expedition_overlay.scanning") }}</span>
      </div>
    </div>

    <!-- Smart Remnant Reroll / Keep Advisor banner aligned beside the panel header -->
    <div
      v-if="
        config.enabled &&
        !isCalibrating &&
        !isScanning &&
        showAdvisor &&
        advice &&
        matchedRows.length > 0
      "
      class="fixed flex items-center"
      :style="{
        left: `calc(${(panelRightX * 100).toFixed(3)}% + 8px)`,
        top: `${(bannerCenterY * 100).toFixed(3)}%`,
        transform: 'translateY(-50%)',
      }"
    >
      <div
        class="widget-default-style flex items-center gap-2 border px-2.5 py-1 text-xs"
        :class="advisorBorderClass(advice)"
        style="background: rgba(26, 32, 44, 0.96)"
      >
        <span
          class="whitespace-nowrap font-semibold"
          :class="advisorHeadlineClass(advice)"
        >
          <span v-if="advice.verdict === 'reroll'" class="mr-0.5">↻</span>
          <span v-else-if="advice.verdict === 'keep-reward'" class="mr-0.5"
            >✓</span
          >
          {{ advice.headline }}
        </span>
        <span
          v-if="
            (advice.verdict === 'keep-reward' ||
              advice.verdict === 'take-reward-or-rune') &&
            advice.bestPrice &&
            advice.bestFormatted
          "
          class="inline-flex items-center gap-1 font-semibold tabular-nums"
          :style="
            advice.bestPrice.currency === 'div'
              ? { color: '#e4c29a' }
              : undefined
          "
          :class="
            advice.bestPrice.currency === 'div'
              ? ''
              : 'text-gray-100'
          "
        >
          <span class="flex h-4 w-4 shrink-0 items-center justify-center">
            <core-currency-img :currency="advice.bestPrice.currency" />
          </span>
          <span>{{ advice.bestFormatted }}</span>
        </span>
        <span class="whitespace-nowrap text-gray-400">· {{ advice.reason }}</span>
        <span
          v-if="
            advice.verdict === 'reroll' &&
            advice.rerollCost &&
            advice.rerollCostFormatted
          "
          class="inline-flex items-center gap-1 whitespace-nowrap border-l border-gray-700 pl-2 text-gray-400"
        >
          <span>{{ t("expedition_overlay.liquid_cost") }}</span>
          <span class="flex h-4 w-4 shrink-0 items-center justify-center">
            <core-currency-img :currency="advice.rerollCost.currency" />
          </span>
          <span class="tabular-nums text-gray-200">{{
            advice.rerollCostFormatted
          }}</span>
        </span>
      </div>
    </div>

    <!-- Aligned per-row price & gilded rune cards -->
    <template
      v-if="config.enabled && !isCalibrating && !isScanning && matchedRows.length > 0"
    >
      <div
        v-for="row in matchedRows"
        :key="row.id"
        class="fixed flex items-center"
        :style="{
          left: `calc(${(panelRightX * 100).toFixed(3)}% + 8px)`,
          top: `${(row.centerY * 100).toFixed(3)}%`,
          transform: 'translateY(-50%)',
        }"
      >
        <div
          class="widget-default-style flex items-center gap-2 border px-2.5 py-1"
          :class="rowCardBorderClass(row)"
          :style="rowCardStyle(row)"
        >
          <!-- Price: orb icon + smart amount (no redundant currency word) -->
          <template v-if="row.price">
            <div class="flex h-5 w-5 shrink-0 items-center justify-center">
              <core-currency-img :currency="row.price.currency" />
            </div>
            <span
              class="whitespace-nowrap text-sm tabular-nums leading-none"
              :class="priceTextClass(row)"
              :style="row.priceTier === 'div' ? { color: '#e4c29a' } : undefined"
              >{{ row.formattedAmount }}</span
            >
          </template>
          <span
            v-else
            class="px-1 font-mono text-sm leading-none text-gray-500"
            >—</span
          >

          <!-- Top pick accent -->
          <span
            v-if="row.isBest"
            class="rounded bg-green-900 px-1 py-0.5 text-xs font-semibold uppercase leading-none tracking-wide text-green-300"
            style="font-size: 0.65rem"
            >{{ t("expedition_overlay.best") }}</span
          >

          <!-- Gilded rune carry-over indicator(s) -->
          <template v-if="config.showRuneIndicators">
            <span
              v-for="rune in visibleRunes(row)"
              :key="rune.name"
              class="inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-xs leading-none"
              :class="runePillClass(rune)"
              :title="rune.effect ? `${rune.name}: ${rune.effect}` : rune.name"
            >
              <span v-if="runeSymbol(rune)">{{ runeSymbol(rune) }}</span>
              <span>{{ rune.name }}</span>
            </span>
          </template>

          <!-- Optional matched item name for OCR verification -->
          <span
            v-if="config.showItemNames"
            class="max-w-[16rem] truncate border-l border-gray-700 pl-2 text-xs text-gray-400"
          >
            {{ row.qty > 1 ? `${row.qty}× ` : "" }}{{ row.displayName }}
          </span>
        </div>
      </div>
    </template>

    <!-- Interactive custom capture region calibrator (shown only while overlay is active) -->
    <div
      v-if="isCalibrating && wm.active.value"
      class="pointer-events-auto fixed inset-0"
      style="background: rgba(0, 0, 0, 0.35); z-index: 60"
    >
      <div
        class="fixed border-2 border-green-400"
        :style="{
          left: `${(draftRegion.x * 100).toFixed(2)}%`,
          top: `${(draftRegion.y * 100).toFixed(2)}%`,
          width: `${(draftRegion.width * 100).toFixed(2)}%`,
          height: `${(draftRegion.height * 100).toFixed(2)}%`,
          background: 'rgba(72, 187, 120, 0.12)',
          cursor: 'move',
        }"
        @mousedown.self="startDrag('move', $event)"
      >
        <!-- Calibrator toolbar -->
        <div
          class="widget-default-style absolute -top-10 left-0 flex items-center gap-2 whitespace-nowrap border border-gray-600 px-2.5 py-1 text-xs text-gray-100"
        >
          <span>{{ t("expedition_overlay.calibrator_hint") }}</span>
          <button
            type="button"
            class="rounded bg-green-700 px-2 py-0.5 font-medium text-white hover:bg-green-600"
            @click="saveCalibration"
          >
            {{ t("Save") }}
          </button>
          <button
            type="button"
            class="rounded bg-gray-700 px-2 py-0.5 text-gray-200 hover:bg-gray-600"
            @click="resetCalibrationToAuto"
          >
            {{ t("expedition_overlay.reset_auto") }}
          </button>
          <button
            type="button"
            class="rounded bg-gray-800 px-2 py-0.5 text-gray-400 hover:bg-gray-700"
            @click="cancelCalibration"
          >
            {{ t("Cancel") }}
          </button>
        </div>

        <!-- 4 corner resize handles -->
        <div
          class="absolute -left-1.5 -top-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-gray-900 bg-green-400"
          @mousedown.stop="startDrag('tl', $event)"
        />
        <div
          class="absolute -right-1.5 -top-1.5 h-3.5 w-3.5 cursor-nesw-resize rounded-sm border border-gray-900 bg-green-400"
          @mousedown.stop="startDrag('tr', $event)"
        />
        <div
          class="absolute -bottom-1.5 -left-1.5 h-3.5 w-3.5 cursor-nesw-resize rounded-sm border border-gray-900 bg-green-400"
          @mousedown.stop="startDrag('bl', $event)"
        />
        <div
          class="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-gray-900 bg-green-400"
          @mousedown.stop="startDrag('br', $event)"
        />
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import type { WidgetSpec } from "../overlay/interfaces";
import { createDefaultExpeditionWidget } from "./widget";

export default {
  widget: {
    type: "expedition-overlay",
    instances: "single",
    initInstance: createDefaultExpeditionWidget,
  } satisfies WidgetSpec,
};
</script>

<script setup lang="ts">
import { computed, inject, onMounted, reactive, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import type {
  ExpeditionCaptureRegion,
  ExpeditionScanResult,
} from "@ipc/types";
import { Host } from "@/web/background/IPC";
import { usePoeninja } from "@/web/background/Prices";
import { pushHostConfig, saveConfig } from "@/web/Config";
import CoreCurrencyImg from "@/web/ui/CoreCurrencyImg.vue";
import type { WidgetManager } from "../overlay/interfaces";
import type { ExpeditionOverlayWidget } from "./widget";
import {
  loadExpeditionDataset,
  type ExpeditionDatasetIndex,
  type RuneshapeMeta,
} from "./expedition-data";
import {
  computeRemnantAdvice,
  matchExpeditionRows,
  type MatchedExpeditionRow,
  type RemnantAdvice,
} from "./expedition-matcher";

const CALIBRATE_FLAG = "expedition::calibrating";

const props = defineProps<{
  config: ExpeditionOverlayWidget;
}>();

const wm = inject<WidgetManager>("wm")!;
const { t } = useI18n();
const poeninja = usePoeninja();

const dataset = shallowRef<ExpeditionDatasetIndex | null>(null);
const lastScan = shallowRef<ExpeditionScanResult | null>(null);
const statusNotice = shallowRef<string | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

// Declared before immediate watchers so setup() never hits TDZ
const isCalibrating = computed(() =>
  props.config.wmFlags.includes(CALIBRATE_FLAG),
);

const draftRegion = reactive<ExpeditionCaptureRegion>({
  x: 0.0,
  y: 0.03,
  width: 0.34,
  height: 0.88,
});

watch(
  () => wm.active.value,
  (active) => {
    // Auto-cancel calibration if the user returns focus to the game (Esc / Shift+Space)
    if (!active && isCalibrating.value) {
      cancelCalibration();
    }
  },
);

function showNotice(msg: string, durationMs = 2600) {
  statusNotice.value = msg;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    statusNotice.value = null;
    noticeTimer = null;
  }, durationMs);
}

async function ensureReady() {
  poeninja.queuePricesFetch();
  if (!dataset.value) {
    dataset.value = await loadExpeditionDataset();
  }
}

// Keep `wmWants` (WidgetMenu toggle) and `config.enabled` (Settings / Hotkey toggle) in sync.
watch(
  () => props.config.wmWants,
  (wants) => {
    if (isCalibrating.value) return;
    const isShown = wants === "show";
    if (props.config.enabled !== isShown) {
      props.config.enabled = isShown;
      if (!isShown) {
        lastScan.value = null;
      } else {
        ensureReady();
      }
      saveConfig();
      pushHostConfig();
    } else if (isShown) {
      ensureReady();
    }
  },
  { immediate: true },
);

watch(
  () => props.config.enabled,
  (enabled) => {
    if (!isCalibrating.value) {
      const desired = enabled ? "show" : "hide";
      if (props.config.wmWants !== desired) {
        if (enabled) wm.show(props.config.wmId);
        else wm.hide(props.config.wmId);
      }
    }
    if (!enabled) {
      lastScan.value = null;
    } else {
      ensureReady();
    }
  },
);

onMounted(() => {
  if (props.config.enabled) {
    ensureReady();
  }
});

Host.onEvent("MAIN->OVERLAY::expedition-result", (result) => {
  if (!props.config.enabled) {
    lastScan.value = null;
    return;
  }
  if (result.error) {
    if (result.manual) {
      showNotice(result.error, 3500);
    }
    lastScan.value = null;
    return;
  }
  if (result.scanning) {
    lastScan.value = result;
    ensureReady();
    return;
  }
  if (!result.panelOpen || result.rows.length === 0) {
    lastScan.value = null;
    if (result.manual) {
      showNotice(t("expedition_overlay.no_panel_found"));
    }
    return;
  }
  lastScan.value = result;
  ensureReady();
});

Host.onEvent("MAIN->CLIENT::widget-action", (e) => {
  if (!Host.isElectron) return;
  if (e.target === "expedition-toggle") {
    const next = !props.config.enabled;
    props.config.enabled = next;
    if (next) {
      wm.show(props.config.wmId);
      ensureReady();
    } else {
      lastScan.value = null;
      wm.hide(props.config.wmId);
    }
    saveConfig();
    pushHostConfig();
  } else if (e.target === "expedition-scan") {
    if (!props.config.enabled) {
      props.config.enabled = true;
      wm.show(props.config.wmId);
      saveConfig();
      pushHostConfig();
    }
    ensureReady();
    Host.sendEvent({
      name: "CLIENT->MAIN::expedition-scan",
      payload: { action: "scan" },
    });
  }
});

const isScanning = computed(() => Boolean(lastScan.value?.scanning));

const matchedRows = computed<MatchedExpeditionRow[]>(() => {
  // Re-evaluate automatically whenever poe.ninja refreshes prices
  const _version = poeninja.dbVersion.value;
  if (_version < 0) return [];
  const scan = lastScan.value;
  if (!scan || scan.scanning || !scan.panelOpen || scan.rows.length === 0) {
    return [];
  }
  return matchExpeditionRows(
    scan.rows,
    poeninja.getPriceIndex(),
    dataset.value,
    poeninja.allRates.value,
  );
});

const showAdvisor = computed(() => props.config.showRerollAdvisor ?? true);

const advice = computed<RemnantAdvice | null>(() => {
  const _version = poeninja.dbVersion.value;
  if (_version < 0 || matchedRows.value.length === 0) return null;
  return computeRemnantAdvice(
    matchedRows.value,
    poeninja.getPriceIndex(),
    poeninja.allRates.value,
    props.config.rerollThresholdChaos ?? null,
  );
});

const bannerCenterY = computed(() => {
  const first = matchedRows.value[0];
  const pitch = lastScan.value?.rowPitch ?? 0.044;
  if (!first) return 0.08;
  const scannedHeaderY = lastScan.value?.headerCenterY;
  const maxBannerY = first.centerY - Math.max(0.025, pitch * 0.65);
  if (
    typeof scannedHeaderY === "number" &&
    Number.isFinite(scannedHeaderY) &&
    scannedHeaderY > 0.01 &&
    scannedHeaderY <= maxBannerY
  ) {
    return Math.max(0.025, scannedHeaderY);
  }
  return Math.max(0.025, first.centerY - Math.max(0.032, pitch));
});

const spinnerCenterY = computed(() => {
  return Math.max(0.06, Math.min(0.85, lastScan.value?.headerCenterY ?? 0.14));
});

const panelRightX = computed(() => {
  const x = lastScan.value?.panelRightX ?? 0.34;
  return Math.min(0.85, Math.max(0.04, x));
});

const activeHotkeyHint = computed(() => {
  if (props.config.mode === "hotkey") {
    return props.config.scanKey || props.config.toggleKey || null;
  }
  return props.config.toggleKey || null;
});

function visibleRunes(row: MatchedExpeditionRow): RuneshapeMeta[] {
  if (props.config.runeFilter === "notable") {
    return row.gildedRunes.filter((r) => r.rating !== "neutral");
  }
  return row.gildedRunes;
}

function priceTextClass(row: MatchedExpeditionRow): string {
  switch (row.priceTier) {
    case "div":
      return "font-semibold";
    case "high-chaos":
      return "font-semibold text-yellow-300";
    case "chaos":
      return "font-medium text-gray-100";
    case "exalted":
      return "text-gray-500";
    default:
      return "text-gray-500";
  }
}

function rowCardBorderClass(row: MatchedExpeditionRow): string {
  if (row.isRecommendedRune && props.config.showRuneIndicators) {
    return "border-yellow-500";
  }
  if (row.isBest) {
    return "border-green-500";
  }
  return "border-gray-700";
}

function rowCardStyle(row: MatchedExpeditionRow): Record<string, string | undefined> {
  const highlightRune = row.isRecommendedRune && props.config.showRuneIndicators;
  return {
    background:
      highlightRune || row.isBest
        ? "rgba(26, 32, 44, 0.97)"
        : "rgba(26, 32, 44, 0.93)",
    boxShadow: highlightRune
      ? "0 0 0 1px rgba(236, 201, 75, 0.3), 0 2px 8px rgba(0, 0, 0, 0.85)"
      : row.isBest
        ? "0 0 0 1px rgba(72, 187, 120, 0.25), 0 2px 8px rgba(0, 0, 0, 0.85)"
        : undefined,
    minHeight: "1.8rem",
  };
}

function advisorBorderClass(adv: RemnantAdvice): string {
  switch (adv.verdict) {
    case "reroll":
      return "border-orange-500";
    case "take-rune":
      return "border-yellow-500";
    case "keep-reward":
    case "take-reward-or-rune":
      return "border-green-500";
    case "caution-high-slot":
      return "border-blue-500";
  }
}

function advisorHeadlineClass(adv: RemnantAdvice): string {
  switch (adv.verdict) {
    case "reroll":
      return "text-orange-300";
    case "take-rune":
      return "text-yellow-200";
    case "keep-reward":
    case "take-reward-or-rune":
      return "text-green-300";
    case "caution-high-slot":
      return "text-blue-300";
  }
}

function runePillClass(rune: RuneshapeMeta): string {
  if (rune.rating === "great") {
    return rune.tier === "gold"
      ? "border-yellow-500 bg-yellow-900/70 text-yellow-200 font-medium"
      : "border-green-500 bg-green-900/70 text-green-200 font-medium";
  }
  if (rune.rating === "good") {
    return "border-teal-500 bg-teal-900/70 text-teal-200 font-medium";
  }
  if (rune.rating === "caution") {
    return "border-red-500 bg-red-900/70 text-red-200 font-medium";
  }
  return "border-gray-700 bg-gray-800 text-gray-400";
}

function runeSymbol(rune: RuneshapeMeta): string {
  if (rune.rating === "great") return "★";
  if (rune.rating === "good") return "◆";
  if (rune.rating === "caution") return "⚠";
  return "";
}

function triggerManualScan() {
  ensureReady();
  Host.sendEvent({
    name: "CLIENT->MAIN::expedition-scan",
    payload: { action: "scan" },
  });
}

function openSettings() {
  const settings = wm.widgets.value.find((w) => w.wmType === "settings");
  if (!settings) return;
  wm.setFlag(
    settings.wmId,
    `settings::widget=${props.config.wmId}`,
    true,
  );
  wm.show(settings.wmId);
}

function turnOff() {
  props.config.enabled = false;
  lastScan.value = null;
  wm.hide(props.config.wmId);
  saveConfig();
  pushHostConfig();
}

// --- Custom Capture Region Calibrator ---
watch(isCalibrating, (active) => {
  if (active) {
    if (props.config.customRegion) {
      draftRegion.x = props.config.customRegion.x;
      draftRegion.y = props.config.customRegion.y;
      draftRegion.width = props.config.customRegion.width;
      draftRegion.height = props.config.customRegion.height;
    } else {
      const w = Math.max(1, wm.size.value.width);
      const h = Math.max(1, wm.size.value.height);
      draftRegion.x = 0;
      draftRegion.y = 0.03;
      draftRegion.width = Math.min(0.6, (h * 0.6) / w);
      draftRegion.height = 0.88;
    }
  }
});

type DragMode = "move" | "tl" | "tr" | "bl" | "br";

function startDrag(mode: DragMode, e: MouseEvent) {
  e.preventDefault();
  const startX = e.clientX;
  const startY = e.clientY;
  const init = { ...draftRegion };
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);

  const onMove = (ev: MouseEvent) => {
    const dx = (ev.clientX - startX) / vw;
    const dy = (ev.clientY - startY) / vh;
    const minW = 0.1;
    const minH = 0.15;

    if (mode === "move") {
      draftRegion.x = clamp(init.x + dx, 0, 1 - init.width);
      draftRegion.y = clamp(init.y + dy, 0, 1 - init.height);
    } else {
      let left = init.x;
      let top = init.y;
      let right = init.x + init.width;
      let bottom = init.y + init.height;

      if (mode === "tl" || mode === "bl") {
        left = clamp(init.x + dx, 0, right - minW);
      }
      if (mode === "tr" || mode === "br") {
        right = clamp(init.x + init.width + dx, left + minW, 1);
      }
      if (mode === "tl" || mode === "tr") {
        top = clamp(init.y + dy, 0, bottom - minH);
      }
      if (mode === "bl" || mode === "br") {
        bottom = clamp(init.y + init.height + dy, top + minH, 1);
      }

      draftRegion.x = left;
      draftRegion.y = top;
      draftRegion.width = right - left;
      draftRegion.height = bottom - top;
    }
  };

  const onUp = () => {
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
  };

  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", onUp);
}

function saveCalibration() {
  props.config.customRegion = {
    x: Number(draftRegion.x.toFixed(4)),
    y: Number(draftRegion.y.toFixed(4)),
    width: Number(draftRegion.width.toFixed(4)),
    height: Number(draftRegion.height.toFixed(4)),
  };
  wm.setFlag(props.config.wmId, CALIBRATE_FLAG, false);
  if (!props.config.enabled) {
    wm.hide(props.config.wmId);
  }
  saveConfig();
  pushHostConfig();
}

function resetCalibrationToAuto() {
  props.config.customRegion = null;
  wm.setFlag(props.config.wmId, CALIBRATE_FLAG, false);
  if (!props.config.enabled) {
    wm.hide(props.config.wmId);
  }
  saveConfig();
  pushHostConfig();
}

function cancelCalibration() {
  wm.setFlag(props.config.wmId, CALIBRATE_FLAG, false);
  if (!props.config.enabled) {
    wm.hide(props.config.wmId);
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
</script>
