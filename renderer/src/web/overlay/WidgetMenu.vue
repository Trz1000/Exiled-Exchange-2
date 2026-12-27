<template>
  <widget
    :config="config"
    :hideable="false"
    :removable="false"
    move-handles="corners"
    v-slot="{ isEditing }"
  >
    <div class="widget-default-style">
      <div class="flex items-center gap-1 p-1 text-base">
        <template v-for="widget in widgets" :key="widget.wmId">
          <button
            @click="toggle(widget)"
            :class="
              widget.wmWants === 'show' ? 'border-gray-500' : 'border-gray-800'
            "
            class="whitespace-nowrap rounded border bg-gray-800 p-2 leading-none text-gray-100"
          >
            <i
              v-if="widget.icon"
              class="fas align-bottom"
              :class="widget.icon"
            />
            <template v-if="widget.title">{{ widget.title }}</template>
          </button>
        </template>
        <ui-popover>
          <template #target>
            <button class="rounded px-2 py-1 leading-none text-gray-600">
              <i class="fas fa-ellipsis-h"></i>
            </button>
          </template>
          <template #content>
            <div class="flex flex-col justify-center text-base">
              <div
                class="select-none whitespace-nowrap px-1 text-sm text-gray-600"
              >
                {{ t(":add") }}
              </div>
              <button
                v-for="spec in instantiableWidgets"
                :key="spec.type"
                class="whitespace-nowrap rounded px-1 text-left hover:bg-gray-400"
                @click="createOfType(spec.type)"
              >
                {{ t(spec.trNameKey ?? spec.type) }}
              </button>
            </div>
          </template>
        </ui-popover>
      </div>
      <div v-if="isEditing" class="whitespace-nowrap px-2 pb-1 text-gray-100">
        <ui-toggle v-model="config.alwaysShow">{{
          t(":always_show")
        }}</ui-toggle>
      </div>
      <div v-else class="flex flex-col gap-1 px-1 pb-1">
        <div class="flex items-center gap-1 text-xs">
          <button
            type="button"
            class="whitespace-nowrap rounded border border-gray-700 bg-gray-800 px-2 py-1 text-gray-200 hover:bg-gray-700"
            :class="{ 'flex-1': stash.tabs.value.length > 0 }"
            :title="t('stash_check.snapshot_btn_title')"
            :disabled="stash.isSnapshotting.value"
            @click="stash.startSnapshot()"
          >
            <i class="fas fa-camera mr-1" />{{
              stash.isSnapshotting.value
                ? t("stash_check.snapshotting")
                : t("stash_check.snapshot_btn")
            }}
          </button>
          <button
            v-if="stash.tabs.value.length > 1"
            type="button"
            class="whitespace-nowrap rounded border border-gray-700 bg-gray-800 px-2 py-1 text-red-400 hover:bg-gray-700"
            @click="stash.clearAllTabs()"
          >
            {{ t("stash_check.clear_all") }}
          </button>
        </div>
        <div
          v-if="stash.tabs.value.length > 0"
          class="flex flex-col gap-1 text-xs"
        >
          <div
            v-for="tab in stash.tabs.value"
            :key="tab.id"
            class="flex items-center gap-1"
          >
            <button
              type="button"
              class="flex flex-1 items-center justify-between gap-2 whitespace-nowrap rounded border px-2 py-1 tabular-nums"
              :class="
                tab.isActiveOverlay
                  ? 'border-green-500 bg-green-900/60 text-green-200 hover:bg-green-900'
                  : 'border-gray-600 bg-gray-800 text-gray-100 hover:bg-gray-700'
              "
              :title="tabButtonTitle(tab)"
              @click="stash.toggleTabOverlay(tab.id)"
            >
              <span class="flex items-center gap-1.5">
                <i
                  v-if="tab.queueState === 'processing'"
                  class="fas fa-circle-notch fa-spin text-blue-300"
                />
                <i
                  v-else-if="tab.queueState === 'queued'"
                  class="fas fa-clock text-yellow-300"
                />
                <i v-else class="fas fa-check text-green-400" />
                <span>{{ tab.label }}</span>
                <span v-if="tab.isActiveOverlay" class="text-green-200">
                  {{ t("stash_check.hide") }}
                </span>
                <span
                  v-else-if="tab.queueState === 'queued'"
                  class="rounded bg-yellow-900/60 px-1 text-yellow-200"
                >
                  {{ t("stash_check.queued_badge") }}
                </span>
                <span v-else class="text-gray-400">
                  {{ t("stash_check.show_overlay_short") }}
                </span>
              </span>
              <span class="text-gray-300">
                {{ tab.doneCount }}/{{ tab.totalCount }} · {{ tab.hitCount }}
              </span>
            </button>
            <button
              type="button"
              class="rounded border border-gray-700 bg-gray-800 px-1.5 py-1 text-red-400 hover:bg-gray-700"
              :title="t('stash_check.clear_tab', [tab.label])"
              @click="stash.removeTab(tab.id)"
            >
              <i class="fas fa-times" />
            </button>
          </div>
        </div>
        <div
          v-if="stash.isProcessing.value"
          class="truncate px-0.5 text-xs text-blue-200"
        >
          {{ processingStatusLine }}
        </div>
        <textarea
          class="block resize-none rounded bg-gray-700 px-2 py-1.5"
          rows="1"
          spellcheck="false"
          :placeholder="t(':price_check')"
          @input="handleItemPaste"
        ></textarea>
      </div>
    </div>
  </widget>
