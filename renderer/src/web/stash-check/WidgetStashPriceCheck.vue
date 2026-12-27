<template>
  <div
    class="pointer-events-none fixed inset-0 overflow-hidden"
    style="z-index: 42"
  >
    <!-- Live snapshot progress pill -->
    <div
      v-if="stash.isSnapshotting.value && !isCalibrating"
      class="widget-default-style fixed right-3 top-3 flex items-center gap-2 border border-blue-500 px-3 py-1.5 text-xs text-gray-100"
      style="background: rgba(26, 32, 44, 0.95)"
    >
      <i class="fas fa-circle-notch fa-spin text-blue-400" />
      <span
        v-if="stash.tabs.value.length > 0"
        class="font-semibold text-blue-300"
      >
        Tab {{ stash.nextTabNumber.value }}:
      </span>
      <span v-if="stash.snapshotProgress.value?.phase === 'detecting'">
        {{ t("stash_check.detecting_grid") }}
      </span>
      <span v-else-if="stash.snapshotProgress.value">
        {{
          t("stash_check.scanning_progress", [
            stash.snapshotProgress.value.scanned,
            stash.snapshotProgress.value.total,
            stash.snapshotProgress.value.found,
          ])
        }}
      </span>
      <span v-else>{{ t("stash_check.snapshotting") }}</span>
      <span class="rounded bg-gray-800 px-1 font-mono text-gray-400">Esc</span>
    </div>

    <!-- Live background pricing status pill when overlay is visible in-game -->
    <div
      v-else-if="
        stash.overlayApplied.value &&
        stash.activeTab.value &&
        stash.activeTab.value.queuedCount > 0 &&
        !wm.active.value &&
        !isCalibrating
      "
      class="widget-default-style fixed right-3 top-3 flex items-center gap-2 border border-blue-500/80 px-3 py-1.5 text-xs text-gray-100"
      style="background: rgba(26, 32, 44, 0.95)"
    >
      <i
        v-if="stash.activeTab.value.queueState === 'queued'"
        class="fas fa-clock text-yellow-300"
      />
      <i v-else class="fas fa-circle-notch fa-spin text-blue-400" />
      <span class="font-semibold text-gray-100">
        {{ stash.activeTab.value.label }}
      </span>
      <span class="tabular-nums text-gray-300">
        {{ stash.doneCount.value }}/{{ stash.totalCount.value }}
      </span>
      <span
        v-if="
          stash.activeTab.value.queueState === 'queued' &&
          stash.processingTab.value
        "
        class="text-yellow-300"
      >
        {{ t("stash_check.queued_behind", [stash.processingTab.value.label]) }}
      </span>
      <span v-else-if="stash.checkingName.value" class="text-blue-200">
        Checking {{ stash.checkingName.value }}…
      </span>
      <span v-else-if="stash.pausedReason.value" class="text-yellow-300">
        {{ stash.pausedReason.value }}
      </span>
      <span v-else class="text-blue-200">Pricing queued items…</span>
    </div>

    <!-- Completion / error toast -->
    <div
      v-if="stash.completionToast.value && !isCalibrating"
      class="widget-default-style fixed right-3 top-12 border border-green-500 px-3 py-1.5 text-xs text-gray-100"
      style="background: rgba(26, 32, 44, 0.96)"
    >
      <i class="fas fa-check-circle mr-1.5 text-green-400" />
      {{ stash.completionToast.value }}
    </div>

    <!-- Stash tab overlay -->
    <template
      v-if="
        stash.overlayApplied.value &&
        stash.hasSnapshot.value &&
        !stash.isSnapshotting.value &&
        !isCalibrating
      "
    >
      <!-- Compact status strip above the grid when Shift+Space menu is active -->
      <div
        v-if="wm.active.value && stash.activeTab.value"
        class="widget-default-style pointer-events-auto fixed flex items-center gap-2 border border-gray-600 px-2.5 py-1 text-xs text-gray-200"
        :style="{
          left: `${(stash.region.value.x * 100).toFixed(3)}%`,
          top: `calc(${(stash.region.value.y * 100).toFixed(3)}% - 2rem)`,
          background: 'rgba(26, 32, 44, 0.95)',
        }"
      >
        <div
          v-if="stash.tabs.value.length > 1"
          class="flex items-center gap-1"
        >
          <button
            v-for="tab in stash.tabs.value"
            :key="tab.id"
            type="button"
            class="flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5"
            :class="
              tab.isActiveOverlay
                ? 'bg-green-800 font-semibold text-green-100'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            "
            @click="stash.selectTabOverlay(tab.id)"
          >
            <i
              v-if="tab.queueState === 'processing'"
              class="fas fa-circle-notch fa-spin text-blue-300"
              style="font-size: 9px"
            />
            <i
              v-else-if="tab.queueState === 'queued'"
              class="fas fa-clock text-yellow-300"
              style="font-size: 9px"
            />
            <span>{{ tab.label }}</span>
          </button>
        </div>
        <span v-else class="font-semibold text-gray-200">
          {{ stash.activeTab.value.label }}
        </span>
        <span class="font-semibold text-gray-100">
          {{ stash.gridSize.value }}×{{ stash.gridSize.value }}
        </span>
        <span class="tabular-nums text-gray-300">
          {{ stash.doneCount.value }}/{{ stash.totalCount.value }}
        </span>
        <span class="text-green-300 tabular-nums">
          {{ stash.hitCount.value }} {{ t("stash_check.hits_short") }}
        </span>
        <span
          v-if="stash.baseCount.value > 0"
          class="text-purple-300 tabular-nums"
        >
          {{ stash.baseCount.value }} {{ t("stash_check.bases_short") }}
        </span>
        <span
          v-if="wm.active.value && stash.trimmedCount.value > 0"
          class="text-gray-400 tabular-nums"
        >
          {{ stash.trimmedCount.value }} {{ t("stash_check.low_short") }}
        </span>
        <span
          v-if="wm.active.value && stash.skippedCount.value > 0"
          class="text-gray-500 tabular-nums"
        >
          {{ stash.skippedCount.value }} {{ t("stash_check.skip_short") }}
        </span>
        <span
          v-if="
            stash.activeTab.value.queueState === 'queued' &&
            stash.processingTab.value
          "
          class="border-l border-gray-700 pl-2 text-yellow-300"
        >
          {{
            t("stash_check.queued_behind", [stash.processingTab.value.label])
          }}
        </span>
        <span
          v-else-if="
            stash.activeTab.value.queueState === 'processing' &&
            stash.pausedReason.value
          "
          class="border-l border-gray-700 pl-2 text-yellow-300"
        >
          {{ stash.pausedReason.value }}
        </span>
        <button
          type="button"
          class="ml-1 rounded bg-gray-800 px-1.5 py-0.5 text-gray-200 hover:bg-gray-700"
          @click="toggleShowAll"
        >
          {{
            config.showBelowThreshold
              ? "All"
              : `≥ ${config.minPriceThresholdChaos}c Only`
          }}
        </button>
        <button
          type="button"
          class="rounded bg-gray-800 px-1.5 py-0.5 text-gray-200 hover:bg-gray-700"
          @click="stash.hideOverlay()"
        >
          {{ t("stash_check.hide") }}
        </button>
        <button
          type="button"
          class="rounded bg-gray-800 px-1.5 py-0.5 text-red-400 hover:bg-gray-700"
          :title="t('stash_check.clear_tab', [stash.activeTab.value.label])"
          @click="stash.removeTab(stash.activeTab.value.id)"
        >
          {{ t("stash_check.clear") }}
        </button>
      </div>

      <!-- Cell overlay container -->
      <div
        class="fixed"
        :style="{
          left: `${(stash.region.value.x * 100).toFixed(4)}%`,
          top: `${(stash.region.value.y * 100).toFixed(4)}%`,
          width: `${(stash.region.value.width * 100).toFixed(4)}%`,
          height: `${(stash.region.value.height * 100).toFixed(4)}%`,
        }"
      >
        <div
          v-for="item in visibleItems"
          :key="item.id"
          :class="[
            wm.active.value ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none',
            cellClasses(item),
          ]"
          class="absolute box-border rounded-sm transition-colors"
          :style="cellStyle(item)"
          :title="cellTooltip(item)"
          @click="openInPriceCheck(item, $event)"
        >
          <!-- Top-left open affix count indicator -->
          <span
            v-if="item.openMods > 0"
            class="absolute left-0 top-0 rounded-br px-0.5 font-mono font-semibold leading-tight text-blue-200"
            style="font-size: 9px; background: rgba(15, 23, 42, 0.85)"
          >
            +{{ item.openMods }}
          </span>

          <!-- Bottom-right compact tag -->
          <span
            class="absolute bottom-0 right-0 rounded-tl px-1 font-semibold leading-tight tabular-nums"
            :class="badgeTextClass(item)"
            style="font-size: 10px; background: rgba(15, 23, 42, 0.9)"
          >
            {{ badgeLabel(item) }}
          </span>
        </div>
      </div>
    </template>

    <!-- Interactive 12x12 / 24x24 grid calibrator -->
    <div
      v-if="isCalibrating && wm.active.value"
      class="pointer-events-auto fixed inset-0"
      style="background: rgba(0, 0, 0, 0.35); z-index: 60"
    >
      <div
        class="fixed border-2 border-green-400"
        :style="{
          left: `${(draftRegion.x * 100).toFixed(3)}%`,
          top: `${(draftRegion.y * 100).toFixed(3)}%`,
          width: `${(draftRegion.width * 100).toFixed(3)}%`,
          height: `${(draftRegion.height * 100).toFixed(3)}%`,
          background: 'rgba(72, 187, 120, 0.08)',
          cursor: 'move',
          backgroundImage: previewGridBg,
          backgroundSize: previewGridSize,
        }"
        @mousedown.self="startDrag('move', $event)"
      >
        <div
          class="widget-default-style absolute -top-10 left-0 flex items-center gap-2 whitespace-nowrap border border-gray-600 px-2.5 py-1 text-xs text-gray-100"
        >
          <span>{{ t("stash_check.calibrator_hint") }}</span>
          <button
            type="button"
            class="rounded px-1.5 py-0.5 text-xs"
            :class="
              previewCells === 12
                ? 'bg-blue-700 text-white'
                : 'bg-gray-800 text-gray-300'
            "
            @click="previewCells = 12"
          >
            12×12
          </button>
          <button
            type="button"
            class="rounded px-1.5 py-0.5 text-xs"
            :class="
              previewCells === 24
                ? 'bg-blue-700 text-white'
                : 'bg-gray-800 text-gray-300'
            "
            @click="previewCells = 24"
          >
            24×24
          </button>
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
            {{ t("stash_check.reset_auto") }}
          </button>
          <button
            type="button"
            class="rounded bg-gray-800 px-2 py-0.5 text-gray-400 hover:bg-gray-700"
            @click="cancelCalibration"
          >
            {{ t("Cancel") }}
          </button>
        </div>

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
import { createDefaultStashCheckWidget } from "./widget";

