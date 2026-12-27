<template>
  <div class="max-w-lg p-2">
    <div class="mb-4">
      <ui-toggle v-model="enabled" class="mb-1 text-base font-medium">
        {{ t(":enable") }}
      </ui-toggle>
      <div class="text-xs italic text-gray-500">
        {{ t(":enable_hint") }}
      </div>
    </div>

    <!-- Scan mode -->
    <div class="mb-4">
      <div class="mb-1 font-medium">{{ t(":scan_mode") }}</div>
      <div class="mb-1 flex flex-col gap-1.5">
        <ui-radio v-model="mode" value="auto">
          {{ t(":mode_auto") }}
        </ui-radio>
        <ui-radio v-model="mode" value="hotkey">
          {{ t(":mode_hotkey") }}
        </ui-radio>
      </div>
      <div
        v-if="mode === 'auto'"
        class="mt-2 flex items-center gap-2 text-sm text-gray-400"
      >
        <span>{{ t(":poll_interval") }}</span>
        <input
          v-model.number="pollIntervalMs"
          type="number"
          min="200"
          max="2000"
          step="50"
          class="font-poe w-20 rounded bg-gray-900 px-1.5 py-0.5 text-center text-gray-100"
        />
        <span class="text-xs text-gray-500">ms</span>
      </div>
    </div>

    <!-- Hotkeys -->
    <div class="mb-4 flex flex-col gap-2">
      <div class="font-medium">{{ t(":hotkeys") }}</div>
      <div class="text-xs text-gray-500">{{ t("settings.clear_hotkey") }}</div>
      <HotkeysGeneric :hotkeys="hotkeys" />
    </div>

    <!-- Display options -->
    <div class="mb-4 flex flex-col gap-2">
      <div class="font-medium">{{ t(":display") }}</div>
      <ui-toggle v-model="showItemNames">
        {{ t(":show_item_names") }}
      </ui-toggle>
      <ui-toggle v-model="showRuneIndicators">
        {{ t(":show_rune_indicators") }}
      </ui-toggle>
      <div v-if="showRuneIndicators" class="flex gap-x-4 pl-6 text-sm">
        <ui-radio v-model="runeFilter" value="all">
          {{ t(":runes_all") }}
        </ui-radio>
        <ui-radio v-model="runeFilter" value="notable">
          {{ t(":runes_notable") }}
        </ui-radio>
      </div>
      <ui-toggle v-model="showStatusPill">
        {{ t(":show_status_pill") }}
      </ui-toggle>
      <ui-toggle v-model="showRerollAdvisor">
        {{ t(":show_reroll_advisor") }}
      </ui-toggle>
      <div
        v-if="showRerollAdvisor"
        class="flex flex-wrap items-center gap-x-4 gap-y-1.5 pl-6 text-sm"
      >
        <ui-radio v-model="thresholdMode" value="auto">
          {{ t(":threshold_auto") }}
        </ui-radio>
        <div class="flex items-center gap-1.5">
          <ui-radio v-model="thresholdMode" value="custom">
            {{ t(":threshold_custom") }}
          </ui-radio>
          <input
            v-if="thresholdMode === 'custom'"
            v-model.number="customThresholdValue"
            type="number"
            min="0.5"
            max="500"
            step="0.5"
            class="font-poe w-16 rounded bg-gray-900 px-1.5 py-0.5 text-center text-gray-100"
          />
          <span
            v-if="thresholdMode === 'custom'"
            class="text-xs text-gray-500"
            >c</span
          >
        </div>
      </div>
    </div>

    <!-- Live mini preview aligned with Exiled Exchange 2 theme -->
    <div class="mb-4 rounded border border-gray-700 bg-gray-900/60 p-2.5">
      <div class="mb-2 text-xs uppercase tracking-wide text-gray-500">
        {{ t(":preview") }}
      </div>
      <div class="flex flex-col gap-1.5">
        <div
          v-if="showRerollAdvisor"
          class="widget-default-style inline-flex w-fit items-center gap-2 border border-orange-500 px-2.5 py-1 text-xs"
        >
          <span class="font-semibold text-orange-300">↻ Reroll Remnant</span>
          <span class="text-gray-400">· No good rune · best &lt; 2 c</span>
        </div>
        <div
          class="widget-default-style inline-flex w-fit items-center gap-2 border border-green-500 px-2.5 py-1"
        >
          <div class="flex h-5 w-5 shrink-0 items-center justify-center">
            <core-currency-img currency="div" />
          </div>
          <span class="text-sm font-semibold tabular-nums" style="color: #e4c29a">
            3.2
          </span>
          <span
            class="rounded bg-green-900 px-1 py-0.5 font-semibold uppercase leading-none text-green-300"
            style="font-size: 0.65rem"
            >{{ t(":best") }}</span
          >
          <span
            v-if="showRuneIndicators"
            class="inline-flex items-center gap-1 rounded border border-yellow-500 bg-yellow-900/70 px-1.5 py-0.5 text-xs font-medium leading-none text-yellow-200"
            >★ Opulent</span
          >
          <span
            v-if="showItemNames"
            class="border-l border-gray-700 pl-2 text-xs text-gray-400"
            >Uhtred's Saga</span
          >
        </div>

        <div
          class="widget-default-style inline-flex w-fit items-center gap-2 border border-gray-700 px-2.5 py-1"
        >
          <div class="flex h-5 w-5 shrink-0 items-center justify-center">
            <core-currency-img currency="chaos" />
          </div>
          <span class="text-sm font-semibold tabular-nums text-yellow-300">
            14
          </span>
          <span
            v-if="showRuneIndicators"
            class="inline-flex items-center gap-1 rounded border border-red-500 bg-red-900/70 px-1.5 py-0.5 text-xs font-medium leading-none text-red-200"
            >⚠ Oath</span
          >
          <span
            v-if="showItemNames"
            class="border-l border-gray-700 pl-2 text-xs text-gray-400"
            >Celestial Alloy</span
          >
        </div>

        <div
          class="widget-default-style inline-flex w-fit items-center gap-2 border border-gray-700 px-2.5 py-1"
        >
          <div class="flex h-5 w-5 shrink-0 items-center justify-center">
            <core-currency-img currency="exalted" />
          </div>
          <span class="text-sm tabular-nums text-gray-500">7</span>
          <span
            v-if="showRuneIndicators && runeFilter === 'all'"
            class="inline-flex items-center gap-1 rounded border border-gray-700 bg-gray-800 px-1.5 py-0.5 text-xs leading-none text-gray-400"
            >Arcane</span
          >
          <span
            v-if="showItemNames"
            class="border-l border-gray-700 pl-2 text-xs text-gray-400"
            >3× Ancient Rune of Detonation</span
          >
        </div>
      </div>
    </div>

    <!-- Capture Region -->
    <div class="mb-2">
      <div class="mb-1 font-medium">{{ t(":capture_region") }}</div>
      <div class="mb-2 text-xs text-gray-500">
        {{
          hasCustomRegion
            ? t(":region_custom_active")
            : t(":region_auto_active")
        }}
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn"
          @click="openRegionCalibrator"
        >
          {{ t(":adjust_region") }}
        </button>
        <button
          v-if="hasCustomRegion"
          type="button"
          class="btn"
          @click="resetToAutoRegion"
        >
          {{ t(":reset_auto") }}
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
export default {
  name: "expedition_overlay.name",
};
</script>

