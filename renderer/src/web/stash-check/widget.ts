import type { StashGridRegion } from "@ipc/types";
import type { Widget } from "../overlay/widgets";

export interface StashPriceCheckWidget extends Widget {
  minPriceThresholdChaos: number;
  gridMode: "auto" | "12" | "24";
  paceSeconds: number;
  showBelowThreshold: boolean;
  showCompletionToast: boolean;
  snapshotKey: string | null;
  toggleOverlayKey: string | null;
  hoverDelayMs: number;
  customRegion: StashGridRegion | null;
}

export function createDefaultStashCheckWidget(): StashPriceCheckWidget {
  return {
    wmId: 0,
    wmType: "stash-price-check",
    wmTitle: "{icon=fa-boxes}",
    wmWants: "hide",
    wmZorder: null,
    wmFlags: ["menu::skip"],
    minPriceThresholdChaos: 5,
    gridMode: "auto",
    paceSeconds: 14,
    showBelowThreshold: false,
    showCompletionToast: true,
    snapshotKey: null,
    toggleOverlayKey: null,
    hoverDelayMs: 38,
    customRegion: null,
  };
}
