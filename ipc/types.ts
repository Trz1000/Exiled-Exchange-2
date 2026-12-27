export interface ExpeditionCaptureRegion {
  /** Normalized 0..1 coordinates relative to the game client area */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExpeditionHostConfig {
  enabled: boolean;
  mode: "auto" | "hotkey";
  pollIntervalMs: number;
  customRegion: ExpeditionCaptureRegion | null;
}

export interface StashGridRegion {
  /** Normalized 0..1 coordinates relative to the game client area */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StashCheckHostConfig {
  gridMode: "auto" | "12" | "24";
  hoverDelayMs: number;
  customRegion: StashGridRegion | null;
}

export interface StashSnapshotItem {
  col: number;
  row: number;
  clipboard: string;
}

export interface StashSnapshotProgress {
  phase: "detecting" | "scanning";
  scanned: number;
  total: number;
  found: number;
}

export interface StashSnapshotResult {
  cancelled: boolean;
  gridSize: 12 | 24;
  region: StashGridRegion;
  items: StashSnapshotItem[];
  elapsedMs: number;
  error?: string;
}

export interface ExpeditionOcrRow {
  text: string;
  /** Normalized 0..1 coordinates relative to game client bounds */
  y: number;
  height: number;
  /** Exact normalized vertical center (0..1) locked to the OCR reward text row */
  centerY: number;
  rowTop: number;
  rowHeight: number;
  textXLeft: number;
  xRight: number;
  /** 0-based rune tile indices with a detected gilded succession cage */
  gildedIndices: number[];
  /** Number of rune tiles detected visually on this row (0 when geometric slot mapping is used directly) */
  detectedTileCount: number;
}

export interface ExpeditionScanResult {
  panelOpen: boolean;
  manual: boolean;
  /** True while OCR is actively running (hide stale cards and show spinner) */
  scanning?: boolean;
  /** Normalized 0..1 right edge of the parchment panel */
  panelRightX: number;
  /** Normalized 0..1 vertical center for the header/advisor banner above Row 1 */
  headerCenterY: number;
  /** Normalized 0..1 row-to-row pitch for placing header banner cleanly above Row 1 */
  rowPitch: number;
  rows: ExpeditionOcrRow[];
  elapsedMs: number;
  error?: string;
}

export interface HostConfig {
  shortcuts: ShortcutAction[];
  restoreClipboard: boolean;
  clientLog: string | null;
  gameConfig: string | null;
  stashScroll: boolean;
  overlayKey: string;
  logKeys: boolean;
  windowTitle: string;
  language: string;
  readClientLog: boolean;
  libraryAlpha: boolean;
  libraryOutputPath: string | null;
  initialDelay: number;
  hideOverlayOnBlur: boolean;
  expedition?: ExpeditionHostConfig;
  stashCheck?: StashCheckHostConfig;
}

export interface ShortcutAction {
  shortcut: string;
  keepModKeys?: true;
  action:
    | {
        type: "copy-item";
        focusOverlay?: boolean;
        target: string;
      }
    | {
        type: "ocr-text";
        target: "heist-gems";
      }
    | {
        type: "trigger-event";
        target: string;
      }
    | {
        type: "stash-search";
        text: string;
      }
    | {
        type: "toggle-overlay";
      }
    | {
        type: "paste-in-chat";
        text: string;
        send: boolean;
      }
    | {
        type: "test-only";
      };
}

export type UpdateInfo =
  | {
      state: "initial" | "checking-for-update";
    }
  | {
      state: "update-available";
      version: string;
      noDownloadReason: "not-supported" | "disabled-by-flag" | null;
    }
  | {
      state: "update-downloaded";
      version: string;
    }
  | {
      state: "update-not-available" | "error";
      checkedAt: number;
    };

export interface HostState {
  contents: string | null;
  version: string;
  updater: UpdateInfo;
}

export type IpcEvent =
  // events that have meaning only in Overlay mode:
  | IpcOverlayAttached
  | IpcFocusChange
  | IpcVisibility
  | IpcFocusGame
  | IpcOverlayRenderState
  | IpcHideExclusiveWidget
  | IpcTrackArea
  // events used by any type of Client:
  | IpcSaveConfig
  | IpcUpdaterState
  | IpcGameLog
  | IpcClientIsActive
  | IpcLogEntry
  | IpcHostConfig
  | IpcWidgetAction
  | IpcItemText
  | IpcOcrText
  | IpcConfigChanged
  | IpcUserAction
  | IpcWriteToFile
  | IpcReparseLog
  | IpcExpeditionScan
  | IpcExpeditionResult
  | IpcStashSnapshot
  | IpcStashSnapshotProgress
  | IpcStashSnapshotResult;

export type IpcEventPayload<
  Name extends IpcEvent["name"],
  T extends IpcEvent = IpcEvent,
> = T extends { name: Name; payload: infer P } ? P : never;

type IpcOverlayAttached = Event<"MAIN->OVERLAY::overlay-attached">;

type IpcFocusChange = Event<
  "MAIN->OVERLAY::focus-change",
  {
    game: boolean;
    overlay: boolean;
    usingHotkey: boolean;
  }
>;

type IpcVisibility = Event<
  "MAIN->OVERLAY::visibility",
  {
    isVisible: boolean;
  }
>;

type IpcFocusGame = Event<"OVERLAY->MAIN::focus-game">;

type IpcOverlayRenderState = Event<
  "OVERLAY->MAIN::render-state",
  {
    shouldShow: boolean;
  }
>;

type IpcHideExclusiveWidget = Event<"MAIN->OVERLAY::hide-exclusive-widget">;

type IpcTrackArea = Event<
  "OVERLAY->MAIN::track-area",
  {
    holdKey: string;
    closeThreshold: number;
    from: { x: number; y: number };
    area: { x: number; y: number; width: number; height: number };
    dpr: number;
  }
>;

type IpcHostConfig = Event<"CLIENT->MAIN::update-host-config", HostConfig>;

type IpcClientIsActive = Event<
  "CLIENT->MAIN::used-recently",
  {
    isOverlay: boolean;
  }
>;

type IpcSaveConfig = Event<
  "CLIENT->MAIN::save-config",
  {
    contents: string;
    isTemporary: boolean;
  }
>;

type IpcConfigChanged = Event<
  "MAIN->CLIENT::config-changed",
  {
    contents: string;
  }
>;

type IpcLogEntry = Event<
  "MAIN->CLIENT::log-entry",
  {
    message: string;
  }
>;

type IpcWidgetAction = Event<
  "MAIN->CLIENT::widget-action",
  {
    target: string;
  }
>;

type IpcItemText = Event<
  "MAIN->CLIENT::item-text",
  {
    target: string;
    clipboard: string;
    item?: unknown;
    position: { x: number; y: number };
    focusOverlay: boolean;
  }
>;

type IpcOcrText = Event<
  "MAIN->CLIENT::ocr-text",
  {
    target: string;
    pressTime: number;
    ocrTime: number;
    paragraphs: string[];
  }
>;

type IpcGameLog = Event<
  "MAIN->CLIENT::game-log",
  {
    lines: string[];
  }
>;

type IpcReparseLog = Event<"CLIENT->MAIN::re-parse-log">;

type IpcExpeditionScan = Event<
  "CLIENT->MAIN::expedition-scan",
  {
    action: "scan" | "clear";
  }
>;

type IpcExpeditionResult = Event<
  "MAIN->OVERLAY::expedition-result",
  ExpeditionScanResult
>;

type IpcStashSnapshot = Event<
  "CLIENT->MAIN::stash-snapshot",
  {
    action: "snapshot" | "cancel";
  }
>;

type IpcStashSnapshotProgress = Event<
  "MAIN->OVERLAY::stash-snapshot-progress",
  StashSnapshotProgress
>;

type IpcStashSnapshotResult = Event<
  "MAIN->OVERLAY::stash-snapshot-result",
  StashSnapshotResult
>;

type IpcUpdaterState = Event<"MAIN->CLIENT::updater-state", UpdateInfo>;

// Hotkeyable actions are defined in `ShortcutAction`.
// Actions below are triggered by user interaction with the UI.
type IpcUserAction = Event<
  "CLIENT->MAIN::user-action",
  | {
      action: "check-for-update" | "update-and-restart" | "quit";
    }
  | {
      action: "stash-search";
      text: string;
    }
>;

type IpcWriteToFile = Event<
  "CLIENT->MAIN::write-data",
  | {
      action: "log-item";
      text: string;
    }
  | {
      action: "session";
      start: boolean;
      name?: string;
      header?: string;
    }
  | {
      action: "client-log-event";
      data: ClientLogEvent;
      close: boolean;
    }
>;

export type ClientLogEvent =
  | GeneralLogEvent
  | LoadZoneEvent
  | LevelUpEvent
  | GameVersionEvent
  | AltTabEvent
  | NpcEvent
  | PlayerDeathEvent
  | PassiveTreeEvent
  | PermanentBonusEvent
  | SkillPointEvent
  | MapNavEvent
  | AfkEvent;

type BaseLogEvent = {
  ts: number;
  ms: number;
};

export type GeneralLogEvent = BaseLogEvent & {
  type: "log" | "game-start" | "login";
};

export type LoadZoneEvent = BaseLogEvent & {
  type: "load-zone";
  zone: string;
  areaLevel: number;
  seed: number;
};

export type LevelUpEvent = BaseLogEvent & {
  type: "level-up";
  charName: string;
  charClass: string;
  level: number;
};

export type GameVersionEvent = BaseLogEvent & {
  type: "game-version";
  version: string;
};

export type AltTabEvent = BaseLogEvent & {
  type: "alt-tab";
  gameFocused: boolean;
};

export type NpcEvent = BaseLogEvent & {
  type: "npc";
  npcName: string;
  message: string;
};

export type PlayerDeathEvent = BaseLogEvent & {
  type: "player-death";
  charName: string;
};

export type PassiveTreeEvent = BaseLogEvent & {
  type: "passive-tree";
  allocate: boolean;
  nodeId: string;
  nodeName: string;
};

export type PermanentBonusEvent = BaseLogEvent & {
  type: "permanent-bonus";
  permanentBonus: string;
  charName: string;
};

export type SkillPointEvent = BaseLogEvent & {
  type: "skill-point";
  points: number;
  pointType:
    | "passive"
    | "weapon-set"
    | "atlas"
    // all atlas sub trees
    | "map-boss"
    | "arbiter-boss"
    | "abyss"
    | "ritual"
    | "delirium"
    | "expedition"
    | "breach";
};

export type MapNavEvent = BaseLogEvent & {
  type: "map-nav";
  mapName: string;
};

export type AfkEvent = BaseLogEvent & {
  type: "afk";
  isAfk: boolean;
};

interface Event<TName extends string, TPayload = undefined> {
  name: TName;
  payload: TPayload;
}