export default {
  widget: {
    type: "stash-price-check",
    instances: "single",
    initInstance: createDefaultStashCheckWidget,
  } satisfies WidgetSpec,
};
</script>

<script setup lang="ts">
import { computed, inject, onMounted, reactive, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { StashGridRegion } from "@ipc/types";
import { Host } from "@/web/background/IPC";
import { usePoeninja } from "@/web/background/Prices";
import { pushHostConfig, saveConfig } from "@/web/Config";
import type { WidgetManager } from "../overlay/interfaces";
import type { StashPriceCheckWidget } from "./widget";
import {
  formatShortChaosPrice,
  useStashPriceCheck,
  type StashEvaluatedItem,
} from "./stash-pricelist";

const CALIBRATE_FLAG = "stash-check::calibrating";

const props = defineProps<{
  config: StashPriceCheckWidget;
}>();

const wm = inject<WidgetManager>("wm")!;
const { t } = useI18n();
const poeninja = usePoeninja();
const stash = useStashPriceCheck();

const isCalibrating = computed(() =>
  props.config.wmFlags.includes(CALIBRATE_FLAG),
);

const previewCells = shallowRef<12 | 24>(12);
const draftRegion = reactive<StashGridRegion>({
  x: 0.016,
  y: 0.132,
  width: 0.33,
  height: 0.585,
});

onMounted(() => {
  stash.attachListeners();
});

const shouldBeShown = computed(
  () =>
    stash.overlayApplied.value ||
    Boolean(stash.completionToast.value) ||
    stash.isSnapshotting.value ||
    isCalibrating.value,
);

watch(
  shouldBeShown,
  (show) => {
    const desired = show ? "show" : "hide";
    if (props.config.wmWants !== desired) {
      if (show) wm.show(props.config.wmId);
      else wm.hide(props.config.wmId);
    }
  },
  { immediate: true },
);

watch(
  () => wm.active.value,
  (active) => {
    if (!active && isCalibrating.value) {
      cancelCalibration();
    }
  },
);

Host.onEvent("MAIN->CLIENT::widget-action", (e) => {
  if (!Host.isElectron) return;
  if (e.target === "stash-snapshot") {
    stash.startSnapshot();
  } else if (e.target === "stash-overlay-toggle") {
    stash.toggleOverlay();
  }
});

const visibleItems = computed<StashEvaluatedItem[]>(() => {
  if (props.config.showBelowThreshold) {
    return stash.items.value;
  }
  const minChaos = props.config.minPriceThresholdChaos ?? 5;
  return stash.items.value.filter((it) => {
    if (it.status === "base") return true;
    if (it.status === "no-match") return true;
    if (it.status === "queued" || it.status === "checking") return true;
    if (it.status === "priced" && it.chaosPrice != null) {
      return it.chaosPrice >= minChaos;
    }
    return false;
  });
});

function toggleShowAll() {
  props.config.showBelowThreshold = !props.config.showBelowThreshold;
  saveConfig();
}

function isHit(item: StashEvaluatedItem): boolean {
  const minChaos = props.config.minPriceThresholdChaos ?? 5;
  return (
    item.status === "priced" &&
    item.chaosPrice != null &&
    item.chaosPrice >= minChaos
  );
}

function isDivTier(item: StashEvaluatedItem): boolean {
  const chaosPerDiv = poeninja.allRates.value.chaos;
  return Boolean(
    chaosPerDiv &&
      chaosPerDiv > 0 &&
      item.chaosPrice != null &&
      item.chaosPrice >= chaosPerDiv * 0.9,
  );
}

function isNotableNoMatch(item: StashEvaluatedItem): boolean {
  return (
    item.status === "no-match" &&
    (item.keptStatCount >= 3 || item.isRareBase)
  );
}

function cellClasses(item: StashEvaluatedItem): string {
  if (item.status === "base") {
    return "border-2 border-purple-400";
  }
  if (isHit(item)) {
    if (isDivTier(item)) return "border-2 border-yellow-300";
    if ((item.chaosPrice ?? 0) >= 20) return "border-2 border-yellow-500";
    return "border-2 border-green-400";
  }
  if (item.status === "checking") {
    return "border border-blue-400";
  }
  if (item.status === "queued") {
    return "border border-dashed border-blue-500/70";
  }
  if (isNotableNoMatch(item)) {
    return "border-2 border-dashed border-amber-400";
  }
  if (item.status === "no-match") {
    return "border border-dashed border-gray-400";
  }
  if (item.status === "error") {
    return "border border-red-500/70";
  }
  if (item.status === "trimmed" || item.status === "skipped") {
    return "border border-gray-700/80";
  }
  return "border border-gray-600";
}

function cellStyle(item: StashEvaluatedItem): Record<string, string> {
  const g = stash.gridSize.value;
  const maxW = Math.max(1, Math.min(item.w, g - item.col));
  const maxH = Math.max(1, Math.min(item.h, g - item.row));

  let bg = "rgba(15, 23, 42, 0.18)";
  if (item.status === "base") {
    bg = "rgba(159, 122, 234, 0.22)";
  } else if (isHit(item)) {
    if (isDivTier(item)) bg = "rgba(250, 204, 21, 0.24)";
    else if ((item.chaosPrice ?? 0) >= 20) bg = "rgba(236, 201, 75, 0.18)";
    else bg = "rgba(72, 187, 120, 0.18)";
  } else if (item.status === "checking") {
    bg = "rgba(59, 130, 246, 0.2)";
  } else if (item.status === "queued") {
    bg = "rgba(30, 58, 138, 0.14)";
  } else if (isNotableNoMatch(item)) {
    bg = "rgba(245, 158, 11, 0.16)";
  } else if (item.status === "no-match") {
    bg = "rgba(160, 174, 192, 0.1)";
  } else if (item.status === "trimmed" || item.status === "skipped") {
    bg = "rgba(15, 23, 42, 0.12)";
  }

  return {
    left: `${(item.col / g) * 100}%`,
    top: `${(item.row / g) * 100}%`,
    width: `${(maxW / g) * 100}%`,
    height: `${(maxH / g) * 100}%`,
    background: bg,
  };
}

function badgeTextClass(item: StashEvaluatedItem): string {
  if (item.status === "base") return "text-purple-200";
  if (isHit(item)) {
    if (isDivTier(item)) return "text-yellow-200";
    if ((item.chaosPrice ?? 0) >= 20) return "text-yellow-300";
    return "text-green-200";
  }
  if (item.status === "checking") return "text-blue-200";
  if (item.status === "queued") return "text-blue-300";
  if (isNotableNoMatch(item)) return "text-amber-200";
  if (item.status === "no-match") return "text-gray-300";
  if (item.status === "error") return "text-red-300";
  if (item.status === "trimmed") return "text-gray-400";
  if (item.status === "skipped") return "text-gray-500";
  return "text-gray-400";
}

function badgeLabel(item: StashEvaluatedItem): string {
  const rates = poeninja.allRates.value;
  if (item.status === "base") {
    if (item.chaosPrice != null) {
      return `Base ${formatShortChaosPrice(item.chaosPrice, rates)}`;
    }
    return "Base";
  }
  if (item.status === "checking") return t("stash_check.checking_badge");
  if (item.status === "queued") return t("stash_check.wait_badge");
  if (item.status === "trimmed") return t("stash_check.low_badge");
  if (item.status === "skipped") return t("stash_check.skip_badge");
  if (item.status === "error") return "Err";
  if (item.status === "no-match") {
    return t("stash_check.no_match");
  }
  if (item.chaosPrice != null) {
    return formatShortChaosPrice(item.chaosPrice, rates);
  }
  return "—";
}

function cellTooltip(item: StashEvaluatedItem): string {
  const lines = [item.name];
  const meta: string[] = [];
  if (item.status === "checking") {
    meta.push("Checking trade listings…");
  } else if (item.status === "queued") {
    if (
      stash.activeTab.value?.queueState === "queued" &&
      stash.processingTab.value
    ) {
      meta.push(`Queued behind ${stash.processingTab.value.label}`);
    } else if (stash.pausedReason.value) {
      meta.push(`Queued · ${stash.pausedReason.value}`);
    } else {
      meta.push("Queued for price check");
    }
  }
  if (item.chaosPrice != null) {
    meta.push(`~${formatShortChaosPrice(item.chaosPrice, poeninja.allRates.value)}`);
  }
  if (item.openMods > 0) {
    meta.push(`+${item.openMods} open`);
  }
  if (item.reason) {
    meta.push(item.reason);
  }
  if (meta.length > 0) {
    lines.push(meta.join(" · "));
  }
  if (item.keptStatLabels.length > 0) {
    lines.push(`Filters: ${item.keptStatLabels.join(", ")}`);
  }
  if (item.error) {
    lines.push(`Error: ${item.error}`);
  }
  return lines.join("\n");
}

function openInPriceCheck(item: StashEvaluatedItem, e: MouseEvent) {
  if (!wm.active.value) return;
  e.stopPropagation();
  Host.selfDispatch({
    name: "MAIN->CLIENT::item-text",
    payload: {
      target: "price-check",
      clipboard: item.clipboard,
      position: {
        x: window.screenX + e.clientX,
        y: window.screenY + e.clientY,
      },
      focusOverlay: true,
    },
  });
}

// --- Calibrator ---
watch(isCalibrating, (active) => {
  if (!active) return;
  previewCells.value = props.config.gridMode === "24" ? 24 : 12;
  if (props.config.customRegion) {
    Object.assign(draftRegion, props.config.customRegion);
  } else {
    const w = Math.max(1, wm.size.value.width);
    const h = Math.max(1, wm.size.value.height);
    draftRegion.x = Number(((h * 0.016) / w).toFixed(4));
    draftRegion.y = 0.132;
    draftRegion.width = Number(Math.min(0.8, (h * 0.585) / w).toFixed(4));
    draftRegion.height = 0.585;
  }
});

const previewGridBg =
  "linear-gradient(to right, rgba(72,187,120,0.45) 1px, transparent 1px), linear-gradient(to bottom, rgba(72,187,120,0.45) 1px, transparent 1px)";
const previewGridSize = computed(() => {
  const pct = (100 / previewCells.value).toFixed(4);
  return `${pct}% ${pct}%`;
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
    const minW = 0.12;
    const minH = 0.15;

    if (mode === "move") {
      draftRegion.x = clamp(init.x + dx, 0, 1 - init.width);
      draftRegion.y = clamp(init.y + dy, 0, 1 - init.height);
    } else {
      let left = init.x;
      let top = init.y;
      let right = init.x + init.width;
      let bottom = init.y + init.height;

      if (mode === "tl" || mode === "bl") left = clamp(init.x + dx, 0, right - minW);
      if (mode === "tr" || mode === "br") right = clamp(init.x + init.width + dx, left + minW, 1);
      if (mode === "tl" || mode === "tr") top = clamp(init.y + dy, 0, bottom - minH);
      if (mode === "bl" || mode === "br") bottom = clamp(init.y + init.height + dy, top + minH, 1);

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
  saveConfig();
  pushHostConfig();
}

function resetCalibrationToAuto() {
  props.config.customRegion = null;
  wm.setFlag(props.config.wmId, CALIBRATE_FLAG, false);
  saveConfig();
  pushHostConfig();
}

function cancelCalibration() {
  wm.setFlag(props.config.wmId, CALIBRATE_FLAG, false);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
</script>
