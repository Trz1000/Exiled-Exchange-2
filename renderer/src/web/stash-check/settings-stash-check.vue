<template>
  <div class="max-w-lg p-2">
    <div class="mb-4 text-xs italic text-gray-400">
      {{ t(":description") }}
    </div>

    <!-- Pricing threshold & pacing -->
    <div class="mb-4 flex flex-col gap-3">
      <div class="flex items-center gap-2 text-sm">
        <label class="w-48 text-gray-300">{{ t(":min_threshold") }}</label>
        <input
          v-model.number="minPriceThresholdChaos"
          type="number"
          min="1"
          max="500"
          step="1"
          class="font-poe w-20 rounded bg-gray-900 px-1.5 py-0.5 text-center text-gray-100"
        />
        <span class="text-xs text-gray-500">c</span>
      </div>

      <div class="flex items-center gap-2 text-sm">
        <label class="w-48 text-gray-300">{{ t(":pace_seconds") }}</label>
        <input
          v-model.number="paceSeconds"
          type="number"
          min="5"
          max="60"
          step="1"
          class="font-poe w-20 rounded bg-gray-900 px-1.5 py-0.5 text-center text-gray-100"
        />
        <span class="text-xs text-gray-500">s</span>
      </div>

      <div class="flex items-center gap-2 text-sm">
        <label class="w-48 text-gray-300">{{ t(":hover_delay") }}</label>
        <input
          v-model.number="hoverDelayMs"
          type="number"
          min="18"
          max="200"
          step="2"
          class="font-poe w-20 rounded bg-gray-900 px-1.5 py-0.5 text-center text-gray-100"
        />
        <span class="text-xs text-gray-500">ms</span>
      </div>
    </div>

    <!-- Grid size -->
    <div class="mb-4">
      <div class="mb-1 font-medium">{{ t(":grid_mode") }}</div>
      <div class="flex gap-x-4 text-sm">
        <ui-radio v-model="gridMode" value="auto">{{ t(":grid_auto") }}</ui-radio>
        <ui-radio v-model="gridMode" value="12">12×12</ui-radio>
        <ui-radio v-model="gridMode" value="24">24×24</ui-radio>
      </div>
    </div>

    <!-- Display toggles -->
    <div class="mb-4 flex flex-col gap-2">
      <div class="font-medium">{{ t(":display") }}</div>
      <ui-toggle v-model="showBelowThreshold">
        {{ t(":show_below_threshold") }}
      </ui-toggle>
      <ui-toggle v-model="showCompletionToast">
        {{ t(":show_completion_toast") }}
      </ui-toggle>
    </div>

    <!-- Hotkeys -->
    <div class="mb-4 flex flex-col gap-2">
      <div class="font-medium">{{ t(":hotkeys") }}</div>
      <div class="text-xs text-gray-500">{{ t("settings.clear_hotkey") }}</div>
      <HotkeysGeneric :hotkeys="hotkeys" />
    </div>

    <!-- Grid region calibrator -->
    <div class="mb-2">
      <div class="mb-1 font-medium">{{ t(":grid_region") }}</div>
      <div class="mb-2 text-xs text-gray-500">
        {{
          hasCustomRegion
            ? t(":region_custom_active")
            : t(":region_auto_active")
        }}
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="btn" @click="openGridCalibrator">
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
  name: "stash_check.name",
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
import HotkeysGeneric, { type HotkeySchema } from "../settings/HotkeysGeneric.vue";
import {
  createDefaultStashCheckWidget,
  type StashPriceCheckWidget,
} from "./widget";

const props = defineProps(configProp());
const wm = inject<WidgetManager>("wm")!;
const { t } = useI18nNs("stash_check");

const widget = computed<StashPriceCheckWidget>(() => {
  let found = findWidget<StashPriceCheckWidget>(
    "stash-price-check",
    props.config,
  );
  if (!found) {
    found = {
      ...createDefaultStashCheckWidget(),
      wmId: Math.max(0, ...props.config.widgets.map((w) => w.wmId)) + 1,
    };
    props.config.widgets.push(found);
  }
  return found;
});

const minPriceThresholdChaos = configModelValue(
  () => widget.value,
  "minPriceThresholdChaos",
);
const paceSeconds = configModelValue(() => widget.value, "paceSeconds");
const hoverDelayMs = configModelValue(() => widget.value, "hoverDelayMs");
const gridMode = configModelValue(() => widget.value, "gridMode");
const showBelowThreshold = configModelValue(
  () => widget.value,
  "showBelowThreshold",
);
const showCompletionToast = configModelValue(
  () => widget.value,
  "showCompletionToast",
);

const hasCustomRegion = computed(() => widget.value.customRegion != null);

const hotkeys = computed<HotkeySchema[]>(() => [
  {
    translationKey: "stash_check.snapshot_hotkey",
    config: _configModelValue(widget.value, "snapshotKey"),
  },
  {
    translationKey: "stash_check.toggle_overlay_hotkey",
    config: _configModelValue(widget.value, "toggleOverlayKey"),
  },
]);

function resetToAutoRegion() {
  widget.value.customRegion = null;
}

function openGridCalibrator() {
  const liveWidget = wm.widgets.value.find(
    (w) => w.wmType === "stash-price-check",
  );
  if (!liveWidget) return;
  wm.setFlag(liveWidget.wmId, "stash-check::calibrating", true);
  wm.show(liveWidget.wmId);

  const settings = wm.widgets.value.find((w) => w.wmType === "settings");
  if (settings) wm.hide(settings.wmId);
}
</script>
