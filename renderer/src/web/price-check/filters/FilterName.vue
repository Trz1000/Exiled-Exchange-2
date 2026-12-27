<template>
  <div class="filter-name">
    <button
      class="inline-flex min-w-0 items-center overflow-hidden rounded border px-2"
      :class="{
        'border-gray-500': showAsActive,
        'border-gray-900': !showAsActive,
      }"
      @click="toggleAccuracy"
    >
      <span class="truncate">{{ label }}</span>
      <span
        v-if="item.runeforged"
        class="ml-1.5 shrink-0 rounded bg-teal-900 px-1.5 text-xs text-teal-200"
      >
        {{ t(`item.${item.runeforged.toLowerCase()}`) }}
      </span>
      <span
        v-if="item.isMutated"
        class="ml-1.5 shrink-0 rounded bg-rose-900 px-1.5 text-xs text-yellow-100"
      >
        {{ t("item.mutated") }}
      </span>
      <span
        v-if="item.isRavenTouched"
        class="ml-1.5 shrink-0 rounded bg-purple-900 px-1.5 text-xs text-purple-100"
      >
        {{ t("item.raven_touched") }}
      </span>
    </button>
    <button v-if="filters.corrupted" class="px-2" @click="toggleCorrupted">
      <span v-if="!filters.corrupted.value" class="text-gray-600">{{
        t("item.not_corrupted")
      }}</span>
      <span v-else-if="filters.corrupted.twice" class="text-red-500">{{
        t("item.twice_corrupted")
      }}</span>
      <span v-else class="text-red-500">{{ t("item.corrupted") }}</span>
    </button>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType, computed } from "vue";
import { useI18n } from "vue-i18n";
import { ItemRarity, type ParsedItem } from "@/parser";
import type { ItemFilters } from "./interfaces";
import { CATEGORY_TO_TRADE_ID } from "../trade/pathofexile-trade";

export default defineComponent({
  name: "FilterName",
  props: {
    filters: {
      type: Object as PropType<ItemFilters>,
      required: true,
    },
    item: {
      type: Object as PropType<ParsedItem>,
      required: true,
    },
  },
  setup(props) {
    const { t } = useI18n();

    const label = computed(() => {
      const { filters } = props;
      const activeSearch =
        filters.searchRelaxed && !filters.searchRelaxed.disabled
          ? filters.searchRelaxed
          : filters.searchExact;

      if (activeSearch.name) {
        return activeSearch.name;
      }
      if (activeSearch.baseType) {
        return activeSearch.baseType;
      }
      if (activeSearch.category) {
        const tradeId = CATEGORY_TO_TRADE_ID.get(activeSearch.category)!;
        return t("item_category.prop", [
          t(`item_category.${tradeId.replace(".", "_")}`),
        ]);
      }

      return "??? Report if you see this text";
    });

    const showAsActive = computed(() => {
      const { filters } = props;
      return filters.searchRelaxed?.disabled;
    });

    function toggleAccuracy() {
      const { filters } = props;
      if (filters.searchRelaxed) {
        filters.searchRelaxed.disabled = !filters.searchRelaxed.disabled;
        if (filters.runeforged && props.item.rarity !== ItemRarity.Unique) {
          filters.runeforged.disabled = !filters.searchRelaxed.disabled;
        }
      }
    }

    function toggleCorrupted() {
      const { filters } = props;
      if (filters.corrupted) {
        filters.corrupted.value = !filters.corrupted.value;
      }
    }

    return {
      t,
      label,
      showAsActive,
      toggleAccuracy,
      toggleCorrupted,
    };
  },
});
</script>

<style lang="postcss">
.filter-name {
  @apply mb-2 rounded bg-gray-900;
  line-height: 1.25rem;
  display: flex;
  justify-content: space-between;
  white-space: nowrap;
}
</style>
