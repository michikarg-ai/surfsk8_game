import { ManeuverEvent, SurfskateController, TruckFeelPreset } from '../physics/SurfskateController';
import { AspectMode, CameraStyle } from '../camera/SurfCamera';
import { AtmosphereMode } from '../world/ImGefildeScene';
import { SessionSummaryData, SkaterRankInfo, SurfMission } from '../progression/SurfProgression';
import {
  fetchLeaderboard,
  getPlayerName,
  isLeaderboardParkId,
  LeaderboardEntry,
  LeaderboardPark,
  setPlayerName,
  submitScore,
  ValidLeaderboardPark,
} from '../services/LeaderboardService';
import { formatNum, onLangChange, t, TranslationKey } from '../i18n/i18n';
import type { CrewNpcId } from '../world/ParkCrewEncounters';
import type { TacoQuestHUDState } from '../world/PacificTacoChefQuest';

export type DriveControlMode = 'arrows' | 'wasd';
export type TrickBannerCategory = 'trick' | 'hype' | 'pump';

interface QueuedTrickBanner {
  text: string;
  perfect: boolean;
  category: TrickBannerCategory;
}

export interface HUDCallbacks {
  onToggleAspect: () => void;
  onToggleAtmosphere: () => void;
  onCycleCamera: () => void;
  onCycleTruckFeel: () => void;
  onToggleAutoFlow: () => void;
  onResetSession: () => void;
  onToggleMusic: () => void;
  onCycleQuality?: () => void;
  onToggleControlMode?: () => void;
  onToggleTouchControls?: () => void;
  onToggleFullscreen?: () => void;
}

export class SurfHUD {
  public totalScore = 0;
  public bestCombo = 0;
  public activeComboBase = 0;
  public comboMultiplier = 0;
  public comboManeuvers: string[] = [];
  public comboTimeout = 0;
  private readonly comboMaxHold = 4.2;

  public sessionTimeRemaining = 120.0; // 2-minute THPS session timer
  public sessionTimerPaused = false;
  public tutorialActive = false;
  public firstRunDrillActive = false;
  public sessionEnded = false;
  public endlessMode = false;
  public isOvertime = false;
  public onSessionComplete?: () => void;

  private scoreEl: HTMLElement;
  private bestComboEl: HTMLElement;
  private pretzelCountEl: HTMLElement | null = null;
  private pretzelBlockEl: HTMLElement | null = null;
  private pretzelLabelEl: HTMLElement | null = null;
  private summaryPretzelsLabelEl: HTMLElement | null = null;
  private collectibleTheme: 'pretzel' | 'taco' | 'tape' | 'fin' = 'pretzel';
  private lastCollectedCount = 0;
  private lastTotalCount = 5;
  private timerEl: HTMLElement;
  private sessionBlockEl: HTMLElement | null = null;
  private sessionLabelEl: HTMLElement | null = null;
  private speedEl: HTMLElement;
  private speedoEl: HTMLElement;
  private pumpSurgeTagEl: HTMLElement | null = null;
  private pumpPulseTimeout: number | null = null;
  private wallCueEl: HTMLElement | null = null;
  private contextTrickEl: HTMLElement | null = null;
  private dockEl: HTMLElement;
  private static readonly SPEEDO_MAX_KMH = 40;
  private flowCardEl: HTMLElement | null = null;
  private flowTitleEl: HTMLElement | null = null;
  private flowFillEl: HTMLElement;
  private flowTrackEl: HTMLElement;
  private flowSegEls: HTMLElement[];
  private flowPctEl: HTMLElement;
  private pumpBadgeEl: HTMLElement;
  private comboContainerEl: HTMLElement;
  private comboPointsEl: HTMLElement;
  private comboStringEl: HTMLElement;
  private comboTimerBarEl: HTMLElement;
  private truckDialFrontEl: HTMLElement;
  private leanReadoutEl: HTMLElement;

  private topLeftStackEl: HTMLElement | null = null;
  private hudBottomEl: HTMLElement | null = null;
  private bottomLeftClusterEl: HTMLElement | null = null;
  private lastTouchLayoutActive: boolean | null = null;
  private touchBodyObserver: MutationObserver | null = null;

  // Progression, Hot-Spot & Summary Modal elements
  private hotSpotPillEl: HTMLElement | null = null;
  private hotSpotPillTextEl: HTMLElement | null = null;
  private hudRankLabelEl: HTMLElement | null = null;
  private hudMissionsListEl: HTMLElement | null = null;
  private dockRankTitleEl: HTMLElement | null = null;
  private dockMissionsListEl: HTMLElement | null = null;
  private missionToastEl: HTMLElement | null = null;
  private missionToastTimeout: number | null = null;

  // Crew Encounters (Issue #37) & After Hours Wanted (Issue #38) HUD elements
  private crewInteractBtnEl: HTMLButtonElement | null = null;
  private crewInteractTextEl: HTMLElement | null = null;
  private crewDialogueEl: HTMLElement | null = null;
  private crewDialogueSpeakerEl: HTMLElement | null = null;
  private crewDialogueTextEl: HTMLElement | null = null;
  private crewDialogueTimeout: number | null = null;
  private isCrewDialogueVisible = false;
  private crewQuestPillEl: HTMLElement | null = null;
  private crewQuestPillTextEl: HTMLElement | null = null;
  private wantedBarEl: HTMLElement | null = null;
  private wantedStarsEl: HTMLElement | null = null;
  private wantedOutlawEl: HTMLElement | null = null;
  private wantedBustedWrapEl: HTMLElement | null = null;
  // Issue #99: Pacifica Taco Truck "Chef's Special" live quest HUD
  private tacoQuestCardEl: HTMLElement | null = null;
  private tacoQuestTitleEl: HTMLElement | null = null;
  private tacoQuestTimerEl: HTMLElement | null = null;
  private tacoQuestSubtitleEl: HTMLElement | null = null;
  private tacoQuestListEl: HTMLElement | null = null;
  private chefBriefingEl: HTMLElement | null = null;
  private chefBriefingSpeakerEl: HTMLElement | null = null;
  private chefBriefingOrderEl: HTMLElement | null = null;
  private chefBriefingTextEl: HTMLElement | null = null;
  private chefBriefingTimerNoteEl: HTMLElement | null = null;
  private chefBriefingBtnEl: HTMLButtonElement | null = null;
  private onChefBriefingAcceptCallback: (() => void) | null = null;
  private lastChefBriefingKey = '';
  private lastTacoQuestKey = 'hidden';
  private wantedBustedFillEl: HTMLElement | null = null;
  private lastCrewInteract?: { canInteract: boolean; npcId: CrewNpcId; isTouch: boolean };
  private lastWantedOutlawVisible = false;
  private landingOverlayEl: HTMLElement | null = null;
  private wantedOutlawSpanEl: HTMLElement | null = null;

  // Per-frame dirty-check caches to eliminate redundant DOM writes / layout reflows
  private lastComboBarScale = -1;
  private lastTimerText = '';
  private lastTimerUrgent = false;
  private lastTimerOvertime = false;
  private lastSessionBlockOvertime = false;
  private lastSessionBlockZen = false;
  private lastSessionLabelText = '';
  private lastSpeedRounded = -1;
  private lastSpeedRedline = false;
  private lastFlowPct = -1;
  private lastFlowSpecialReady = false;
  private lastFlowSurfZone = false;
  private lastFlowTitleText = '';
  private lastFlowActiveSegs = -1;
  private lastPumpBadgeClass = 'pump-badge neutral';
  private lastPumpBadgeText = '';
  private lastTruckYawDeg = Number.NaN;
  private lastLeanDegAbs = -1;
  private lastSnapHintClass = '';
  private lastSnapHintText = '';
  private lastWallCueClass = 'hud-action-pill';
  private lastWallCueText = '';
  private lastContextTrickClass = 'hud-action-pill';
  private lastContextTrickText = '';
  private lastCoachHintClass = '';
  private lastCoachHintText = '';
  private lastCoachRawKey = '';
  private lastCoachFormattedHint = '';

  // Single-channel recommendation/hint arbiter state (Issue #49)
  private activeHintChannel: 'none' | 'wall' | 'context' | 'snap' | 'coach' = 'none';
  private activeHintPriority = 0;
  private activeHintDwell = 0;
  private activeHintAge = 0;
  private activeHintIsFail = false;
  private activeHintText = '';
  private activeHintClass = '';
  private hintBreathingCooldown = 0;
  private failHintCooldown = 0;
  private lastHotSpotKey = '';
  private lastCrewInteractKey = '';
  private lastCrewQuestKey = '';
  private lastWantedKey = '';
  private lastWantedBustedWidth = '';
  private lastMissionsSignature = '';
  private lastFpsShown = -1;
  private summaryModalEl: HTMLElement | null = null;
  private summaryRetryCallback: (() => void) | null = null;
  private summaryGarageCallback: (() => void) | null = null;
  private summaryOpenLeaderboardCallback: ((park: LeaderboardPark) => void) | null = null;
  private summaryCurrentScore = 0;
  private summaryCurrentParkId: ValidLeaderboardPark = 'im_gefilde';
  private summaryLbToken = 0;
  private summaryPlayerInputEl: HTMLInputElement | null = null;
  private summarySubmitBtnEl: HTMLButtonElement | null = null;
  private summaryLbStatusEl: HTMLElement | null = null;
  private summaryLbListEl: HTMLElement | null = null;
  private summaryLbFullBtnEl: HTMLButtonElement | null = null;

  public controlMode: DriveControlMode = 'arrows';
  private btnControlsEl: HTMLButtonElement | null = null;
  private tricksListEl: HTMLElement | null = null;
  private ridingListEl: HTMLElement | null = null;

  private btnAspectEl: HTMLButtonElement;
  private btnAtmosphereEl: HTMLButtonElement | null = null;
  private btnCameraEl: HTMLButtonElement;
  private btnTruckFeelEl: HTMLButtonElement;
  private btnAutoFlowEl: HTMLButtonElement;
  private btnMusicEl: HTMLButtonElement | null = null;
  private btnQualityEl: HTMLButtonElement | null = null;
  private btnFpsEl: HTMLButtonElement | null = null;
  private btnTouchEl: HTMLButtonElement | null = null;
  private btnFullscreenEl: HTMLButtonElement | null = null;
  private btnHudFullscreenEl: HTMLButtonElement | null = null;

  // SNAP / trick banner & FIFO callout queue
  private static readonly TRICK_BANNER_DURATION_MS = 2850;
  private static readonly BAIL_BANNER_DURATION_MS = 2400;
  private static readonly TRICK_BANNER_MIN_DWELL_MS = 1850;
  private static readonly TRICK_BANNER_MAX_QUEUE = 3;
  private static readonly PUMP_BADGE_HOLD_SEC = 2.5;
  private static readonly SCORE_FLASH_SCALE_MS = 320;
  private static readonly SCORE_FLASH_COLOR_MS = 2450;

  private snapBannerEl: HTMLDivElement;
  private snapHintEl: HTMLDivElement;
  private coachHintEl: HTMLDivElement;
  private snapBannerAnimation: Animation | null = null;
  private trickBannerQueue: QueuedTrickBanner[] = [];
  private activeBannerStartMs = 0;
  private activeBannerCategory: 'none' | TrickBannerCategory | 'bail' = 'none';
  private activeBannerText = '';
  private bannerQueueTimer: number | null = null;
  private pumpBadgeHoldTimer = 0;
  private scoreScaleTimeout: number | null = null;
  private scoreColorTimeout: number | null = null;
  private comboSpecialFlashTimeout: number | null = null;
  private flowLineHint: string | null = null;

  // Cached state for live language switching
  private lastBtnState?: {
    aspect: AspectMode;
    atmosphere: AtmosphereMode;
    cameraStyle: CameraStyle;
    truckPreset: TruckFeelPreset;
    autoFlow: boolean;
    musicActive: boolean;
    trackLabel: string;
  };
  private lastQualityState?: {
    preset: 'auto' | 'high' | 'medium' | 'low';
    effective: 'high' | 'medium' | 'low';
  };
  private lastTouchEnabled?: boolean;
  private lastIsFullscreen?: boolean;
  private lastMissionsState?: { rank: SkaterRankInfo; missions: SurfMission[] };