</template>

<script lang="ts">
import { defineComponent, PropType, computed, inject } from "vue";
import UiToggle from "@/web/ui/UiToggle.vue";
import UiPopover from "@/web/ui/Popover.vue";
import {
  Widget as IWidget,
  WidgetManager,
  WidgetMenu,
  WidgetSpec,
} from "./interfaces";
import { registry } from "./widget-registry";
import { Host } from "@/web/background/IPC";
import Widget from "./Widget.vue";
import { useI18nNs } from "@/web/i18n";
import {
  useStashPriceCheck,
  type StashTabSummary,
} from "@/web/stash-check/stash-pricelist";

export default defineComponent({
  widget: {
    type: "menu",
    instances: "single",
    initInstance: (): WidgetMenu => {
      return {
        wmId: 0,
        wmType: "menu",
        wmTitle: "",
        wmWants: "show",
        wmZorder: 1,
        wmFlags: ["invisible-on-blur", "menu::skip"],
        anchor: {
          pos: "tl",
          x: 5,
          y: 5,
        },
        alwaysShow: false,
      };
    },
  } satisfies WidgetSpec,
  components: { Widget, UiToggle, UiPopover },
  props: {
    config: {
      type: Object as PropType<WidgetMenu>,
      required: true,
    },
  },
  setup(props) {
    const wm = inject<WidgetManager>("wm")!;
    const stash = useStashPriceCheck();
    stash.attachListeners();

    const widgets = computed(() => {
      return wm.widgets.value
        .filter(
          (widget) =>
            !widget.wmFlags.includes("menu::skip") &&
            (props.config.alwaysShow || widget.wmWants === "hide"),
        )
        .map((widget) => {
          const regexMatch = widget.wmTitle.match(
            /^(?:\{icon=(?<icon>[^}]+)\}\s*)?(?<title>.*)$/,
          );
          return {
            wmId: widget.wmId,
            wmWants: widget.wmWants,
            title:
              regexMatch?.groups!.title ||
              (!regexMatch?.groups!.icon ? `#${widget.wmId}` : undefined),
            icon: regexMatch?.groups!.icon,
          };
        });
    });

    const { t } = useI18nNs("widget_menu");

    const processingStatusLine = computed(() => {
      const base = stash.checkingName.value
        ? `Checking ${stash.checkingName.value}…`
        : stash.pausedReason.value || "Working…";
      if (stash.tabs.value.length > 1 && stash.processingTab.value) {
        const queuedSuffix =
          stash.queuedTabCount.value > 0
            ? ` (+${stash.queuedTabCount.value} queued)`
            : "";
        return `${stash.processingTab.value.label}: ${base}${queuedSuffix}`;
      }
      return base;
    });

    function tabButtonTitle(tab: StashTabSummary): string {
      const stateText =
        tab.queueState === "processing"
          ? "processing"
          : tab.queueState === "queued"
            ? "queued"
            : "done";
      const actionText = tab.isActiveOverlay ? "hide" : "show";
      return `${tab.label}: ${tab.hitCount} hits, ${tab.baseCount} bases (${stateText}) — click to ${actionText} overlay`;
    }

    return {
      t,
      stash,
      processingStatusLine,
      tabButtonTitle,
      widgets,
      instantiableWidgets: computed(() => {
        return registry.widgets
          .filter(({ widget }) => widget.instances === "multi")
          .map(({ widget }) => widget);
      }),
      createOfType(type: string) {
        wm.create(type);
      },
      toggle(widget: Pick<IWidget, "wmId" | "wmWants">) {
        if (widget.wmWants === "hide") {
          wm.show(widget.wmId);
        } else {
          wm.hide(widget.wmId);
        }
      },
      handleItemPaste(e: Event) {
        const target = e.target as HTMLInputElement;
        const inputRect = target.getBoundingClientRect();
        Host.selfDispatch({
          name: "MAIN->CLIENT::item-text",
          payload: {
            clipboard: target.value,
            position: {
              x: window.screenX + inputRect.x + inputRect.width / 2,
              y: window.screenY + inputRect.y + inputRect.height / 2,
            },
            focusOverlay: true,
            target: "price-check",
          },
        });
        target.value = "";
      },
    };
  },
});
</script>
