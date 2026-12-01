export interface SkinPageState {
  readonly docId: string;
  readonly page: number;
  readonly pages: number;
}

export interface SheetSnapshot {
  readonly raster: HTMLCanvasElement;
  readonly boxWidth: number;
  readonly boxHeight: number;
  readonly plane: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly stage: HTMLElement;
  readonly ready: Promise<void>;
}

export interface GlideTrack {
  readonly element: HTMLElement;
  readonly currentSelector: string;
  readonly separateMark?: boolean;
}

export interface SkinRuntime {
  readonly activeId: string;
  readonly reducedMotion: boolean;
  snapshotOf(sheet: HTMLElement): SheetSnapshot | undefined;
  glideTracks(): readonly GlideTrack[];
}

export interface SkinHooks {
  mount?(rt: SkinRuntime): void;
  unmount?(): void;
  onPageChange?(state: SkinPageState): void;
  onSheetMounted?(host: HTMLElement, prev: HTMLElement | undefined, next: HTMLElement): void;
  onLayoutTransition?(update: () => void, hosts: () => (HTMLElement | null)[]): boolean;
  onHighlightCommit?(range: Range, color: string): void;
  onSelectionCard?(open: boolean, rect?: DOMRect): void;
  onGlideTrackRegistered?(track: GlideTrack): void;
  onGlideTrackUnregistered?(element: HTMLElement): void;
  onTransitionTo?(next: SkinDefinition, apply: () => void, signal: AbortSignal): boolean;
}

export interface SkinDefinition {
  readonly id: string;
  readonly label: () => string;
  readonly hooks?: () => SkinHooks;
}
