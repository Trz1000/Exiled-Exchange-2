import type { ExpeditionCaptureRegion } from "@ipc/types";
import type { Widget } from "../overlay/widgets";

export interface ExpeditionOverlayWidget extends Widget {
  enabled: boolean;
  mode: "auto" | "hotkey";
  pollIntervalMs: number;
  toggleKey: string | null;
  scanKey: string | null;
  showItemNames: boolean;
  showRuneIndicators: boolean;
  runeFilter: "all" | "notable";
  showRerollAdvisor: boolean;
  rerollThresholdChaos: number | null;
  showStatusPill: boolean;
  customRegion: ExpeditionCaptureRegion | null;
}

export function createDefaultExpeditionWidget(): ExpeditionOverlayWidget {
  return {
    wmId: 0,
    wmType: "expedition-overlay",
    wmTitle: "{icon=fa-compass}",
    wmWants: "hide",
    wmZorder: null,
    wmFlags: [],
    enabled: false,
    mode: "auto",
    pollIntervalMs: 350,
    toggleKey: null,
    scanKey: null,
    showItemNames: false,
    showRuneIndicators: true,
    runeFilter: "all",
    showRerollAdvisor: true,
    rerollThresholdChaos: null,
    showStatusPill: true,
    customRegion: null,
  };
}