<script setup lang="ts">
import { computed, inject } from "vue";
import { useI18nNs } from "@/web/i18n";
import {
  configProp,
  configModelValue,
  _configModelValue,
  findWidget,
} from "../settings/utils";
import type { WidgetManager } from "../overlay/interfaces";
import UiRadio from "@/web/ui/UiRadio.vue";
import UiToggle from "@/web/ui/UiToggle.vue";
import CoreCurrencyImg from "@/web/ui/CoreCurrencyImg.vue";
import HotkeysGeneric, { type HotkeySchema } from "../settings/HotkeysGeneric.vue";
import {
  createDefaultExpeditionWidget,
  type ExpeditionOverlayWidget,
} from "./widget";

const props = defineProps(configProp());
const wm = inject<WidgetManager>("wm")!;
const { t } = useI18nNs("expedition_overlay");

const widget = computed<ExpeditionOverlayWidget>(() => {
  let found = findWidget<ExpeditionOverlayWidget>(
    "expedition-overlay",
    props.config,
  );
  if (!found) {
    found = {
      ...createDefaultExpeditionWidget(),
      wmId: Math.max(0, ...props.config.widgets.map((w) => w.wmId)) + 1,
    };
    props.config.widgets.push(found);
  }
  return found;
});

const enabled = configModelValue(() => widget.value, "enabled");
const mode = configModelValue(() => widget.value, "mode");
const pollIntervalMs = configModelValue(() => widget.value, "pollIntervalMs");
const showItemNames = configModelValue(() => widget.value, "showItemNames");
const showRuneIndicators = configModelValue(
  () => widget.value,
  "showRuneIndicators",
);
const runeFilter = configModelValue(() => widget.value, "runeFilter");
const showStatusPill = configModelValue(() => widget.value, "showStatusPill");
const showRerollAdvisor = computed<boolean>({
  get: () => widget.value.showRerollAdvisor ?? true,
  set: (v) => {
    widget.value.showRerollAdvisor = v;
  },
});
const thresholdMode = computed<"auto" | "custom">({
  get: () => (widget.value.rerollThresholdChaos != null ? "custom" : "auto"),
  set: (m) => {
    widget.value.rerollThresholdChaos = m === "custom" ? 3 : null;
  },
});
const customThresholdValue = computed<number>({
  get: () => widget.value.rerollThresholdChaos ?? 3,
  set: (val) => {
    widget.value.rerollThresholdChaos =
      Number.isFinite(val) && val > 0 ? val : 3;
  },
});

const hasCustomRegion = computed(() => widget.value.customRegion != null);

const hotkeys = computed<HotkeySchema[]>(() => [
  {
    translationKey: "expedition_overlay.toggle_hotkey",
    config: _configModelValue(widget.value, "toggleKey"),
  },
  {
    translationKey: "expedition_overlay.scan_hotkey",
    config: _configModelValue(widget.value, "scanKey"),
  },
]);

function resetToAutoRegion() {
  widget.value.customRegion = null;
}

function openRegionCalibrator() {
  // Activate calibrator strictly on the live widget without committing unsaved Settings edits.
  const liveWidget = wm.widgets.value.find(
    (w) => w.wmType === "expedition-overlay",
  ) as ExpeditionOverlayWidget | undefined;
  if (!liveWidget) return;

  liveWidget.enabled = widget.value.enabled;
  liveWidget.mode = widget.value.mode;
  wm.setFlag(liveWidget.wmId, "expedition::calibrating", true);
  wm.show(liveWidget.wmId);

  const settings = wm.widgets.value.find((w) => w.wmType === "settings");
  if (settings) wm.hide(settings.wmId);
}
</script>