  constructor(private callbacks: HUDCallbacks) {
    this.injectSnapStyles();
    const frame = document.getElementById('viewport-frame') ?? document.body;
    this.snapBannerEl = document.createElement('div');
    this.snapBannerEl.id = 'hud-snap-banner';
    frame.appendChild(this.snapBannerEl);
    this.snapHintEl = document.createElement('div');
    this.snapHintEl.id = 'hud-snap-hint';
    frame.appendChild(this.snapHintEl);
    this.coachHintEl = document.createElement('div');
    this.coachHintEl.id = 'hud-coach-hint';
    frame.appendChild(this.coachHintEl);
    this.scoreEl = document.getElementById('hud-score')!;
    this.bestComboEl = document.getElementById('hud-best-combo')!;
    this.pretzelCountEl = document.getElementById('hud-pretzel-count');
    this.pretzelBlockEl = document.getElementById('hud-pretzel-block');
    this.pretzelLabelEl = document.getElementById('hud-pretzel-label');
    this.summaryPretzelsLabelEl = document.getElementById('summary-pretzels-label');
    this.timerEl = document.getElementById('hud-timer')!;
    this.sessionBlockEl = document.getElementById('hud-session-block');
    this.sessionLabelEl = document.getElementById('hud-session-label');
    this.speedEl = document.getElementById('hud-speed')!;
    this.speedoEl = document.getElementById('hud-speedo')!;
    this.pumpSurgeTagEl = document.getElementById('hud-pump-surge-tag');
    this.wallCueEl = document.getElementById('hud-wall-cue');
    this.contextTrickEl = document.getElementById('hud-context-trick');
    this.flowCardEl = document.getElementById('hud-flow-card');
    this.flowTitleEl = document.getElementById('hud-flow-title');
    this.hotSpotPillEl = document.getElementById('hud-hotspot-pill');
    this.hotSpotPillTextEl = document.getElementById('hud-hotspot-pill-text');
    this.hudRankLabelEl = document.getElementById('hud-rank-label');
    this.hudMissionsListEl = document.getElementById('hud-missions-list');
    this.dockRankTitleEl = document.getElementById('dock-rank-title');
    this.dockMissionsListEl = document.getElementById('dock-missions-list');
    this.missionToastEl = document.getElementById('hud-mission-toast');
    this.crewInteractBtnEl = document.getElementById('hud-crew-interact') as HTMLButtonElement | null;
    this.crewInteractTextEl = document.getElementById('hud-crew-interact-text');
    this.crewDialogueEl = document.getElementById('hud-crew-dialogue');
    this.crewDialogueSpeakerEl = document.getElementById('hud-crew-dialogue-speaker');
    this.crewDialogueTextEl = document.getElementById('hud-crew-dialogue-text');
    this.crewQuestPillEl = document.getElementById('hud-crew-quest-pill');
    this.crewQuestPillTextEl = document.getElementById('hud-crew-quest-pill-text');
    this.wantedBarEl = document.getElementById('hud-wanted-bar');
    this.wantedStarsEl = document.getElementById('hud-wanted-stars');
    this.wantedOutlawEl = document.getElementById('hud-wanted-outlaw');
    this.wantedOutlawSpanEl = this.wantedOutlawEl?.querySelector('span') ?? null;
    this.landingOverlayEl = document.getElementById('landing-overlay');
    this.wantedBustedWrapEl = document.getElementById('hud-wanted-busted-wrap');
    this.wantedBustedFillEl = document.getElementById('hud-wanted-busted-fill');
    this.tacoQuestCardEl = document.getElementById('hud-taco-quest-card');
    this.tacoQuestTitleEl = document.getElementById('hud-taco-quest-title');
    this.tacoQuestTimerEl = document.getElementById('hud-taco-quest-timer');
    this.tacoQuestSubtitleEl = document.getElementById('hud-taco-quest-subtitle');
    this.tacoQuestListEl = document.getElementById('hud-taco-quest-list');
    this.chefBriefingEl = document.getElementById('hud-chef-briefing');
    this.chefBriefingSpeakerEl = document.getElementById('hud-chef-briefing-speaker');
    this.chefBriefingOrderEl = document.getElementById('hud-chef-briefing-order');
    this.chefBriefingTextEl = document.getElementById('hud-chef-briefing-text');
    this.chefBriefingTimerNoteEl = document.getElementById('hud-chef-briefing-timer-note');
    this.chefBriefingBtnEl = document.getElementById('hud-chef-briefing-btn') as HTMLButtonElement | null;
    if (this.chefBriefingBtnEl) {
      this.chefBriefingBtnEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.onChefBriefingAcceptCallback?.();
      });
    }
    this.summaryModalEl = document.getElementById('session-summary-modal');
    this.summaryPlayerInputEl = document.getElementById('summary-player-name') as HTMLInputElement | null;
    this.summarySubmitBtnEl = document.getElementById('summary-submit-score') as HTMLButtonElement | null;
    this.summaryLbStatusEl = document.getElementById('summary-lb-status');
    this.summaryLbListEl = document.getElementById('summary-lb-list');
    this.summaryLbFullBtnEl = document.getElementById('summary-lb-open-full') as HTMLButtonElement | null;

    if (this.summaryPlayerInputEl) {
      this.summaryPlayerInputEl.value = getPlayerName();
      this.summaryPlayerInputEl.addEventListener('blur', () => {
        if (this.summaryPlayerInputEl) {
          this.summaryPlayerInputEl.value = setPlayerName(this.summaryPlayerInputEl.value);
        }
      });
      this.summaryPlayerInputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          void this.handleSummaryScoreSubmit();
        }
      });
    }
    if (this.summarySubmitBtnEl) {
      this.summarySubmitBtnEl.addEventListener('click', (e) => {
        e.stopPropagation();
        void this.handleSummaryScoreSubmit();
      });
    }
    if (this.summaryLbFullBtnEl) {
      this.summaryLbFullBtnEl.addEventListener('click', (e) => {
        e.stopPropagation();
        this.summaryOpenLeaderboardCallback?.(this.summaryCurrentParkId);
      });
    }

    const btnRetry = document.getElementById('summary-btn-retry');
    const btnGarage = document.getElementById('summary-btn-garage');
    if (btnRetry) {
      btnRetry.addEventListener('click', (e) => {
        e.stopPropagation();
        const cb = this.summaryRetryCallback;
        this.closeSessionSummary();
        cb?.();
      });
    }
    if (btnGarage) {
      btnGarage.addEventListener('click', (e) => {
        e.stopPropagation();
        const cb = this.summaryGarageCallback;
        this.closeSessionSummary();
        cb?.();
      });
    }

    // Foldable tricks & options dock (bottom-right): folded by default, state remembered across reloads
    this.dockEl = document.getElementById('hud-dock')!;
    this.setDockOpen(false);
    const dockToggleBtn = document.getElementById('dock-toggle')!;
    dockToggleBtn.addEventListener('click', () => {
      this.toggleDock();
      dockToggleBtn.blur();
    });
    window.addEventListener('keydown', (e) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || activeEl?.isContentEditable) {
        return;
      }
      if (e.code === 'KeyH') this.toggleDock();
    });
    this.flowFillEl = document.getElementById('hud-flow-fill')!;
    this.flowTrackEl = document.getElementById('hud-flow-track')!;
    this.flowSegEls = Array.from(this.flowTrackEl.querySelectorAll<HTMLElement>('.flow-seg'));
    this.flowPctEl = document.getElementById('hud-flow-pct')!;
    this.pumpBadgeEl = document.getElementById('hud-pump-badge')!;
    this.comboContainerEl = document.getElementById('hud-combo-box')!;
    this.comboPointsEl = document.getElementById('hud-combo-points')!;
    this.comboStringEl = document.getElementById('hud-combo-string')!;
    this.comboTimerBarEl = document.getElementById('hud-combo-bar')!;
    this.comboTimerBarEl.style.transformOrigin = 'left center';
    this.truckDialFrontEl = document.getElementById('hud-truck-front')!;
    this.leanReadoutEl = document.getElementById('hud-lean-deg')!;

    this.tricksListEl = document.getElementById('dock-tricks-list');
    this.ridingListEl = document.getElementById('dock-riding-list');
    this.btnControlsEl = document.getElementById('btn-controls') as HTMLButtonElement | null;
    this.btnAspectEl = document.getElementById('btn-aspect') as HTMLButtonElement;
    this.btnAtmosphereEl = document.getElementById('btn-atmosphere') as HTMLButtonElement | null;
    this.btnCameraEl = document.getElementById('btn-camera') as HTMLButtonElement;
    this.btnTruckFeelEl = document.getElementById('btn-truckfeel') as HTMLButtonElement;
    this.btnAutoFlowEl = document.getElementById('btn-autoflow') as HTMLButtonElement;
    this.btnMusicEl = document.getElementById('btn-music') as HTMLButtonElement | null;
    this.btnQualityEl = document.getElementById('btn-quality') as HTMLButtonElement | null;
    this.btnFpsEl = document.getElementById('btn-fps') as HTMLButtonElement | null;
    this.btnTouchEl = document.getElementById('btn-touch') as HTMLButtonElement | null;
    this.btnFullscreenEl = document.getElementById('btn-fullscreen') as HTMLButtonElement | null;
    this.btnHudFullscreenEl = document.getElementById('btn-hud-fullscreen') as HTMLButtonElement | null;
    const btnResetEl = document.getElementById('btn-reset') as HTMLButtonElement;

    const bindHudBtn = (btn: HTMLButtonElement | null, action: (() => void) | undefined) => {
      if (!btn || !action) return;
      btn.addEventListener('click', () => {
        action();
        btn.blur();
      });
    };

    bindHudBtn(this.btnControlsEl, () => this.callbacks.onToggleControlMode?.());
    bindHudBtn(this.btnTouchEl, () => this.callbacks.onToggleTouchControls?.());
    bindHudBtn(this.btnFullscreenEl, () => this.callbacks.onToggleFullscreen?.());
    bindHudBtn(this.btnHudFullscreenEl, () => this.callbacks.onToggleFullscreen?.());
    bindHudBtn(this.btnAspectEl, () => this.callbacks.onToggleAspect());
    bindHudBtn(this.btnAtmosphereEl, () => this.callbacks.onToggleAtmosphere());
    bindHudBtn(this.btnCameraEl, () => this.callbacks.onCycleCamera());
    bindHudBtn(this.btnTruckFeelEl, () => this.callbacks.onCycleTruckFeel());
    bindHudBtn(this.btnAutoFlowEl, () => this.callbacks.onToggleAutoFlow());
    bindHudBtn(this.btnMusicEl, () => this.callbacks.onToggleMusic());
    bindHudBtn(this.btnQualityEl, () => this.callbacks.onCycleQuality?.());
    bindHudBtn(btnResetEl, () => this.callbacks.onResetSession());

    this.topLeftStackEl = document.querySelector<HTMLElement>('.hud-top-left-stack');
    this.hudBottomEl = document.querySelector<HTMLElement>('.hud-bottom');
    this.bottomLeftClusterEl = document.getElementById('hud-bottom-left');
    this.syncTouchLayout(document.body.classList.contains('has-touch-controls'));
    if (typeof MutationObserver !== 'undefined') {
      this.touchBodyObserver = new MutationObserver(() => {
        this.syncTouchLayout(document.body.classList.contains('has-touch-controls'));
      });
      this.touchBodyObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }

    onLangChange(() => {
      this.refreshLocalizedUI();
    });
  }

  /**
   * Reparents `#hud-bottom-left` (speedometer + flow/lean cluster) into
   * `.hud-top-left-stack` when touch controls are active so CSS flex flow
   * places it cleanly below Score Bar / Hot-Spot / Challenges with zero
   * overlap, and restores it to `.hud-bottom` on desktop non-touch.
   */
  public syncTouchLayout(hasTouchControls: boolean): void {
    const cluster = this.bottomLeftClusterEl;
    if (!cluster) return;
    if (this.lastTouchLayoutActive === hasTouchControls) return;
    this.lastTouchLayoutActive = hasTouchControls;

    if (hasTouchControls) {
      if (this.topLeftStackEl && cluster.parentElement !== this.topLeftStackEl) {
        this.topLeftStackEl.appendChild(cluster);
      }
    } else if (this.hudBottomEl && cluster.parentElement !== this.hudBottomEl) {
      if (this.comboContainerEl && this.comboContainerEl.parentElement === this.hudBottomEl) {
        this.hudBottomEl.insertBefore(cluster, this.comboContainerEl);
      } else {
        this.hudBottomEl.prepend(cluster);
      }
    }
  }

  private refreshLocalizedUI(): void {
    this.lastTimerText = '';
    this.lastSessionLabelText = '';
    this.lastFlowTitleText = '';
    this.lastPumpBadgeText = '';
    this.lastSnapHintText = '';
    this.lastWallCueText = '';
    this.lastContextTrickText = '';
    this.lastCoachRawKey = '';
    this.lastCoachHintText = '';
    this.activeHintChannel = 'none';
    this.activeHintPriority = 0;
    this.activeHintDwell = 0;
    this.activeHintAge = 0;
    this.activeHintIsFail = false;
    this.activeHintText = '';
    this.activeHintClass = '';
    this.hintBreathingCooldown = 0;
    this.lastHotSpotKey = '';
    this.lastCrewInteractKey = '';
    this.lastWantedKey = '';
    this.lastMissionsSignature = '';
    this.setControlMode(this.controlMode);
    if (this.lastBtnState) {
      const s = this.lastBtnState;
      this.updateButtons(
        s.aspect,
        s.atmosphere,
        s.cameraStyle,
        s.truckPreset,
        s.autoFlow,
        s.musicActive,
        s.trackLabel
      );
    }
    if (this.lastQualityState) {
      this.updateQualityButton(this.lastQualityState.preset, this.lastQualityState.effective);
    }
    if (this.lastTouchEnabled !== undefined) {
      this.updateTouchButton(this.lastTouchEnabled);
    }
    if (this.lastIsFullscreen !== undefined) {
      this.updateFullscreenState(this.lastIsFullscreen);
    }
    if (this.lastMissionsState) {
      this.updateMissionsWidget(this.lastMissionsState.rank, this.lastMissionsState.missions);
    }
    if (this.lastCrewInteract) {
      this.updateCrewInteract(
        this.lastCrewInteract.canInteract,
        this.lastCrewInteract.npcId,
        this.lastCrewInteract.isTouch
      );
    }
    if (this.wantedOutlawEl && this.lastWantedOutlawVisible) {
      const span = this.wantedOutlawEl.querySelector('span');
      if (span) span.textContent = t('wanted.outlawBadge');
    }
    this.applyCollectibleLabels();
    this.updatePretzelCount(this.lastCollectedCount, this.lastTotalCount);
  }

  public onManeuver(ev: ManeuverEvent): void {
    // Practice (timer paused) never builds or extends a combo; a running one banks or expires as is
    if (this.sessionEnded || this.sessionTimerPaused) return;

    this.activeComboBase += ev.points;
    this.comboMultiplier += 1;
    const shortName = this.shortenComboTrickName(ev.name);
    if (this.comboManeuvers[this.comboManeuvers.length - 1] !== shortName) {
      this.comboManeuvers.push(shortName);
    }
    this.comboTimeout = this.comboMaxHold;
    if (this.lastComboBarScale !== 1) {
      this.lastComboBarScale = 1;
      this.comboTimerBarEl.style.transform = 'scaleX(1)';
    }

    this.setComboBoxActive(true);
    if (ev.isSpecial || ev.isSnap) {
      this.comboContainerEl.classList.add('special-flash');
      if (this.comboSpecialFlashTimeout !== null) {
        window.clearTimeout(this.comboSpecialFlashTimeout);
      }
      this.comboSpecialFlashTimeout = window.setTimeout(() => {
        this.comboContainerEl.classList.remove('special-flash');
        this.comboSpecialFlashTimeout = null;
      }, 1000);
    }
    this.renderCombo();
  }

  public update(dt: number, ctrl: SurfskateController): void {
    const ctrlAny = ctrl as unknown as {
      endlessMode?: boolean;
      sessionOvertime?: boolean;
      sessionFinished?: boolean;
      isSurfZoneActive?: boolean;
    };
    const isZen = this.endlessMode || Boolean(ctrlAny.endlessMode);

    // 1. Active Combo Timeout & Banking
    if (this.comboTimeout > 0) {
      // Keep combo alive slightly longer while actively carving or grinding
      const decayRate = ctrl.isGrinding || Math.abs(ctrl.leanAngle) > 0.25 ? 0.55 : 1.0;
      this.comboTimeout = Math.max(0, this.comboTimeout - dt * decayRate);
      const barScale = Math.round((this.comboTimeout / this.comboMaxHold) * 200) / 200;
      if (barScale !== this.lastComboBarScale) {
        this.lastComboBarScale = barScale;
        this.comboTimerBarEl.style.transform = `scaleX(${barScale})`;
      }

      if (this.comboTimeout === 0 && ctrl.isGrounded && !ctrl.isGrinding) {
        this.bankCombo();
      }
    }

    // 2. Session Timer (2:00 countdown, Overtime-Combo, or Endless Zen)
    if (isZen) {
      const zenText = t('hud.zenTimer');
      if (zenText !== this.lastTimerText) {
        this.lastTimerText = zenText;
        this.timerEl.textContent = zenText;
      }
      if (this.lastTimerUrgent) {
        this.lastTimerUrgent = false;
        this.timerEl.classList.remove('urgent');
      }
      if (this.lastTimerOvertime) {
        this.lastTimerOvertime = false;
        this.timerEl.classList.remove('overtime');
      }
      if (this.lastSessionBlockOvertime) {
        this.lastSessionBlockOvertime = false;
        this.sessionBlockEl?.classList.remove('overtime');
      }
      if (!this.lastSessionBlockZen) {
        this.lastSessionBlockZen = true;
        this.sessionBlockEl?.classList.add('zen-mode');
      }
      if (this.sessionLabelEl) {
        const lbl = t('hud.freeSurf');
        if (lbl !== this.lastSessionLabelText) {
          this.lastSessionLabelText = lbl;
          this.sessionLabelEl.textContent = lbl;
        }
      }
    } else {
      if (this.lastSessionBlockZen) {
        this.lastSessionBlockZen = false;
        this.sessionBlockEl?.classList.remove('zen-mode');
      }
      if (!this.sessionEnded && !this.sessionTimerPaused) {
        this.sessionTimeRemaining = Math.max(0, this.sessionTimeRemaining - dt);
        if (this.sessionTimeRemaining === 0) {
          const comboStillAlive =
            !ctrl.isBailing &&
            (this.comboMultiplier > 0 ||
              this.comboTimeout > 0 ||
              !ctrl.isGrounded ||
              ctrl.isGrinding ||
              Boolean(ctrlAny.sessionOvertime));

          if (comboStillAlive) {
            this.isOvertime = true;
          } else {
            if (!ctrl.isBailing && this.comboMultiplier > 0) {
              this.bankCombo();
            }
            this.isOvertime = false;
            this.sessionEnded = true;
            this.onSessionComplete?.();
          }
        }
      }

      if (this.isOvertime && !this.sessionEnded) {
        const otText = t('hud.overtime');
        if (otText !== this.lastTimerText) {
          this.lastTimerText = otText;
          this.timerEl.textContent = otText;
        }
        if (this.lastTimerUrgent) {
          this.lastTimerUrgent = false;
          this.timerEl.classList.remove('urgent');
        }
        if (!this.lastTimerOvertime) {
          this.lastTimerOvertime = true;
          this.timerEl.classList.add('overtime');
        }
        if (!this.lastSessionBlockOvertime) {
          this.lastSessionBlockOvertime = true;
          this.sessionBlockEl?.classList.add('overtime');
        }
        if (this.sessionLabelEl) {
          const lbl = t('hud.keepCombo');
          if (lbl !== this.lastSessionLabelText) {
            this.lastSessionLabelText = lbl;
            this.sessionLabelEl.textContent = lbl;
          }
        }
      } else {
        if (this.lastTimerOvertime) {
          this.lastTimerOvertime = false;
          this.timerEl.classList.remove('overtime');
        }
        if (this.lastSessionBlockOvertime) {
          this.lastSessionBlockOvertime = false;
          this.sessionBlockEl?.classList.remove('overtime');
        }
        if (this.sessionLabelEl) {
          const lbl = t('hud.session');
          if (lbl !== this.lastSessionLabelText) {
            this.lastSessionLabelText = lbl;
            this.sessionLabelEl.textContent = lbl;
          }
        }
        const mins = Math.floor(this.sessionTimeRemaining / 60);
        const secs = Math.floor(this.sessionTimeRemaining % 60);
        const tenths = Math.floor((this.sessionTimeRemaining % 1) * 10);
        const timerStr = `${mins}:${secs.toString().padStart(2, '0')}.${tenths}`;
        if (timerStr !== this.lastTimerText) {
          this.lastTimerText = timerStr;
          this.timerEl.textContent = timerStr;
        }
        const isUrgent = this.sessionTimeRemaining < 15 && this.sessionTimeRemaining > 0;
        if (isUrgent !== this.lastTimerUrgent) {
          this.lastTimerUrgent = isUrgent;
          this.timerEl.classList.toggle('urgent', isUrgent);
        }
      }
    }

    // 3. Speed, Zone, and Surf-Adapter Telemetry
    this.updateSpeedo(ctrl.speed * 3.6);

    const flowPct = Math.round(ctrl.flowMeter);
    const isSpecialReady = flowPct >= 99;
    const inSurfZone = Boolean(ctrlAny.isSurfZoneActive) || flowPct >= 80;
    if (flowPct !== this.lastFlowPct) {
      this.lastFlowPct = flowPct;
      this.flowFillEl.style.width = `${flowPct}%`;
      this.flowPctEl.textContent = `${flowPct}%`;
      const activeSegs = Math.round((flowPct / 100) * this.flowSegEls.length);
      if (activeSegs !== this.lastFlowActiveSegs) {
        this.lastFlowActiveSegs = activeSegs;
        for (let i = 0; i < this.flowSegEls.length; i++) {
          this.flowSegEls[i].classList.toggle('filled', i < activeSegs);
        }
      }
    }
    if (isSpecialReady !== this.lastFlowSpecialReady) {
      this.lastFlowSpecialReady = isSpecialReady;
      this.flowFillEl.classList.toggle('special-ready', isSpecialReady);
      this.flowTrackEl.classList.toggle('special-ready', isSpecialReady);
    }
    if (inSurfZone !== this.lastFlowSurfZone) {
      this.lastFlowSurfZone = inSurfZone;
      this.flowTrackEl.classList.toggle('surf-zone', inSurfZone);
      this.flowCardEl?.classList.toggle('surf-zone', inSurfZone);
    }
    if (this.flowTitleEl) {
      const flowTitle = inSurfZone ? t('hud.surfZone') : t('hud.flow');
      if (flowTitle !== this.lastFlowTitleText) {
        this.lastFlowTitleText = flowTitle;
        this.flowTitleEl.textContent = flowTitle;
      }
    }

    // Pump rhythm feedback ribbon (right edge): hold visible for ~2.5s after PERFECT PUMP
    if (ctrl.isBailing || this.sessionEnded) {
      this.pumpBadgeHoldTimer = 0;
    } else if (ctrl.pumpSyncQuality === 'PERFECT PUMP!') {
      this.pumpBadgeHoldTimer = SurfHUD.PUMP_BADGE_HOLD_SEC;
    } else if (this.pumpBadgeHoldTimer > 0) {
      this.pumpBadgeHoldTimer = Math.max(0, this.pumpBadgeHoldTimer - dt);
    }

    if (this.pumpBadgeHoldTimer > 0) {
      const pumpText = t('hud.perfectPump');
      if (pumpText !== this.lastPumpBadgeText) {
        this.lastPumpBadgeText = pumpText;
        this.pumpBadgeEl.textContent = pumpText;
      }
      if (this.lastPumpBadgeClass !== 'pump-badge perfect') {
        this.lastPumpBadgeClass = 'pump-badge perfect';
        this.pumpBadgeEl.className = 'pump-badge perfect';
      }
    } else if (this.lastPumpBadgeClass !== 'pump-badge neutral') {
      this.lastPumpBadgeClass = 'pump-badge neutral';
      this.pumpBadgeEl.className = 'pump-badge neutral';
    }

    // Dual-axis front surf-adapter visual indicator
    const yawDeg = Math.round((ctrl.frontTruckYaw * 180) / Math.PI);
    const leanDegAbs = Math.abs(Math.round((ctrl.leanAngle * 180) / Math.PI));
    if (yawDeg !== this.lastTruckYawDeg) {
      this.lastTruckYawDeg = yawDeg;
      this.truckDialFrontEl.style.transform = `rotate(${yawDeg}deg)`;
    }
    if (leanDegAbs !== this.lastLeanDegAbs) {
      this.lastLeanDegAbs = leanDegAbs;
      this.leanReadoutEl.textContent = `${leanDegAbs}°`;
    }

    // 4 & 5. Single-channel Hint Arbiter (SNAP / Wall Cue / Context Trick / Coach)
    this.updateHintArbiter(dt, ctrl);
  }

  private updateHintArbiter(dt: number, ctrl: SurfskateController): void {
    const MIN_DWELL_SEC = 1.65;
    const BREATHING_COOLDOWN_SEC = 0.5;
    const FAIL_COOLDOWN_SEC = 3.0;
    const FAIL_MAX_AGE_SEC = 1.8;

    this.activeHintDwell = Math.max(0, this.activeHintDwell - dt);
    this.hintBreathingCooldown = Math.max(0, this.hintBreathingCooldown - dt);
    this.failHintCooldown = Math.max(0, this.failHintCooldown - dt);
    if (this.activeHintChannel !== 'none') {
      this.activeHintAge += dt;
    }

    const landingOverlay =
      this.landingOverlayEl ?? (this.landingOverlayEl = document.getElementById('landing-overlay'));
    const isLandingOpen = Boolean(landingOverlay && !landingOverlay.classList.contains('hidden'));

    if (isLandingOpen || this.sessionEnded || this.isCrewDialogueVisible) {
      this.clearActiveHint();
      return;
    }

    const isTouch =
      Boolean(this.lastTouchEnabled) || document.body.classList.contains('has-touch-controls');

    interface HintCandidate {
      channel: 'wall' | 'context' | 'snap' | 'coach';
      priority: number;
      text: string;
      cls: string;
      isFail: boolean;
    }

    let best: HintCandidate | null = null;
    const consider = (cand: HintCandidate) => {
      if (!best || cand.priority > best.priority) {
        best = cand;
      }
    };

    // Priority 4: Critical wipeout / bail (immediate preemption)
    if (ctrl.isBailing) {
      consider({
        channel: 'coach',
        priority: 4,
        text: t('hud.wipeoutPrefix', {
          reason: ctrl.bailReason || t('hud.wipeoutFallback'),
        }),
        cls: 'visible bail',
        isFail: false,
      });
    } else if (!this.tutorialActive) {
      // Priority 3: Active Flow Line, Ready Air/Lip Snap Window, or Context Trick
      if (this.flowLineHint) {
        consider({
          channel: 'coach',
          priority: 3,
          text: this.flowLineHint,
          cls: 'visible ready',
          isFail: false,
        });
      }

      if (ctrl.indyGrabReady && !ctrl.indyGrabActive) {
        consider({
          channel: 'snap',
          priority: 3,
          text: t('hud.indyHold'),
          cls: 'visible ready',
          isFail: false,
        });
      } else if (ctrl.indyGrabActive) {
        consider({
          channel: 'snap',
          priority: 3,
          text: t('hud.indyTweak'),
          cls: 'visible ready',
          isFail: false,
        });
      } else if (ctrl.snapWindow === 'READY' && !ctrl.snapActive) {
        const snapKey = this.controlMode === 'arrows' ? 'Q' : 'O';
        consider({
          channel: 'snap',
          priority: 3,
          text: t('hud.snapReady', { key: snapKey }),
          cls: 'visible ready',
          isFail: false,
        });
      }

      const inTrickOrBail =
        ctrl.isBailing ||
        ctrl.snapActive ||
        ctrl.bertSlideActive ||
        ctrl.laybackActive ||
        ctrl.reverseActive ||
        ctrl.indyGrabActive;
      if (this.contextTrickEl && !inTrickOrBail && ctrl.availableContextTrick !== 'none') {
        const keyMap: Record<
          Exclude<typeof ctrl.availableContextTrick, 'none'>,
          | 'hud.ctxTrickBertTouch'
          | 'hud.ctxTrickBertDesktop'
          | 'hud.ctxTrickLaybackTouch'
          | 'hud.ctxTrickLaybackDesktop'
          | 'hud.ctxTrickSnapTouch'
          | 'hud.ctxTrickSnapDesktop'
          | 'hud.ctxTrickReverseTouch'
          | 'hud.ctxTrickReverseDesktop'
        > = {
          bert: isTouch ? 'hud.ctxTrickBertTouch' : 'hud.ctxTrickBertDesktop',
          layback: isTouch ? 'hud.ctxTrickLaybackTouch' : 'hud.ctxTrickLaybackDesktop',
          snap: isTouch ? 'hud.ctxTrickSnapTouch' : 'hud.ctxTrickSnapDesktop',
          reverse360: isTouch ? 'hud.ctxTrickReverseTouch' : 'hud.ctxTrickReverseDesktop',
        };
        consider({
          channel: 'context',
          priority: 3,
          text: t(keyMap[ctrl.availableContextTrick]),
          cls: `hud-action-pill visible is-${ctrl.availableContextTrick}`,
          isFail: false,
        });
      }

      // Priority 2: Wall Compress->Extend Cue & Active Physics Coach Hint
      if (this.wallCueEl && ctrl.wallPumpCue !== 'none') {
        if (ctrl.wallPumpCue === 'extend') {
          consider({
            channel: 'wall',
            priority: 2,
            text: isTouch ? t('hud.wallCueExtendTouch') : t('hud.wallCueExtendDesktop'),
            cls: 'hud-action-pill visible extend',
            isFail: false,
          });
        } else {
          const compressKey = this.controlMode === 'wasd' ? 'S / SHIFT' : '↓ / SHIFT';
          consider({
            channel: 'wall',
            priority: 2,
            text: isTouch
              ? t('hud.wallCueCompressTouch')
              : t('hud.wallCueCompressDesktop', { key: compressKey }),
            cls: 'hud-action-pill visible compress',
            isFail: false,
          });
        }
      }

      if (ctrl.coachHint && !this.firstRunDrillActive) {
        const coachTouch = isTouch || (typeof window !== 'undefined' && window.innerWidth <= 960);
        const rawKey = `${ctrl.coachHint}|${coachTouch ? 1 : 0}`;
        if (rawKey !== this.lastCoachRawKey) {
          this.lastCoachRawKey = rawKey;
          let hint = ctrl.coachHint;
          if (coachTouch) {
            hint = hint
              .replace(/press [↑W] once to push off/i, 'tap ▲ PUMP to push off')
              .replace(/press [↑W]/i, 'tap ▲ PUMP')
              .replace(/drücke [↑W] einmal zum Pushen/i, 'tippe ▲ PUMP zum Losfahren')
              .replace(/← →/g, '◀ ▶');
          }
          this.lastCoachFormattedHint = hint;
        }
        consider({
          channel: 'coach',
          priority: 2,
          text: this.lastCoachFormattedHint,
          cls: 'visible',
          isFail: false,
        });
      }

      // Priority 1: Low-priority red/dim snap fail feedback (3.0s cooldown) & idle push prompt
      const isCurrentlyShowingFail = this.activeHintChannel === 'snap' && this.activeHintIsFail;
      const canShowFail =
        this.failHintCooldown <= 0 ||
        (isCurrentlyShowingFail && this.activeHintAge < FAIL_MAX_AGE_SEC);

      if (canShowFail) {
        if (ctrl.snapFeedback) {
          consider({
            channel: 'snap',
            priority: 1,
            text: ctrl.snapFeedback,
            cls: 'visible fail',
            isFail: true,
          });
        } else if (ctrl.snapWindow === 'TOO_SLOW') {
          consider({
            channel: 'snap',
            priority: 1,
            text: t('hud.snapTooSlow'),
            cls: 'visible dim',
            isFail: true,
          });
        } else if (ctrl.snapWindow === 'TOO_FAST') {
          consider({
            channel: 'snap',
            priority: 1,
            text: t('hud.snapTooFast'),
            cls: 'visible dim',
            isFail: true,
          });
        }
      }

      if (
        !this.firstRunDrillActive &&
        ctrl.isGrounded &&
        ctrl.speed < 0.4 &&
        ctrl.canKickPushFromStandstill &&
        !ctrl.kickPushActive
      ) {
        const coachTouch = isTouch || (typeof window !== 'undefined' && window.innerWidth <= 960);
        const pushText = coachTouch
          ? t('hud.pushTouch')
          : t('hud.pushKey', { key: this.controlMode === 'arrows' ? '↑' : 'W' });
        consider({
          channel: 'coach',
          priority: 1,
          text: pushText,
          cls: 'visible idle',
          isFail: false,
        });
      }
    }

    // Arbitrate state transitions with minimum dwell (1.65s) & breathing cooldown (0.5s)
    const cand = best as HintCandidate | null;
    if (cand && cand.priority >= 4) {
      // Critical bail notice preempts immediately
      this.activeHintChannel = cand.channel;
      this.activeHintPriority = cand.priority;
      this.activeHintText = cand.text;
      this.activeHintClass = cand.cls;
      this.activeHintIsFail = false;
      this.activeHintDwell = MIN_DWELL_SEC;
      this.activeHintAge = 0;
      this.hintBreathingCooldown = 0;
    } else if (this.activeHintChannel !== 'none') {
      const failExpired = this.activeHintIsFail && this.activeHintAge >= FAIL_MAX_AGE_SEC;
      if (failExpired && this.activeHintDwell <= 0) {
        this.failHintCooldown = FAIL_COOLDOWN_SEC;
        this.activeHintChannel = 'none';
        this.activeHintPriority = 0;
        this.activeHintAge = 0;
        this.activeHintIsFail = false;
        this.activeHintText = '';
        this.activeHintClass = '';
        this.hintBreathingCooldown = BREATHING_COOLDOWN_SEC;
      } else if (cand && cand.channel === this.activeHintChannel) {
        // Same-channel live update (e.g. compress -> extend or indyHold -> indyTweak)
        if (!cand.isFail || this.activeHintIsFail || this.activeHintDwell <= 0) {
          const classChanged = cand.cls !== this.activeHintClass;
          this.activeHintPriority = cand.priority;
          this.activeHintText = cand.text;
          this.activeHintClass = cand.cls;
          this.activeHintIsFail = cand.isFail;
          if (classChanged) {
            this.activeHintDwell = MIN_DWELL_SEC;
          }
        }
      } else if (cand && cand.priority > this.activeHintPriority) {
        // Higher-priority event preempts lower-priority cue
        if (this.activeHintIsFail) {
          this.failHintCooldown = FAIL_COOLDOWN_SEC;
        }
        this.activeHintChannel = cand.channel;
        this.activeHintPriority = cand.priority;
        this.activeHintText = cand.text;
        this.activeHintClass = cand.cls;
        this.activeHintIsFail = cand.isFail;
        this.activeHintDwell = MIN_DWELL_SEC;
        this.activeHintAge = 0;
      } else if (this.activeHintDwell <= 0) {
        // Minimum dwell elapsed: clear current cue and enter 0.5s breathing cooldown
        if (this.activeHintIsFail) {
          this.failHintCooldown = FAIL_COOLDOWN_SEC;
        }
        this.activeHintChannel = 'none';
        this.activeHintPriority = 0;
        this.activeHintAge = 0;
        this.activeHintIsFail = false;
        this.activeHintText = '';
        this.activeHintClass = '';
        this.hintBreathingCooldown = BREATHING_COOLDOWN_SEC;
      }
      // Otherwise: keep showing active cue until MIN_DWELL_SEC expires (prevents flicker)
    } else if (cand && this.hintBreathingCooldown <= 0) {
      this.activeHintChannel = cand.channel;
      this.activeHintPriority = cand.priority;
      this.activeHintText = cand.text;
      this.activeHintClass = cand.cls;
      this.activeHintIsFail = cand.isFail;
      this.activeHintDwell = MIN_DWELL_SEC;
      this.activeHintAge = 0;
    }

    this.applyArbiterDOM();
  }

  private clearActiveHint(): void {
    this.activeHintChannel = 'none';
    this.activeHintPriority = 0;
    this.activeHintDwell = 0;
    this.activeHintAge = 0;
    this.activeHintIsFail = false;
    this.activeHintText = '';
    this.activeHintClass = '';
    this.applyArbiterDOM();
  }

  private applyArbiterDOM(): void {
    // 1. Wall cue
    if (this.wallCueEl) {
      const nextText = this.activeHintChannel === 'wall' ? this.activeHintText : '';
      const nextClass =
        this.activeHintChannel === 'wall' ? this.activeHintClass : 'hud-action-pill';
      if (nextText && nextText !== this.lastWallCueText) {
        this.lastWallCueText = nextText;
        this.wallCueEl.textContent = nextText;
      }
      if (nextClass !== this.lastWallCueClass) {
        this.lastWallCueClass = nextClass;
        this.wallCueEl.className = nextClass;
      }
    }

    // 2. Context trick cue
    if (this.contextTrickEl) {
      const nextText = this.activeHintChannel === 'context' ? this.activeHintText : '';
      const nextClass =
        this.activeHintChannel === 'context' ? this.activeHintClass : 'hud-action-pill';
      if (nextText && nextText !== this.lastContextTrickText) {
        this.lastContextTrickText = nextText;
        this.contextTrickEl.textContent = nextText;
      }
      if (nextClass !== this.lastContextTrickClass) {
        this.lastContextTrickClass = nextClass;
        this.contextTrickEl.className = nextClass;
      }
    }

    // 3. Snap / Indy hint
    const nextSnapText = this.activeHintChannel === 'snap' ? this.activeHintText : '';
    const nextSnapClass = this.activeHintChannel === 'snap' ? this.activeHintClass : '';
    if (nextSnapText && nextSnapText !== this.lastSnapHintText) {
      this.lastSnapHintText = nextSnapText;
      this.snapHintEl.textContent = nextSnapText;
    }
    if (nextSnapClass !== this.lastSnapHintClass) {
      this.lastSnapHintClass = nextSnapClass;
      this.snapHintEl.className = nextSnapClass;
    }

    // 4. Coach hint
    const nextCoachText = this.activeHintChannel === 'coach' ? this.activeHintText : '';
    const nextCoachClass = this.activeHintChannel === 'coach' ? this.activeHintClass : '';
    if (nextCoachText && nextCoachText !== this.lastCoachHintText) {
      this.lastCoachHintText = nextCoachText;
      this.coachHintEl.textContent = nextCoachText;
    }
    if (nextCoachClass !== this.lastCoachHintClass) {
      this.lastCoachHintClass = nextCoachClass;
      this.coachHintEl.className = nextCoachClass;
    }
  }

  /** Classify banner priority when callers don't pass an explicit category. */
  private classifyTrickBannerCategory(text: string): TrickBannerCategory {
    const upper = text.toUpperCase();
    if (upper.includes('PERFECT PUMP') || upper.includes('WALL PUMP')) {
      return 'pump';
    }
    if (
      upper.includes('BOARDWALK YEW') ||
      upper.includes('BOARDWALK-JUBEL') ||
      upper.includes('CROWD HYPE') ||
      upper.includes('SCOOTER KID') ||
      upper.includes('AUTO QUALITY') ||
      upper.includes('AUTO-QUALIT')
    ) {
      return 'hype';
    }
    return 'trick';
  }

  private clearBannerQueueTimer(): void {
    if (this.bannerQueueTimer !== null) {
      window.clearTimeout(this.bannerQueueTimer);
      this.bannerQueueTimer = null;
    }
  }

  private scheduleNextQueuedBanner(): void {
    if (this.bannerQueueTimer !== null || this.trickBannerQueue.length === 0) return;
    const elapsed =
      this.activeBannerStartMs > 0
        ? performance.now() - this.activeBannerStartMs
        : SurfHUD.TRICK_BANNER_MIN_DWELL_MS;
    const delay = Math.max(40, SurfHUD.TRICK_BANNER_MIN_DWELL_MS - elapsed);
    this.bannerQueueTimer = window.setTimeout(() => {
      this.bannerQueueTimer = null;
      const next = this.trickBannerQueue.shift();
      if (!next) return;
      this.playTrickBannerNow(next.text, next.perfect, next.category);
    }, delay);
  }

  private playTrickBannerNow(
    text: string,
    perfect: boolean,
    category: TrickBannerCategory
  ): void {
    const startMs = performance.now();
    this.activeBannerStartMs = startMs;
    this.activeBannerCategory = category;
    this.activeBannerText = text;

    this.snapBannerEl.textContent = text;
    const long = text.length > 10 ? ' long' : '';
    this.snapBannerEl.className = (perfect ? 'perfect' : '') + long;

    // Use Web Animations API: runs on GPU compositor thread, 0 layout reflows (no offsetWidth)!
    if (this.snapBannerAnimation) {
      this.snapBannerAnimation.cancel();
    }
    const anim = this.snapBannerEl.animate(
      [
        { opacity: 0, transform: 'translate3d(-50%, -50%, 0) scale(0.3) skewX(-20deg)', offset: 0 },
        { opacity: 1, transform: 'translate3d(-50%, -50%, 0) scale(1.04) skewX(-12deg)', offset: 0.08 },
        { opacity: 1, transform: 'translate3d(-50%, -50%, 0) scale(0.98) skewX(-12deg)', offset: 0.14 },
        { opacity: 1, transform: 'translate3d(-50%, -50%, 0) scale(1.0) skewX(-12deg)', offset: 0.87 },
        { opacity: 0, transform: 'translate3d(-50%, -62%, 0) scale(1.04) skewX(-12deg)', offset: 1.0 },
      ],
      {
        duration: SurfHUD.TRICK_BANNER_DURATION_MS,
        easing: 'cubic-bezier(0.2, 1.4, 0.4, 1)',
        fill: 'forwards',
      }
    );
    this.snapBannerAnimation = anim;
    anim.onfinish = () => {
      if (this.activeBannerStartMs === startMs && this.trickBannerQueue.length === 0) {
        this.activeBannerCategory = 'none';
        this.activeBannerStartMs = 0;
        this.activeBannerText = '';
      }
    };

    if (this.trickBannerQueue.length > 0) {
      this.scheduleNextQueuedBanner();
    }
  }

  /**
   * Big animated trick / bonus name (SNAP!, LAYBACK!, INDY GRAB!, BOARDWALK YEW!).
   * Enforces a ~1.85s minimum readable dwell with a bounded FIFO queue so secondary
   * callouts (e.g. Crowd Hype) never overwrite a freshly landed trick on the same frame.
   */
  public showTrickBanner(
    text: string,
    perfect: boolean,
    category?: TrickBannerCategory
  ): void {
    const resolvedCategory = category ?? this.classifyTrickBannerCategory(text);
    const now = performance.now();
    const elapsed = this.activeBannerStartMs > 0 ? now - this.activeBannerStartMs : Infinity;
    const isHolding =
      this.activeBannerCategory !== 'none' && elapsed < SurfHUD.TRICK_BANNER_MIN_DWELL_MS;

    // Never interrupt a fresh bail banner with pump/hype chatter
    if (this.activeBannerCategory === 'bail' && isHolding && resolvedCategory !== 'trick') {
      return;
    }

    // Actual tricks/stunts immediately replace minor pump banners for snappy feedback
    if (this.activeBannerCategory === 'pump' && resolvedCategory === 'trick') {
      this.clearBannerQueueTimer();
      this.trickBannerQueue = this.trickBannerQueue.filter((item) => item.category !== 'pump');
      this.playTrickBannerNow(text, perfect, resolvedCategory);
      return;
    }

    if (isHolding) {
      // Routine pump banners should never queue behind real tricks or crowd hype
      if (resolvedCategory === 'pump') {
        return;
      }
      // Deduplicate identical callouts currently on screen or already queued
      if (
        text === this.activeBannerText ||
        this.trickBannerQueue.some((item) => item.text === text)
      ) {
        return;
      }
      if (this.trickBannerQueue.length >= SurfHUD.TRICK_BANNER_MAX_QUEUE) {
        const lowerIdx = this.trickBannerQueue.findIndex((item) => item.category !== 'trick');
        if (resolvedCategory === 'trick' && lowerIdx !== -1) {
          this.trickBannerQueue.splice(lowerIdx, 1);
        } else if (resolvedCategory === 'hype') {
          return;
        } else {
          this.trickBannerQueue.shift();
        }
      }
      this.trickBannerQueue.push({ text, perfect, category: resolvedCategory });
      this.scheduleNextQueuedBanner();
      return;
    }

    this.clearBannerQueueTimer();
    this.playTrickBannerNow(text, perfect, resolvedCategory);
  }

  /** Big red banner when the player wipes out / bails. */
  public showBailBanner(reason = 'WIPEOUT!'): void {
    this.breakCombo();
    this.trickBannerQueue = [];
    this.clearBannerQueueTimer();
    this.pumpBadgeHoldTimer = 0;
    if (this.lastPumpBadgeClass !== 'pump-badge neutral') {
      this.lastPumpBadgeClass = 'pump-badge neutral';
      this.pumpBadgeEl.className = 'pump-badge neutral';
    }

    const startMs = performance.now();
    this.activeBannerStartMs = startMs;
    this.activeBannerCategory = 'bail';
    this.activeBannerText = reason;

    this.snapBannerEl.textContent = reason;
    const long = reason.length > 10 ? ' long' : '';
    this.snapBannerEl.className = 'bail' + long;

    if (this.snapBannerAnimation) {
      this.snapBannerAnimation.cancel();
    }
    const anim = this.snapBannerEl.animate(
      [
        { opacity: 0, transform: 'translate3d(-50%, -50%, 0) scale(0.3) skewX(-20deg)', offset: 0 },
        { opacity: 1, transform: 'translate3d(-50%, -50%, 0) scale(1.12) skewX(-12deg)', offset: 0.10 },
        { opacity: 1, transform: 'translate3d(-50%, -50%, 0) scale(0.98) skewX(-12deg)', offset: 0.18 },
        { opacity: 1, transform: 'translate3d(-50%, -50%, 0) scale(1.0) skewX(-12deg)', offset: 0.83 },
        { opacity: 0, transform: 'translate3d(-50%, -62%, 0) scale(1.18) skewX(-12deg)', offset: 1.0 },
      ],
      {
        duration: SurfHUD.BAIL_BANNER_DURATION_MS,
        easing: 'cubic-bezier(0.2, 1.4, 0.4, 1)',
        fill: 'forwards',
      }
    );
    this.snapBannerAnimation = anim;
    anim.onfinish = () => {
      if (this.activeBannerStartMs === startMs && this.trickBannerQueue.length === 0) {
        this.activeBannerCategory = 'none';
        this.activeBannerStartMs = 0;
        this.activeBannerText = '';
      }
    };
  }

  private setComboBoxActive(active: boolean): void {
    this.comboContainerEl.classList.toggle('active', active);
    document.body.classList.toggle('combo-active', active);
  }

  /** Wipe out the active combo without banking it to the session score. */
  public breakCombo(): void {
    this.activeComboBase = 0;
    this.comboMultiplier = 0;
    this.comboManeuvers = [];
    this.comboTimeout = 0;
    this.setComboBoxActive(false);
  }

  /** Backwards-compatible wrapper for the SNAP banner. */
  public showSnapBanner(perfect: boolean): void {
    this.showTrickBanner(perfect ? 'PERFECT SNAP!' : 'SNAP!', perfect);
  }

  private injectSnapStyles(): void {
    if (document.getElementById('hud-snap-styles')) return;
    const style = document.createElement('style');
    style.id = 'hud-snap-styles';
    style.textContent = `
      #hud-snap-banner {
        position: absolute; left: 50%; top: 34%;
        transform: translate3d(-50%, -50%, 0) scale(0.4) skewX(-12deg);
        will-change: transform, opacity;
        font-family: 'Barlow Condensed', 'Impact', sans-serif; font-style: italic;
        font-size: clamp(46px, 8.6vw, 108px); font-weight: 900; letter-spacing: 0.04em;
        color: #f5f5f5; opacity: 0; pointer-events: none; z-index: 60; white-space: nowrap;
        text-transform: uppercase;
        text-shadow: 0 10px 30px rgba(0, 0, 0, 0.75);
      }
      #hud-snap-banner.perfect {
        color: #f2cc26;
        text-shadow: 0 10px 36px rgba(242, 204, 38, 0.55), 0 6px 20px rgba(0, 0, 0, 0.8);
      }
      #hud-snap-banner.bail {
        color: #ff3344;
        text-shadow: 0 10px 36px rgba(255, 51, 68, 0.7), 0 6px 20px rgba(0, 0, 0, 0.85);
      }
      #hud-snap-banner.long { font-size: clamp(32px, 6.1vw, 84px); }
      body.reel-mode #hud-snap-banner {
        top: 28%;
        font-size: clamp(24px, 4.2vw, 40px);
      }
      body.reel-mode #hud-snap-banner.long {
        font-size: clamp(20px, 3.4vw, 32px);
      }
      #hud-score {
        display: inline-block;
        transition: transform 0.25s cubic-bezier(0.2, 1.4, 0.4, 1), color 0.25s ease;
        will-change: transform;
      }
      #hud-pretzel-count {
        display: inline-block;
        transition: transform 0.22s cubic-bezier(0.2, 1.4, 0.4, 1);
        will-change: transform;
      }
      #hud-coach-hint {
        position: absolute; left: 50%; top: 18%; transform: translateX(-50%) skewX(-11deg);
        max-width: 72%; text-align: center;
        font: 800 16px 'Barlow Condensed', sans-serif; letter-spacing: 0.08em; text-transform: uppercase;
        pointer-events: none; z-index: 56; color: #f2cc26;
        background: rgba(20, 18, 16, 0.78); padding: 6px 18px;
        opacity: 0; transition: opacity 0.2s ease;
      }
      #hud-coach-hint.visible { opacity: 1; }
      #hud-coach-hint.idle { color: #f5f5f5; }
      #hud-coach-hint.bail { color: #ff4d4d; border: 1px solid rgba(255, 77, 77, 0.45); }
      #hud-snap-hint {
        position: absolute; left: 50%; bottom: 28px; transform: translateX(-50%) skewX(-11deg);
        font: 800 16px 'Barlow Condensed', sans-serif; letter-spacing: 0.08em; text-transform: uppercase;
        pointer-events: none; z-index: 55;
        background: rgba(20, 18, 16, 0.82); padding: 5px 16px;
        opacity: 0; transition: opacity 0.15s ease, bottom 0.15s ease;
      }
      body.combo-active #hud-snap-hint {
        bottom: 90px;
      }
      body.reel-mode #hud-snap-hint {
        bottom: 24px;
      }
      body.reel-mode.combo-active #hud-snap-hint {
        bottom: 82px;
      }
      body.has-touch-controls #hud-snap-hint {
        bottom: calc(16px + env(safe-area-inset-bottom, 0px));
      }
      body.combo-active.has-touch-controls #hud-snap-hint {
        bottom: calc(74px + env(safe-area-inset-bottom, 0px));
      }
      #hud-snap-hint.visible { opacity: 1; }
      #hud-snap-hint.ready { color: #f2cc26; border-left: 3px solid #f2cc26; }
      #hud-snap-hint.dim { color: #9e9b95; }
      #hud-snap-hint.fail { color: #ff3d5a; border-left: 3px solid #ff3d5a; }
      @media (pointer: coarse), (max-height: 540px), (max-width: 900px) {
        #hud-snap-banner,
        body.reel-mode #hud-snap-banner {
          top: 28%;
          font-size: clamp(20px, 4.7vw, 38px);
        }
        #hud-snap-banner.long,
        body.reel-mode #hud-snap-banner.long {
          font-size: clamp(16px, 3.6vw, 29px);
        }
        #hud-coach-hint {
          top: 15%;
          max-width: min(74vw, 420px);
          font-size: 12px;
          padding: 4px 12px;
        }
        #hud-snap-hint,
        body.reel-mode #hud-snap-hint,
        body.has-touch-controls #hud-snap-hint,
        body.reel-mode.has-touch-controls #hud-snap-hint {
          bottom: calc(12px + env(safe-area-inset-bottom, 0px));
          font-size: 11px;
          padding: 2.5px 9px;
          max-width: min(38vw, 220px);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          pointer-events: none;
        }
        body.combo-active #hud-snap-hint,
        body.combo-active.reel-mode #hud-snap-hint,
        body.combo-active.has-touch-controls #hud-snap-hint,
        body.combo-active.reel-mode.has-touch-controls #hud-snap-hint {
          bottom: calc(52px + env(safe-area-inset-bottom, 0px));
        }
      }
      @media (max-width: 900px) and (orientation: portrait) {
        body.combo-active #hud-snap-hint {
          bottom: calc(56px + env(safe-area-inset-bottom, 0px));
        }
        body.has-touch-controls #hud-snap-hint,
        body.reel-mode.has-touch-controls #hud-snap-hint {
          bottom: calc(242px + env(safe-area-inset-bottom, 0px));
          max-width: min(84vw, 260px);
        }
        body.combo-active.has-touch-controls #hud-snap-hint,
        body.combo-active.reel-mode.has-touch-controls #hud-snap-hint {
          bottom: calc(284px + env(safe-area-inset-bottom, 0px));
        }
      }
    `;
    document.head.appendChild(style);
  }

  public toggleDock(): void {
    const collapsed = this.dockEl.classList.toggle('collapsed');
    localStorage.setItem('surfsk8.dockCollapsed', collapsed ? '1' : '0');
  }

  public setDockOpen(open: boolean): void {
    this.dockEl.classList.toggle('collapsed', !open);
    localStorage.setItem('surfsk8.dockCollapsed', open ? '0' : '1');
  }

  private updateSpeedo(kmh: number): void {
    const rounded = Math.round(kmh);
    if (rounded !== this.lastSpeedRounded) {
      this.lastSpeedRounded = rounded;
      this.speedEl.textContent = String(rounded);
    }
    const redline = kmh / SurfHUD.SPEEDO_MAX_KMH > 0.75;
    if (redline !== this.lastSpeedRedline) {
      this.lastSpeedRedline = redline;
      this.speedoEl.classList.toggle('redline', redline);
    }
  }

  /** Briefly flashes a cyan/gold glow & micro-tag next to the speedometer on pump hit. */
  public triggerPumpPulse(type: 'rail' | 'wall' | 'none'): void {
    if (type === 'none') return;
    if (this.pumpPulseTimeout !== null) {
      window.clearTimeout(this.pumpPulseTimeout);
      this.pumpPulseTimeout = null;
    }
    this.speedoEl.classList.remove('pump-rail', 'pump-wall');
    const cls = type === 'wall' ? 'pump-wall' : 'pump-rail';
    this.speedoEl.classList.add(cls);
    if (this.pumpSurgeTagEl) {
      this.pumpSurgeTagEl.textContent = t(
        type === 'wall' ? 'hud.pumpSurgeWall' : 'hud.pumpSurgeRail'
      );
      this.pumpSurgeTagEl.animate(
        [
          { opacity: 0, transform: 'skewX(-12deg) translate3d(0, 6px, 0) scale(0.8)', offset: 0 },
          { opacity: 1, transform: 'skewX(-12deg) translate3d(0, 0, 0) scale(1.08)', offset: 0.2 },
          { opacity: 1, transform: 'skewX(-12deg) translate3d(0, 0, 0) scale(1)', offset: 0.75 },
          { opacity: 0, transform: 'skewX(-12deg) translate3d(0, -4px, 0) scale(0.95)', offset: 1 },
        ],
        { duration: 520, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' }
      );
    }
    this.pumpPulseTimeout = window.setTimeout(() => {
      this.speedoEl.classList.remove('pump-rail', 'pump-wall');
      this.pumpPulseTimeout = null;
    }, 520);
  }

  private flashScoreGold(): void {
    this.scoreEl.style.transform = 'scale3d(1.22, 1.22, 1)';
    this.scoreEl.style.color = '#fbbf24';
    if (this.scoreScaleTimeout !== null) {
      window.clearTimeout(this.scoreScaleTimeout);
    }
    this.scoreScaleTimeout = window.setTimeout(() => {
      this.scoreEl.style.transform = '';
      this.scoreScaleTimeout = null;
    }, SurfHUD.SCORE_FLASH_SCALE_MS);

    if (this.scoreColorTimeout !== null) {
      window.clearTimeout(this.scoreColorTimeout);
    }
    this.scoreColorTimeout = window.setTimeout(() => {
      this.scoreEl.style.color = '';
      this.scoreColorTimeout = null;
    }, SurfHUD.SCORE_FLASH_COLOR_MS);
  }

  public addBonusScore(points: number): void {
    if (this.sessionTimerPaused) return; // no scoring during the tutorial / quick drill
    this.totalScore += points;
    if (this.totalScore > this.bestCombo) {
      this.bestCombo = this.totalScore;
      this.bestComboEl.textContent = formatNum(this.bestCombo);
    }
    this.scoreEl.textContent = formatNum(this.totalScore);
    this.flashScoreGold();
  }

  public awardBonusPoints(
    points: number,
    label: string,
    category?: TrickBannerCategory
  ): void {
    this.addBonusScore(points);
    this.showTrickBanner(label, true, category);
  }

  public isDialogueOverlayOpen(): boolean {
    return this.isCrewDialogueVisible || Boolean(this.chefBriefingEl?.classList.contains('visible'));
  }

  public setFlowLineHint(hint: string | null): void {
    this.flowLineHint = hint;
  }

  public setParkTheme(parkId: string): void {
    this.collectibleTheme =
      parkId === 'pacifica_bowl'
        ? 'taco'
        : parkId === 'dogtown_pool'
          ? 'tape'
          : parkId === 'nazare_farol'
            ? 'fin'
            : 'pretzel';
    this.applyCollectibleLabels();
    this.updatePretzelCount(this.lastCollectedCount, this.lastTotalCount);
  }

  private applyCollectibleLabels(): void {
    const labelKey: TranslationKey =
      this.collectibleTheme === 'taco'
        ? 'hud.tacos'
        : this.collectibleTheme === 'tape'
          ? 'hud.tapes'
          : this.collectibleTheme === 'fin'
            ? 'hud.fins'
            : 'hud.pretzels';
    const titleKey: TranslationKey =
      this.collectibleTheme === 'taco'
        ? 'hud.tacoTitle'
        : this.collectibleTheme === 'tape'
          ? 'hud.tapeTitle'
          : this.collectibleTheme === 'fin'
            ? 'hud.finTitle'
            : 'hud.pretzelTitle';
    const summaryKey: TranslationKey =
      this.collectibleTheme === 'taco'
        ? 'summary.tacos'
        : this.collectibleTheme === 'tape'
          ? 'summary.tapes'
          : this.collectibleTheme === 'fin'
            ? 'summary.fins'
            : 'summary.pretzels';

    if (this.pretzelLabelEl) {
      this.pretzelLabelEl.setAttribute('data-i18n', labelKey);
      this.pretzelLabelEl.textContent = t(labelKey);
    }
    if (this.pretzelBlockEl) {
      this.pretzelBlockEl.setAttribute('data-i18n-title', titleKey);
      this.pretzelBlockEl.setAttribute('title', t(titleKey));
    }
    if (this.summaryPretzelsLabelEl) {
      this.summaryPretzelsLabelEl.setAttribute('data-i18n', summaryKey);
      this.summaryPretzelsLabelEl.textContent = t(summaryKey);
    }
  }

  public updatePretzelCount(collected: number, total: number): void {
    this.lastCollectedCount = collected;
    this.lastTotalCount = total;
    const icon =
      this.collectibleTheme === 'taco'
        ? '🌮'
        : this.collectibleTheme === 'tape'
          ? '📼'
          : this.collectibleTheme === 'fin'
            ? '🌊'
            : '🥨';
    if (this.pretzelCountEl) {
      this.pretzelCountEl.textContent = `${icon} ${collected}/${total}`;
      if (collected > 0) {
        this.pretzelCountEl.style.transform = 'scale3d(1.25, 1.25, 1)';
        setTimeout(() => {
          if (this.pretzelCountEl) this.pretzelCountEl.style.transform = '';
        }, 220);
      }
    }
    if (this.pretzelBlockEl) {
      const isComplete = collected >= total && total > 0;
      this.pretzelBlockEl.classList.toggle('complete', isComplete);
      if (isComplete && this.pretzelCountEl) {
        this.pretzelCountEl.textContent = `${icon} ${collected}/${total} ⭐`;
      }
    }
  }

  public resetSession(): void {
    this.setDockOpen(false);
    this.totalScore = 0;
    this.bestCombo = 0;
    this.activeComboBase = 0;
    this.comboMultiplier = 0;
    this.comboManeuvers = [];
    this.comboTimeout = 0;
    this.sessionTimeRemaining = 120.0;
    this.sessionEnded = false;
    this.isOvertime = false;
    this.flowLineHint = null;
    if (this.tacoQuestCardEl) {
      this.tacoQuestCardEl.classList.add('hidden');
      this.tacoQuestCardEl.classList.remove('completed', 'failed');
      this.lastTacoQuestKey = 'hidden';
    }
    if (this.chefBriefingEl) {
      this.chefBriefingEl.classList.remove('visible');
    }
    this.lastChefBriefingKey = '';
    this.scoreEl.textContent = '0';
    this.bestComboEl.textContent = '0';
    if (this.scoreScaleTimeout !== null) {
      window.clearTimeout(this.scoreScaleTimeout);
      this.scoreScaleTimeout = null;
    }
    if (this.scoreColorTimeout !== null) {
      window.clearTimeout(this.scoreColorTimeout);
      this.scoreColorTimeout = null;
    }
    if (this.comboSpecialFlashTimeout !== null) {
      window.clearTimeout(this.comboSpecialFlashTimeout);
      this.comboSpecialFlashTimeout = null;
    }
    this.scoreEl.style.transform = '';
    this.scoreEl.style.color = '';
    this.comboContainerEl.classList.remove('special-flash');
    this.trickBannerQueue = [];
    this.clearBannerQueueTimer();
    this.activeBannerStartMs = 0;
    this.activeBannerCategory = 'none';
    this.activeBannerText = '';
    if (this.snapBannerAnimation) {
      this.snapBannerAnimation.cancel();
      this.snapBannerAnimation = null;
    }
    this.snapBannerEl.textContent = '';
    this.snapBannerEl.className = '';
    this.pumpBadgeHoldTimer = 0;
    this.lastPumpBadgeClass = 'pump-badge neutral';
    this.pumpBadgeEl.className = 'pump-badge neutral';
    this.timerEl.classList.remove('urgent', 'overtime');
    this.sessionBlockEl?.classList.remove('overtime');
    this.lastTimerUrgent = false;
    this.lastTimerOvertime = false;
    this.lastSessionBlockOvertime = false;
    this.lastTimerText = '';
    this.lastComboBarScale = -1;
    this.setComboBoxActive(false);
    this.speedoEl.classList.remove('pump-rail', 'pump-wall');
    if (this.pumpPulseTimeout !== null) {
      window.clearTimeout(this.pumpPulseTimeout);
      this.pumpPulseTimeout = null;
    }
    if (this.wallCueEl) this.wallCueEl.className = 'hud-action-pill';
    if (this.contextTrickEl) this.contextTrickEl.className = 'hud-action-pill';
    this.lastWallCueClass = 'hud-action-pill';
    this.lastContextTrickClass = 'hud-action-pill';
    this.lastWallCueText = '';
    this.lastContextTrickText = '';
    this.lastCoachHintClass = '';
    this.lastSnapHintClass = '';
    this.activeHintChannel = 'none';
    this.activeHintPriority = 0;
    this.activeHintDwell = 0;
    this.activeHintAge = 0;
    this.activeHintIsFail = false;
    this.activeHintText = '';
    this.activeHintClass = '';
    this.hintBreathingCooldown = 0;
    this.failHintCooldown = 0;
    this.lastHotSpotKey = '';
    this.lastCrewInteractKey = '';
    this.lastCrewQuestKey = '';
    this.lastWantedKey = '';
    this.updatePretzelCount(0, 5);
    this.updateHotSpotStatus(null, 0, false);
    this.updateCrewInteract(false, 'sepp', false);
    this.hideCrewDialogue();
    this.updateCrewQuestPill('idle', 'sepp', 0, 4);
    this.updateWantedStatus({ active: false, stars: 0, inOutlawSpotlight: false, bustedProgress: 0 });
    this.closeSessionSummary();
  }

  private syncCrewInteractVisibility(): void {
    if (this.lastCrewInteract) {
      this.updateCrewInteract(
        this.lastCrewInteract.canInteract,
        this.lastCrewInteract.npcId,
        this.lastCrewInteract.isTouch
      );
    } else {
      this.crewInteractBtnEl?.classList.add('hidden');
    }
  }

  public updateCrewInteract(
    canInteract: boolean,
    npcId: CrewNpcId,
    isTouch: boolean
  ): void {
    this.lastCrewInteract = { canInteract, npcId, isTouch };
    if (!this.crewInteractBtnEl || !this.crewInteractTextEl) return;
    const effectiveCanInteract = canInteract && !this.isCrewDialogueVisible;
    const stateKey = effectiveCanInteract ? `1:${npcId}:${isTouch ? 1 : 0}` : `0:${npcId}`;
    if (stateKey === this.lastCrewInteractKey) return;
    this.lastCrewInteractKey = stateKey;

    this.crewInteractBtnEl.classList.toggle('hidden', !effectiveCanInteract);
    this.crewInteractBtnEl.classList.toggle('michi', npcId === 'michi');
    this.crewInteractBtnEl.classList.toggle('kai', npcId === 'kai');
    if (effectiveCanInteract) {
      const key = isTouch
        ? `crew.${npcId}.interactTouch`
        : `crew.${npcId}.interactDesktop`;
      this.crewInteractTextEl.textContent = t(key as TranslationKey);
    }
  }

  public showCrewDialogue(
    icon: string,
    speaker: string,
    quote: string,
    durationMs = 5000
  ): void {
    if (!this.crewDialogueEl || !this.crewDialogueSpeakerEl || !this.crewDialogueTextEl) return;
    this.crewDialogueSpeakerEl.textContent = `${icon} ${speaker}`;
    this.crewDialogueTextEl.textContent = quote;
    this.crewDialogueEl.classList.toggle('michi', icon === '📸');
    this.crewDialogueEl.classList.toggle('kai', icon === '🤙');
    this.crewDialogueEl.classList.add('visible');
    this.isCrewDialogueVisible = true;
    this.clearActiveHint();
    this.syncCrewInteractVisibility();
    if (this.crewDialogueTimeout !== null) {
      window.clearTimeout(this.crewDialogueTimeout);
    }
    this.crewDialogueTimeout = window.setTimeout(() => {
      this.crewDialogueTimeout = null;
      this.isCrewDialogueVisible = false;
      this.crewDialogueEl?.classList.remove('visible');
      this.syncCrewInteractVisibility();
    }, durationMs);
  }

  public hideCrewDialogue(): void {
    if (this.crewDialogueTimeout !== null) {
      window.clearTimeout(this.crewDialogueTimeout);
      this.crewDialogueTimeout = null;
    }
    this.isCrewDialogueVisible = false;
    this.crewDialogueEl?.classList.remove('visible');
    this.syncCrewInteractVisibility();
  }

  public updateCrewQuestPill(
    questState: 'idle' | 'active' | 'completed',
    npcId: CrewNpcId,
    collected: number,
    total: number
  ): void {
    if (!this.crewQuestPillEl || !this.crewQuestPillTextEl) return;
    const isActive = questState === 'active';
    const stateKey = isActive ? `1:${npcId}:${collected}:${total}` : `0:${npcId}`;
    if (stateKey === this.lastCrewQuestKey) return;
    this.lastCrewQuestKey = stateKey;

    this.crewQuestPillEl.classList.toggle('hidden', !isActive);
    this.crewQuestPillEl.classList.toggle('michi', npcId === 'michi');
    this.crewQuestPillEl.classList.toggle('kai', npcId === 'kai');
    if (isActive) {
      const icon = npcId === 'sepp' ? '🦴' : npcId === 'michi' ? '💾' : '🏄';
      this.crewQuestPillTextEl.textContent = `${icon} ${collected}/${total}`;
    }
  }

  public updateWantedStatus(state: {
    active: boolean;
    stars: number;
    inOutlawSpotlight: boolean;
    bustedProgress: number;
  }): void {
    if (!this.wantedBarEl || !this.wantedStarsEl) return;
    const show = state.active && state.stars > 0;
    if (!show) {
      if (this.lastWantedKey === 'hidden') return;
      this.lastWantedKey = 'hidden';
      this.wantedBarEl.classList.add('hidden');
      this.lastWantedOutlawVisible = false;
      this.wantedOutlawEl?.classList.add('hidden');
      this.wantedBustedWrapEl?.classList.add('hidden');
      this.lastWantedBustedWidth = '';
      return;
    }

    const clampedStars = Math.max(0, Math.min(5, Math.round(state.stars)));
    const showBusted = state.bustedProgress > 0.05;
    const bustedPct = showBusted ? Math.min(100, Math.round(state.bustedProgress * 100)) : 0;
    const key = `1:${clampedStars}:${state.inOutlawSpotlight ? 1 : 0}:${bustedPct}`;
    if (key === this.lastWantedKey) return;
    this.lastWantedKey = key;

    this.wantedBarEl.classList.remove('hidden');
    this.wantedStarsEl.textContent = '★'.repeat(clampedStars) + '☆'.repeat(5 - clampedStars);

    this.lastWantedOutlawVisible = state.inOutlawSpotlight;
    if (this.wantedOutlawEl) {
      this.wantedOutlawEl.classList.toggle('hidden', !state.inOutlawSpotlight);
      if (state.inOutlawSpotlight && this.wantedOutlawSpanEl) {
        this.wantedOutlawSpanEl.textContent = t('wanted.outlawBadge');
      }
    }

    if (this.wantedBustedWrapEl && this.wantedBustedFillEl) {
      this.wantedBustedWrapEl.classList.toggle('hidden', !showBusted);
      if (showBusted) {
        const w = `${bustedPct}%`;
        if (w !== this.lastWantedBustedWidth) {
          this.lastWantedBustedWidth = w;
          this.wantedBustedFillEl.style.width = w;
        }
      }
    }
  }

  public setOnChefBriefingAccept(cb: () => void): void {
    this.onChefBriefingAcceptCallback = cb;
  }

  public updateTacoQuestStatus(state: TacoQuestHUDState): void {
    const isDogtown = state.theme === 'dogtown';

    // 1. Live NPC Mission Briefing Speech Bubble (Chef Mateo in Pacifica / Mr. Henderson in Dogtown)
    if (this.chefBriefingEl && this.chefBriefingOrderEl && this.chefBriefingTextEl) {
      const briefKey = state.isBriefingOpen
        ? `open|${isDogtown ? 'dogtown' : 'pacifica'}|${state.challengeName}|${state.briefingQuote}`
        : 'closed';
      if (briefKey !== this.lastChefBriefingKey) {
        this.lastChefBriefingKey = briefKey;
        this.chefBriefingEl.classList.toggle('visible', state.isBriefingOpen);
        this.chefBriefingEl.classList.toggle('dogtown-theme', isDogtown);
        if (state.isBriefingOpen) {
          if (this.chefBriefingSpeakerEl) {
            this.chefBriefingSpeakerEl.textContent = isDogtown
              ? '🤬 MR. HENDERSON (NEIGHBOR)'
              : "🌮 CHEF MATEO — CHEF'S SPECIAL";
          }
          if (this.chefBriefingTimerNoteEl) {
            this.chefBriefingTimerNoteEl.textContent = `⏱ ${Math.round(state.durationSec)}s TIMER PAUSED`;
          }
          if (this.chefBriefingBtnEl) {
            this.chefBriefingBtnEl.textContent = isDogtown
              ? "LET'S SHRED! [SPACE / ENTER]"
              : "LET'S GO! [SPACE / ENTER]";
          }
          this.chefBriefingOrderEl.textContent = state.challengeName;
          const highlighted = state.briefingQuote.replace(
            /(1×[^&!.,]+|2×[^&!.,]+|1,000\+ PTS|25 seconds|30 seconds|\+2,500 PTS|Flow Boost|„DOGTOWN LEGEND!“)/g,
            '<strong>$1</strong>'
          );
          this.chefBriefingTextEl.innerHTML = highlighted;
          this.clearActiveHint();
        }
      }
    }

    if (
      !this.tacoQuestCardEl ||
      !this.tacoQuestTitleEl ||
      !this.tacoQuestTimerEl ||
      !this.tacoQuestSubtitleEl ||
      !this.tacoQuestListEl
    ) {
      return;
    }

    if (!state.visible) {
      if (this.lastTacoQuestKey === 'hidden') return;
      this.lastTacoQuestKey = 'hidden';
      this.tacoQuestCardEl.classList.add('hidden');
      this.tacoQuestCardEl.classList.remove('completed', 'failed', 'dogtown-theme');
      return;
    }

    const tenths = Math.max(0, Math.ceil(state.timeRemainingSec * 10) / 10);
    const timeStr = state.phase === 'completed' ? 'DONE' : state.phase === 'failed' ? '0.0s' : `${tenths.toFixed(1)}s`;
    const objSig = state.objectives
      .map((o) => `${o.id}:${Math.floor(o.current)}/${o.target}:${o.completed ? 1 : 0}:${o.justCompleted ? 1 : 0}`)
      .join('|');
    const key = `${isDogtown ? 'dogtown' : 'pacifica'}|${state.phase}|${state.challengeName}|${timeStr}|${objSig}`;
    if (key === this.lastTacoQuestKey) return;
    this.lastTacoQuestKey = key;

    this.tacoQuestCardEl.classList.remove('hidden');
    this.tacoQuestCardEl.classList.toggle('dogtown-theme', isDogtown);
    this.tacoQuestCardEl.classList.toggle('completed', state.phase === 'completed');
    this.tacoQuestCardEl.classList.toggle('failed', state.phase === 'failed');

    this.tacoQuestTitleEl.textContent = isDogtown ? '🤬 MR. HENDERSON' : "🌮 CHEF'S SPECIAL";
    this.tacoQuestTimerEl.textContent = timeStr;
    this.tacoQuestTimerEl.classList.toggle(
      'urgent',
      state.phase === 'active' && state.timeRemainingSec <= 8.0
    );
    this.tacoQuestTimerEl.classList.toggle('done', state.phase === 'completed');

    if (state.phase === 'completed') {
      this.tacoQuestSubtitleEl.textContent = isDogtown
        ? `✓ DOGTOWN LEGEND! +${formatNum(state.rewardPts)} PTS`
        : `✓ ORDER UP! +${formatNum(state.rewardPts)} PTS`;
    } else if (state.phase === 'failed') {
      this.tacoQuestSubtitleEl.textContent = isDogtown
        ? 'COPS CALLED — ROLL BY AGAIN'
        : 'ORDER COLD — ROLL BY AGAIN';
    } else {
      this.tacoQuestSubtitleEl.textContent = `${state.challengeName} • +${formatNum(state.rewardPts)} PTS`;
    }

    this.tacoQuestListEl.innerHTML = state.objectives
      .map((o) => {
        const icon = o.completed ? '✓' : '○';
        const rowCls = `taco-quest-row${o.completed ? ' done' : ''}${o.justCompleted ? ' flash' : ''}`;
        const progText =
          o.target >= 100
            ? `${formatNum(Math.min(o.target, Math.floor(o.current)))}/${formatNum(o.target)}`
            : `${Math.min(o.target, Math.floor(o.current))}/${o.target}`;
        return `<div class="${rowCls}"><span class="taco-quest-check">${icon}</span><span class="taco-quest-label">${o.label}</span><span class="taco-quest-prog">${progText}</span></div>`;
      })
      .join('');
  }

  public getCurrentOrBestComboScore(): number {
    const active = this.activeComboBase * this.comboMultiplier;
    return Math.max(this.bestCombo, active);
  }

  public updateHotSpotStatus(
    spotName: string | null,
    remainingSec: number,
    isInside: boolean
  ): void {
    if (!this.hotSpotPillEl || !this.hotSpotPillTextEl) return;
    if (!spotName || remainingSec <= 0) {
      if (this.lastHotSpotKey === 'hidden') return;
      this.lastHotSpotKey = 'hidden';
      this.hotSpotPillEl.classList.add('hidden');
      this.hotSpotPillEl.classList.remove('inside');
      return;
    }
    const sec = Math.ceil(remainingSec);
    const key = `${spotName}|${sec}|${isInside ? 1 : 0}`;
    if (key === this.lastHotSpotKey) return;
    this.lastHotSpotKey = key;

    this.hotSpotPillEl.classList.remove('hidden');
    this.hotSpotPillEl.classList.toggle('inside', isInside);
    this.hotSpotPillTextEl.textContent = isInside
      ? t('hud.hotSpotInside', { spot: spotName, sec })
      : t('hud.hotSpotOutside', { spot: spotName, sec });
  }

  public updateMissionsWidget(rank: SkaterRankInfo, missions: SurfMission[]): void {
    this.lastMissionsState = { rank, missions };
    const doneText = t('common.done');
    let sig = `${rank.level}|${rank.fullLabel}|${doneText}`;
    for (let i = 0; i < missions.length; i++) {
      const m = missions[i];
      sig += `|${m.id}:${m.progress}:${m.completed ? 1 : 0}:${m.shortTitle}`;
    }
    if (sig === this.lastMissionsSignature) return;
    this.lastMissionsSignature = sig;

    if (this.hudRankLabelEl) {
      this.hudRankLabelEl.textContent = rank.fullLabel;
    }
    if (this.dockRankTitleEl) {
      this.dockRankTitleEl.textContent = t('hud.surfChallengesRank', { rank: rank.fullLabel });
    }

    const html = missions
      .map((m) => {
        const check = m.completed ? '☑️' : '⬜';
        const progStr = m.completed
          ? doneText
          : `${formatNum(m.progress)}/${formatNum(m.target)}${m.unit ? ' ' + m.unit : ''}`;
        return `
          <div class="hud-mission-item ${m.completed ? 'done' : ''}">
            <span>${check} ${m.shortTitle}</span>
            <span class="hud-mission-prog">${progStr}</span>
          </div>
        `.trim();
      })
      .join('');

    if (this.hudMissionsListEl) {
      this.hudMissionsListEl.innerHTML = html;
    }
    if (this.dockMissionsListEl) {
      this.dockMissionsListEl.innerHTML = html;
    }
  }

  public showMissionToast(text: string): void {
    if (!this.missionToastEl) return;
    this.missionToastEl.textContent = text;
    this.missionToastEl.classList.add('visible');
    if (this.missionToastTimeout !== null) {
      window.clearTimeout(this.missionToastTimeout);
    }
    this.missionToastTimeout = window.setTimeout(() => {
      this.missionToastEl?.classList.remove('visible');
    }, 3400);
  }

  public openSessionSummary(
    summary: SessionSummaryData,
    onRetry: () => void,
    onGarage: () => void,
    onOpenLeaderboard?: (park: LeaderboardPark) => void
  ): void {
    if (!this.summaryModalEl) return;
    this.summaryRetryCallback = onRetry;
    this.summaryGarageCallback = onGarage;
    this.summaryOpenLeaderboardCallback = onOpenLeaderboard ?? null;

    const parkId: ValidLeaderboardPark = isLeaderboardParkId(summary.parkId)
      ? summary.parkId
      : 'im_gefilde';
    this.summaryCurrentScore = Math.max(0, Math.round(summary.score));
    this.summaryCurrentParkId = parkId;

    const iconEl = document.getElementById('summary-medal-icon');
    const titleEl = document.getElementById('summary-medal-title');
    const hsBadgeEl = document.getElementById('summary-highscore-badge');
    const scoreEl = document.getElementById('summary-final-score');
    const comboEl = document.getElementById('summary-best-combo');
    const pretzelsEl = document.getElementById('summary-pretzels');
    const nearMissEl = document.getElementById('summary-nearmiss-box');
    const rankEl = document.getElementById('summary-rank-label');
    const missionsListEl = document.getElementById('summary-missions-list');

    if (iconEl) iconEl.textContent = summary.medal.icon;
    if (titleEl) titleEl.textContent = summary.medal.label;
    if (hsBadgeEl) hsBadgeEl.classList.toggle('hidden', !summary.isNewHighScore);
    if (scoreEl) scoreEl.textContent = formatNum(summary.score);
    if (comboEl) comboEl.textContent = formatNum(summary.bestCombo);
    const isTacoSummary = summary.parkId === 'pacifica_bowl';
    const isTapeSummary = summary.parkId === 'dogtown_pool';
    if (this.summaryPretzelsLabelEl) {
      const summaryKey: TranslationKey = isTacoSummary
        ? 'summary.tacos'
        : isTapeSummary
          ? 'summary.tapes'
          : 'summary.pretzels';
      this.summaryPretzelsLabelEl.setAttribute('data-i18n', summaryKey);
      this.summaryPretzelsLabelEl.textContent = t(summaryKey);
    }
    if (pretzelsEl) {
      const summaryIcon = isTacoSummary ? '🌮' : isTapeSummary ? '📼' : '🥨';
      pretzelsEl.textContent = `${summaryIcon} ${summary.pretzels}/5`;
    }
    if (nearMissEl) nearMissEl.textContent = summary.nearMissHint;
    if (rankEl) rankEl.textContent = summary.rank.fullLabel;

    if (missionsListEl) {
      const completeText = t('summary.missionComplete');
      missionsListEl.innerHTML = summary.missions
        .map((m) => {
          const pct = Math.min(100, Math.round((m.progress / Math.max(1, m.target)) * 100));
          const check = m.completed ? '☑️' : '⬜';
          const progStr = m.completed
            ? completeText
            : `${formatNum(m.progress)} / ${formatNum(m.target)}${m.unit ? ' ' + m.unit : ''}`;
          return `
            <div class="summary-mission-card ${m.completed ? 'done' : ''}">
              <div class="summary-mission-top">
                <span>${check} ${m.title}</span>
                <span>${progStr}</span>
              </div>
              <div class="summary-mission-bar-bg">
                <div class="summary-mission-bar-fill" style="width:${pct}%"></div>
              </div>
            </div>
          `.trim();
        })
        .join('');
    }

    const savedName = getPlayerName();
    if (this.summaryPlayerInputEl) {
      this.summaryPlayerInputEl.value = savedName;
    }

    const token = ++this.summaryLbToken;
    this.summaryModalEl.classList.remove('hidden');

    // Ask for a rider name here, after a run. Highlight only: autofocus would swallow the
    // Space / Enter retry shortcut and catch keys still held when the clock runs out.
    const needsName = savedName.length < 2 && this.summaryCurrentScore > 0;
    const nameForm = this.summaryPlayerInputEl?.parentElement;
    nameForm?.classList.toggle('needs-name', needsName);
    const scrollEl = this.summaryModalEl.querySelector('.summary-body-scroll');
    if (scrollEl) scrollEl.scrollTop = 0;
    if (needsName) nameForm?.scrollIntoView({ block: 'nearest' });

    if (savedName.length >= 2 && this.summaryCurrentScore > 0) {
      void this.submitAndRefreshSummaryLeaderboard(
        savedName,
        this.summaryCurrentScore,
        parkId,
        token
      );
    } else {
      this.setSummaryLbStatus(
        this.summaryCurrentScore > 0
          ? t('summary.lbEnterName')
          : t('summary.lbNeedScore'),
        ''
      );
      void this.refreshSummaryLeaderboard(parkId, savedName, token);
    }
  }

  private setSummaryLbStatus(text: string, variant: '' | 'success' | 'error'): void {
    if (!this.summaryLbStatusEl) return;
    this.summaryLbStatusEl.textContent = text;
    this.summaryLbStatusEl.className = variant ? `summary-lb-status ${variant}` : 'summary-lb-status';
  }

  private async handleSummaryScoreSubmit(): Promise<void> {
    if (!this.summaryPlayerInputEl) return;
    const cleanName = setPlayerName(this.summaryPlayerInputEl.value);
    this.summaryPlayerInputEl.value = cleanName;

    const landingInput = document.getElementById('landing-player-name') as HTMLInputElement | null;
    if (landingInput) {
      landingInput.value = cleanName;
    }

    if (cleanName.length < 2) {
      this.setSummaryLbStatus(t('summary.lbNameMinError'), 'error');
      this.summaryPlayerInputEl.focus();
      return;
    }
    if (this.summaryCurrentScore <= 0) {
      this.setSummaryLbStatus(t('summary.lbScoreMinError'), 'error');
      return;
    }

    this.summaryPlayerInputEl.parentElement?.classList.remove('needs-name');
    const token = ++this.summaryLbToken;
    await this.submitAndRefreshSummaryLeaderboard(
      cleanName,
      this.summaryCurrentScore,
      this.summaryCurrentParkId,
      token
    );
  }

  private async submitAndRefreshSummaryLeaderboard(
    name: string,
    score: number,
    parkId: ValidLeaderboardPark,
    token: number
  ): Promise<void> {
    if (this.summarySubmitBtnEl) {
      this.summarySubmitBtnEl.disabled = true;
    }
    this.setSummaryLbStatus(t('summary.lbSaving'), '');

    const result = await submitScore(name, score, parkId);
    if (token !== this.summaryLbToken) return;

    if (this.summarySubmitBtnEl) {
      this.summarySubmitBtnEl.disabled = false;
    }

    if (!result.ok) {
      this.setSummaryLbStatus(result.error || t('summary.lbSaveFailed'), 'error');
      await this.refreshSummaryLeaderboard(parkId, name, token);
      return;
    }

    const rankText = result.rank !== null ? t('summary.lbRank', { rank: result.rank }) : t('summary.lbSaved');
    const bestText = formatNum(result.bestScore);
    const newBestTag = result.isNewBest ? t('summary.lbNewBest') : '';
    const sourceTag = result.source === 'local' ? t('summary.lbLocalTag') : '';
    this.setSummaryLbStatus(
      t('summary.lbBestLine', { rankText, bestText, newBestTag, sourceTag }),
      'success'
    );

    await this.refreshSummaryLeaderboard(parkId, result.name, token);
  }

  private async refreshSummaryLeaderboard(
    parkId: ValidLeaderboardPark,
    highlightName: string,
    token: number
  ): Promise<void> {
    if (!this.summaryLbListEl) return;
    const { entries } = await fetchLeaderboard(parkId, 5);
    if (token !== this.summaryLbToken) return;
    this.renderSummaryLeaderboardRows(entries, highlightName);
  }

  private renderSummaryLeaderboardRows(entries: LeaderboardEntry[], highlightName: string): void {
    if (!this.summaryLbListEl) return;
    this.summaryLbListEl.innerHTML = '';

    if (entries.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'summary-lb-status';
      emptyEl.textContent = t('summary.lbEmpty');
      this.summaryLbListEl.appendChild(emptyEl);
      return;
    }

    const target = highlightName.trim().toLowerCase();
    for (const entry of entries) {
      const row = document.createElement('div');
      const isMe = target.length >= 2 && entry.name.toLowerCase() === target;
      row.className = `summary-lb-row${isMe ? ' is-me' : ''}`;

      const rankEl = document.createElement('span');
      rankEl.className = 'summary-lb-row-rank';
      rankEl.textContent =
        entry.rank === 1
          ? '🥇'
          : entry.rank === 2
            ? '🥈'
            : entry.rank === 3
              ? '🥉'
              : `#${entry.rank}`;

      const nameEl = document.createElement('span');
      nameEl.className = 'summary-lb-row-name';
      nameEl.textContent = entry.name;

      const scoreEl = document.createElement('span');
      scoreEl.className = 'summary-lb-row-score';
      scoreEl.textContent = entry.score.toLocaleString();

      row.append(rankEl, nameEl, scoreEl);
      this.summaryLbListEl.appendChild(row);
    }
  }

  public closeSessionSummary(): void {
    this.summaryModalEl?.classList.add('hidden');
  }

  public isSummaryModalOpen(): boolean {
    return Boolean(this.summaryModalEl && !this.summaryModalEl.classList.contains('hidden'));
  }

  public setControlMode(mode: DriveControlMode): void {
    this.controlMode = mode;
    if (this.btnControlsEl) {
      this.btnControlsEl.textContent =
        mode === 'arrows' ? t('dock.ctrlArrows') : t('dock.ctrlWasd');
      this.btnControlsEl.classList.toggle('active-auto', mode === 'wasd');
    }
    this.renderDockCheatSheet();
  }

  public renderDockCheatSheet(): void {
    if (this.tricksListEl) {
      const kbHtml =
        this.controlMode === 'arrows'
          ? `
          <div class="trick-row"><span class="key">C</span><span class="trick-name">Smart Surf Trick</span><span class="trick-how">${t('dock.trickSmart')}</span></div>
          <div class="trick-row"><span class="key">Q</span><span class="trick-name">Snap</span><span class="trick-how">${t('dock.trickSnap')}</span></div>
          <div class="trick-row"><span class="key">W</span><span class="trick-name">Layback</span><span class="trick-how">${t('dock.trickLayback')}</span></div>
          <div class="trick-row"><span class="key">A</span><span class="trick-name">Bertslide</span><span class="trick-how">${t('dock.trickBert')}</span></div>
          <div class="trick-row"><span class="key">S</span><span class="trick-name">FS Reverse 360</span><span class="trick-how">${t('dock.trickReverse')}</span></div>
          <div class="trick-row"><span class="key">␣</span> / <span class="key">I</span><span class="trick-name">Indy Grab</span><span class="trick-how">${t('dock.trickIndy')}</span></div>
        `.trim()
          : `
          <div class="trick-row"><span class="key">C</span><span class="trick-name">Smart Surf Trick</span><span class="trick-how">${t('dock.trickSmart')}</span></div>
          <div class="trick-row"><span class="key">O</span><span class="trick-name">Snap</span><span class="trick-how">${t('dock.trickSnap')}</span></div>
          <div class="trick-row"><span class="key">P</span><span class="trick-name">Layback</span><span class="trick-how">${t('dock.trickLayback')}</span></div>
          <div class="trick-row"><span class="key">K</span><span class="trick-name">Bertslide</span><span class="trick-how">${t('dock.trickBert')}</span></div>
          <div class="trick-row"><span class="key">L</span><span class="trick-name">FS Reverse 360</span><span class="trick-how">${t('dock.trickReverse')}</span></div>
          <div class="trick-row"><span class="key">␣</span> / <span class="key">I</span><span class="trick-name">Indy Grab</span><span class="trick-how">${t('dock.trickIndy')}</span></div>
        `.trim();

      const mobileHtml = `
        <div class="trick-row"><span class="key">OLLIE</span><span class="trick-name">Ollie (Air)</span><span class="trick-how">${t('dock.mobOllie')}</span></div>
        <div class="trick-row"><span class="key">HOLD OLLIE</span><span class="trick-name">Indy Grab (Air)</span><span class="trick-how">${t('dock.mobIndy')}</span></div>
        <div class="trick-row"><span class="key">TRICK</span><span class="trick-name">360 Spin / Flip (Air)</span><span class="trick-how">${t('dock.mobTrick')}</span></div>
        <div class="trick-row"><span class="key">◀ / ▶ + TRICK</span><span class="trick-name">Bert Slide (Wall)</span><span class="trick-how">${t('dock.mobBert')}</span></div>
        <div class="trick-row"><span class="key">TRICK (COPING)</span><span class="trick-name">Lip Trick / Stall</span><span class="trick-how">${t('dock.mobLip')}</span></div>
        <div class="trick-row"><span class="key">COMPRESS</span><span class="trick-name">Crouch &amp; Speed Pump</span><span class="trick-how">${t('dock.mobCompress')}</span></div>
      `.trim();

      this.tricksListEl.innerHTML = `
        <div id="dock-tricks-keyboard">${kbHtml}</div>
        <div id="dock-tricks-mobile">${mobileHtml}</div>
      `;
    }

    if (this.ridingListEl) {
      const kbHtml =
        this.controlMode === 'arrows'
          ? `
          <div class="ctrl-row"><span class="key">↑</span> ${t('dock.kbPush')}</div>
          <div class="ctrl-row"><span class="key">←</span><span class="key">→</span> ${t('dock.kbCarve')}</div>
          <div class="ctrl-row"><span class="key">↓</span><span class="key">SHIFT</span> ${t('dock.kbCompress')}</div>
          <div class="ctrl-row"><span class="key">ALT</span> ${t('dock.kbBrake')}</div>
          <div class="ctrl-row"><span class="key">␣</span> ${t('dock.kbOllie')}</div>
          <div class="ctrl-row"><span class="key">1</span><span class="key">2</span><span class="key">3</span><span class="key">4/O</span> ${t('dock.kbCam')}</div>
          <div class="ctrl-row"><span class="key">Tab</span> ${t('dock.kbSwitchWasd')}</div>
          <div class="ctrl-row"><span class="key">M</span> ${t('dock.kbMusic')}</div>
        `.trim()
          : `
          <div class="ctrl-row"><span class="key">W</span> ${t('dock.kbPush')}</div>
          <div class="ctrl-row"><span class="key">A</span><span class="key">D</span> ${t('dock.kbCarve')}</div>
          <div class="ctrl-row"><span class="key">S</span><span class="key">SHIFT</span> ${t('dock.kbCompress')}</div>
          <div class="ctrl-row"><span class="key">ALT</span> ${t('dock.kbBrake')}</div>
          <div class="ctrl-row"><span class="key">␣</span> ${t('dock.kbOllie')}</div>
          <div class="ctrl-row"><span class="key">1</span><span class="key">2</span><span class="key">3</span><span class="key">4</span> ${t('dock.kbCam')}</div>
          <div class="ctrl-row"><span class="key">Tab</span> ${t('dock.kbSwitchArrows')}</div>
          <div class="ctrl-row"><span class="key">M</span> ${t('dock.kbMusic')}</div>
        `.trim();

      const mobileHtml = `
        <div class="ctrl-row"><span class="key">◀</span><span class="key">▶</span> ${t('dock.mobRideCarve')}</div>
        <div class="ctrl-row"><span class="key">▲ PUMP</span> ${t('dock.mobRidePump')}</div>
        <div class="ctrl-row"><span class="key">▼ BRAKE</span> ${t('dock.mobRideBrake')}</div>
        <div class="ctrl-row"><span class="key">OLLIE</span> ${t('dock.mobRideOllie')}</div>
        <div class="ctrl-row"><span class="key">TRICK</span> ${t('dock.mobRideTrick')}</div>
        <div class="ctrl-row"><span class="key">COMPRESS</span> ${t('dock.mobRideCompress')}</div>
      `.trim();

      this.ridingListEl.innerHTML = `
        <div id="dock-riding-keyboard">${kbHtml}</div>
        <div id="dock-riding-mobile">${mobileHtml}</div>
      `;
    }
  }

  public updateButtons(
    aspect: AspectMode,
    atmosphere: AtmosphereMode,
    cameraStyle: CameraStyle,
    truckPreset: TruckFeelPreset,
    autoFlow: boolean,
    musicActive = true,
    trackLabel = '1/3'
  ): void {
    this.lastBtnState = {
      aspect,
      atmosphere,
      cameraStyle,
      truckPreset,
      autoFlow,
      musicActive,
      trackLabel,
    };
    this.btnAspectEl.textContent =
      aspect === '9:16' ? t('dock.aspectReel') : t('dock.aspectDesktop');
    this.btnAspectEl.classList.toggle('active-reel', aspect === '9:16');

    if (this.btnAtmosphereEl) {
      this.btnAtmosphereEl.textContent =
        atmosphere === 'golden_hour' ? t('dock.atmosphereGolden') : t('dock.atmosphereNight');
    }

    const camLabels: Record<CameraStyle, string> = {
      follow: t('dock.camFollow'),
      filmer: t('dock.camFilmer'),
      mural: t('dock.camMural'),
      orbit: t('dock.camOrbit'),
    };
    this.btnCameraEl.textContent = camLabels[cameraStyle];

    if (this.btnControlsEl) {
      this.btnControlsEl.textContent =
        this.controlMode === 'arrows' ? t('dock.ctrlArrows') : t('dock.ctrlWasd');
      this.btnControlsEl.classList.toggle('active-auto', this.controlMode === 'wasd');
    }

    const truckLabels: Record<TruckFeelPreset, string> = {
      smooth: t('dock.truckSmooth'),
      balanced: t('dock.truckBalanced'),
      snappy: t('dock.truckSnappy'),
    };
    this.btnTruckFeelEl.textContent = truckLabels[truckPreset];

    this.btnAutoFlowEl.textContent = autoFlow ? t('dock.autoShredOn') : t('dock.manualControl');
    this.btnAutoFlowEl.classList.toggle('active-auto', autoFlow);

    if (this.btnMusicEl) {
      this.btnMusicEl.textContent = musicActive
        ? t('dock.musicTrack', { track: trackLabel })
        : t('dock.musicOff');
      this.btnMusicEl.classList.toggle('active-auto', musicActive);
    }
  }

  public updateQualityButton(
    preset: 'auto' | 'high' | 'medium' | 'low',
    effective: 'high' | 'medium' | 'low'
  ): void {
    this.lastQualityState = { preset, effective };
    if (!this.btnQualityEl) return;
    const labels = {
      auto: t('dock.qualityAuto', { eff: effective.toUpperCase() }),
      high: t('dock.qualityHigh'),
      medium: t('dock.qualityMedium'),
      low: t('dock.qualityLow'),
    };
    this.btnQualityEl.textContent = labels[preset];
    this.btnQualityEl.classList.toggle('active-auto', preset === 'auto');
  }

  public updateTouchButton(enabled: boolean): void {
    this.lastTouchEnabled = enabled;
    if (!this.btnTouchEl) return;
    this.btnTouchEl.textContent = enabled ? t('dock.touchOn') : t('dock.touchOff');
    this.btnTouchEl.classList.toggle('active-auto', enabled);
  }

  public updateFullscreenState(isFs: boolean): void {
    this.lastIsFullscreen = isFs;
    if (this.btnFullscreenEl) {
      this.btnFullscreenEl.textContent = isFs ? t('dock.exitFullscreen') : t('dock.fullscreen');
      this.btnFullscreenEl.classList.toggle('active-auto', isFs);
    }
    if (this.btnHudFullscreenEl) {
      const enterIcon = this.btnHudFullscreenEl.querySelector<HTMLElement>('.fs-icon-enter');
      const exitIcon = this.btnHudFullscreenEl.querySelector<HTMLElement>('.fs-icon-exit');
      if (enterIcon && exitIcon) {
        enterIcon.style.display = isFs ? 'none' : 'block';
        exitIcon.style.display = isFs ? 'block' : 'none';
      }
      this.btnHudFullscreenEl.classList.toggle('active', isFs);
    }
  }

  public updateFPS(fps: number): void {
    if (!this.btnFpsEl || fps === this.lastFpsShown) return;
    this.lastFpsShown = fps;
    this.btnFpsEl.textContent = `📊 ${fps} FPS`;
    if (fps < 45) {
      this.btnFpsEl.style.color = '#ff4d4d';
    } else if (fps < 55) {
      this.btnFpsEl.style.color = '#f2cc26';
    } else {
      this.btnFpsEl.style.color = '#00d6c3';
    }
  }

  private shortenComboTrickName(rawName: string): string {
    const clean = rawName
      .replace(/[⚡🔥⭐🥨🌮]/gu, '')
      .replace(/!+$/g, '')
      .trim()
      .toUpperCase();
    if (clean.includes('SURF-ZONE')) return 'SURF-ZONE';
    if (clean.includes('WALL PUMP')) return 'WALL PUMP';
    if (clean.includes('PUMP')) return 'PUMP';
    if (clean.includes('INDY AIR')) return 'INDY AIR';
    if (clean.includes('INDY GRAB')) return 'INDY GRAB';
    if (clean.includes('SNAP')) return 'LIP SNAP';
    if (clean.includes('REVERSE 360')) return 'FS 360';
    if (clean.includes('BERTSLIDE 180')) return 'BERT 180°';
    if (clean.includes('BERTSLIDE') || clean.includes('BERT SLIDE')) return 'BERT SLIDE';
    if (clean.includes('LAYBACK 180')) return 'LAYBACK 180°';
    if (clean.includes('LAYBACK')) return 'LAYBACK';
    if (clean.includes('LIP RE-ENTRY')) return 'LIP RE-ENTRY';
    if (clean.includes('GRIND')) return 'COPING GRIND';
    return clean.replace(/^PERFECT\s+/, '').slice(0, 16);
  }

  private renderCombo(): void {
    const totalCombo = this.activeComboBase * this.comboMultiplier;
    this.comboPointsEl.textContent = `${formatNum(this.activeComboBase)} × ${this.comboMultiplier} = ${formatNum(totalCombo)}`;
    const len = this.comboManeuvers.length;
    if (len <= 2) {
      this.comboStringEl.textContent = this.comboManeuvers.join(' + ');
    } else {
      const recent = this.comboManeuvers.slice(-2).join(' + ');
      this.comboStringEl.textContent = `+${len - 2} · ${recent}`;
    }
  }

  private bankCombo(): void {
    const landed = this.activeComboBase * this.comboMultiplier;
    this.totalScore += landed;
    if (landed > this.bestCombo) {
      this.bestCombo = landed;
    }
    this.scoreEl.textContent = formatNum(this.totalScore);
    this.bestComboEl.textContent = formatNum(this.bestCombo);
    if (landed > 0) {
      this.flashScoreGold();
    }

    this.activeComboBase = 0;
    this.comboMultiplier = 0;
    this.comboManeuvers = [];
    this.comboTimeout = 0;
    this.setComboBoxActive(false);
  }
}
