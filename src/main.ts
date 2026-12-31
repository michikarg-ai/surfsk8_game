import * as THREE from 'three';
import { ParkSurface } from './physics/ParkSurface';
import { InputState, SurfskateController } from './physics/SurfskateController';
import { SkaterVisuals } from './entities/SkaterVisuals';
import { ImGefildeScene, AtmosphereMode } from './world/ImGefildeScene';
import { CameraStyle, SurfCamera } from './camera/SurfCamera';
import { DriveControlMode, SurfHUD } from './ui/SurfHUD';
import { LandingPage, SkateparkLocation } from './ui/LandingPage';
import { TouchControls } from './ui/TouchControls';
import { FirstRunTutorial } from './ui/FirstRunTutorial';
import { FirstRunDrill } from './ui/FirstRunDrill';
import { SurfAudio } from './audio/SurfAudio';
import { PretzelCollectibles } from './world/PretzelCollectibles';
import { FlowLineChallenge } from './world/FlowLineChallenge';
import { AirportFlyover } from './world/AirportFlyover';
import { PacificPelicanFlyover } from './world/PacificPelicanFlyover';
import { PacificDolphinPod } from './world/PacificDolphinPod';
import { PacificBeachLife } from './world/PacificBeachLife';
import { PacificaDressing } from './world/PacificaDressing';
import { PacificSwellEvent, PacificSwellFrameState } from './world/PacificSwellEvent';
import { PacificTacoChefQuest } from './world/PacificTacoChefQuest';
import { DogtownNeighborEvent } from './world/DogtownNeighborEvent';
import { DogtownPlay } from './world/DogtownPlay';
import { NazareBigWaves } from './world/NazareBigWaves';
import { createFarolPlazaLife, FarolPlazaLifeHandle } from './world/FarolPlazaLife';
import { createFarolWaveWatchers, FarolWaveWatchersHandle } from './world/FarolWaveWatchers';
import { createFarolAtmosphere, FarolAtmosphereHandle } from './world/FarolAtmosphere';
import { FAROL_FEATURES, FAROL_ROAD, roadBankY, roadGradeY, roadToWorld, worldToRoad } from './world/FarolRoad';
import {
  createFarolDownhillRace,
  farolRaceFinishText,
  FarolDownhillRaceHandle,
} from './world/FarolDownhillRace';
import { createFarolWaveBurst, FarolWaveBurstHandle } from './world/FarolWaveBurst';
import { createFarolEventsAndQuest, FarolCoverChallengeId, FarolEventsHandle } from './world/FarolEventsAndQuest';
import { FarolCoverShoot } from './world/FarolCoverShoot';
import { ScooterRiderNPC } from './world/ScooterRiderNPC';
import { HotSpotZone } from './world/HotSpotZone';
import { CrewNpcId, CrewParkId, ParkCrewEncounters } from './world/ParkCrewEncounters';
import { AfterHoursWanted, WantedParkId } from './world/AfterHoursWanted';
import { GameModeId, SurfProgression } from './progression/SurfProgression';
import { getBoardById } from './config/SurfBoards';
import { inject, track } from '@vercel/analytics';
import { applyDomTranslations, formatNum, onLangChange, t, TranslationKey } from './i18n/i18n';
import { prewarm } from './render/prewarm';
import type { PerfRecorder } from './utils/perfRecorder';
import { AutoQualityGovernor } from './utils/autoQuality';
import { IS_PHONE } from './utils/device';
import { CrowdDetail, drawSinglePass } from './render/CrowdDetail';
import { PostFX } from './render/PostFX';
import { saveTruckFeel, stepTruckFeel, type TruckFeelPreset } from './config/TruckFeel';

// Initialize Vercel Web Analytics
inject();

export type GraphicsPreset = 'auto' | 'high' | 'medium' | 'low';
export type EffectiveQuality = 'high' | 'medium' | 'low';

/** Saved graphics preset; anything missing or unknown means 'auto'. */
function loadGraphicsPreset(): GraphicsPreset {
  const saved = localStorage.getItem('surfsk8.graphicsPreset');
  return saved === 'high' || saved === 'medium' || saved === 'low' ? saved : 'auto';
}

class SurfskateMunichGame {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  public postFX: PostFX;
  private crowdDetail: CrowdDetail;
  private viewportContainer: HTMLElement;
  public parkSurface: ParkSurface;
  public controller: SurfskateController;
  public skaterVisuals: SkaterVisuals;
  public worldScene: ImGefildeScene;
  public surfCamera: SurfCamera;
  public hud: SurfHUD;
  public landingPage: LandingPage;
  public touchControls: TouchControls;
  public tutorial: FirstRunTutorial;
  public firstRunDrill: FirstRunDrill;
  private forceStartTutorialOnDropIn = false;
  public audio = new SurfAudio();
  public pretzels: PretzelCollectibles;
  public flowLine: FlowLineChallenge;
  public airportFlyover: AirportFlyover;
  public pelicanFlyover: PacificPelicanFlyover;
  public dolphinPod: PacificDolphinPod;
  public beachLife: PacificBeachLife;
  public pacificaDressing: PacificaDressing;
  public pacificSwellEvent: PacificSwellEvent;
  public tacoChefQuest: PacificTacoChefQuest;
  public dogtownNeighbor: DogtownNeighborEvent;
  /** Pool spots, garden things and surprise encounters; exists only in Dogtown Backyard */
  public dogtownPlay: DogtownPlay | null = null;
  public nazareBigWaves: NazareBigWaves;
  private farolPlazaLife: FarolPlazaLifeHandle | null = null;
  public farolWaveWatchers: FarolWaveWatchersHandle | null = null;
  public farolAtmosphere: FarolAtmosphereHandle | null = null;
  public farolEvents: FarolEventsHandle | null = null;
  public coverShoot!: FarolCoverShoot;
  /** Total time the picture stood still behind a magazine cover; keeps timeSec continuous. */
  private coverHoldMs = 0;
  public farolRace: FarolDownhillRaceHandle | null = null;
  public farolWaveBurst: FarolWaveBurstHandle | null = null;
  private farolSkyDeckCooldown = 0;
  private farolRescueGapCooldown = 0;
  private farolRescueTakeoffArmed = false;
  private farolRescueGapPassedOver = false;
  private farolCabRoofCooldown = 0;
  private readonly farolRoadCoord = { s: 0, d: 0 };
  public scooterRider: ScooterRiderNPC;
  public hotSpotZone: HotSpotZone;
  public parkCrew: ParkCrewEncounters;
  public afterHoursWanted: AfterHoursWanted;
  private inOutlawSpotlight = false;
  public progression: SurfProgression;
  public gameMode: GameModeId = 'jam';
  private summaryShownForSession = false;
  private pendingLockedBoardToast: string | null = null;
  private assetsInitialized = false;

  public controlMode: DriveControlMode =
    (localStorage.getItem('surfsk8.controlMode') as DriveControlMode) || 'arrows';
  public keys = new Set<string>();
  private autoFlowEnabled = false;
  private lastTime = performance.now();
  private lastPumpEventSeq = 0;
  private lastKickPushSoundSeq = 0;

  private graphicsPreset: GraphicsPreset = loadGraphicsPreset();
  private effectiveQuality: EffectiveQuality =
    this.graphicsPreset === 'auto' ? 'high' : this.graphicsPreset;
  private readonly autoQuality = new AutoQualityGovernor(
    IS_PHONE,
    () => window.devicePixelRatio || 1,
    window.localStorage
  );
  private lastFrame = 0;
  private wasInGarage = true;
  /** Only with ?perf=1 */
  private perf: PerfRecorder | null = null;
  private fpsDisplayTimer = 0;

  // SNAP slow-motion state (real seconds remaining)
  private slowMoTimer = 0;
  private readonly slowMoDuration = 1.2;
  private readonly slowMoScale = 0.22;

  // Jetwash Stunt cooldown & cinematic slow-mo pulse state (real seconds remaining)
  private jetwashCooldown = 0;
  private readonly jetwashCooldownDuration = 15.0;
  private jetwashSlowMoTimer = 0;
  private readonly jetwashSlowMoDuration = 0.35;
  private readonly jetwashSlowMoScale = 0.28;
  private crowdHypeQuoteIdx: Record<CrewNpcId, number> = { sepp: 0, michi: 0, kai: 0 };

  // Pacifica Beach Bowl stunt cooldowns, pool transfer tracking & Big Swell slow-mo pulse
  private barrelSlowMoTimer = 0;
  private readonly barrelSlowMoDuration = 0.55;
  private readonly barrelSlowMoScale = 0.28;
  private tileSlashCooldown = 0;
  private poolTransferCooldown = 0;
  private pacificaCrowdHypeCooldown = 0;
  private airTakeoffPoolId: string | null = null;
  private lastPacificaPoolId: string | null = null;
  private lastPoolSeenTimer = 0;
  private parkSwitchToken = 0;
  private loadedParkId: string | null = null;
  private pendingParkId: string | null = null;
  private isParkSwitching = false;
  private isWaitingForParkLoad = false;
  private activeParkSwitchPromise: Promise<void> | null = null;
  private shadersWarmedForParkToken = -1;
  private webglContextLost = false;

  // Exact LiDAR/DOP20 Waypoints around Skatepark "Im Gefilde" for Auto-Shred / Instagram Reel Filmer
  private readonly flowWaypoints = [
    new THREE.Vector2(7.6, -0.8), // Central "Fuck Scooters" Volcano Dome
    new THREE.Vector2(-5.5, -7.0), // NW Upper Spine Roller
    new THREE.Vector2(-6.0, -12.5), // NW Over-Vert Cradle Bowl
    new THREE.Vector2(-9.2, -0.5), // NW Lower Spine Roller
    new THREE.Vector2(0.8, 11.2), // South Clover Bowl Pocket
    new THREE.Vector2(11.6, 14.2), // South-East Deep Bowl Pocket
    new THREE.Vector2(16.2, 4.6), // East Sunset Palm-Tree Mural Wall
  ];
  private currentWaypointIdx = 0;

  constructor() {
    this.viewportContainer = document.getElementById('viewport-frame')!;

    this.renderer = new THREE.WebGLRenderer({
      // Phones draw straight to the canvas; elsewhere PostFX has its own anti-aliased target
      antialias: IS_PHONE,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.domElement.tabIndex = 0;
    this.viewportContainer.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.postFX = new PostFX(this.renderer, this.scene);
    this.parkSurface = new ParkSurface();
    this.controller = new SurfskateController(this.parkSurface);
    this.controller.onBail = (reason: string) => {
      this.audio.playBailSound();
      this.surfCamera.triggerBailShake(0.38, 0.24);
      this.hud.showBailBanner('WIPEOUT!');
      try {
        track('wipeout', { reason });
      } catch {}
    };
    this.worldScene = new ImGefildeScene(this.scene, this.renderer);
    this.skaterVisuals = new SkaterVisuals(this.scene);
    this.surfCamera = new SurfCamera(this.renderer.domElement, this.parkSurface);

    this.touchControls = new TouchControls({
      frameElement: this.viewportContainer,
      onPause: () => this.pauseGameAndOpenLanding(),
      getSurfTricksEligibility: () => ({
        canSnap: this.controller.snapWindow === 'READY',
        canBert: this.controller.canPerformBertSlide(),
        canLayback: this.controller.canPerformLayback(),
        canReverse: this.controller.canPerformReverse(),
      }),
    });
    if (TouchControls.isTouchDevice()) {
      document.body.classList.add('has-touch-controls');
    }

    this.hud = new SurfHUD({
      onToggleAspect: () => this.toggleAspectMode(),
      onToggleAtmosphere: () => this.toggleAtmosphereMode(),
      onCycleCamera: () => this.cycleCameraStyle(),
      onCycleTruckFeel: () => this.cycleTruckFeel(),
      onToggleAutoFlow: () => this.toggleAutoFlow(),
      onResetSession: () => this.resetSession(),
      onToggleMusic: () => this.toggleMusic(),
      onCycleQuality: () => this.cycleGraphicsQuality(),
      onToggleControlMode: () => this.toggleControlMode(),
      onToggleTouchControls: () => this.toggleTouchControls(),
      onToggleFullscreen: () => this.toggleFullscreen(),
    });
    this.hud.setControlMode(this.controlMode);
    this.hud.onSessionComplete = () => {
      this.showSessionSummaryModal();
    };
    this.progression = new SurfProgression();
    this.progression.onMissionCompleted = (mission) => {
      this.hud.showMissionToast(t('hud.missionCompleteToast', { title: mission.shortTitle }));
      this.syncProgressionUI();
    };
    this.progression.onRankUp = (newRank) => {
      this.hud.showMissionToast(t('hud.rankUpToast', { rank: newRank.fullLabel }));
      this.hud.showTrickBanner(t('hud.rankUpBanner', { title: newRank.title }), true);
      this.syncProgressionUI();
    };

    this.pretzels = new PretzelCollectibles(this.scene, this.hud, this.audio);
    this.flowLine = new FlowLineChallenge(this.scene, this.parkSurface, this.hud, this.audio);
    this.flowLine.onWarmupNeeded = () => {
      if (!this.assetsInitialized) return;
      this.warmUpShaders();
    };
    this.flowLine.onRecordingStateChange = () => {
      this.syncFlowRecorderUI();
    };
    (this.flowLine as unknown as {
      onLineCompleted?: (tier: number, elapsedSec: number, bonusPoints: number) => void;
    }).onLineCompleted = (tier: number) => {
      this.progression.onFlowLineCompleted();
      this.syncProgressionUI();
      if (this.gameMode === 'flow_cup' && tier < 2) {
        (this.flowLine as unknown as { setTier?: (t: 0 | 1 | 2) => void }).setTier?.(
          (tier + 1) as 0 | 1 | 2
        );
      }
    };

    this.crowdDetail = new CrowdDetail(
      this.scene,
      (mesh) => isBelow(mesh, this.skaterVisuals.root),
      (mesh) => isBelow(mesh, this.flowLine.group) // the ghost rider shows and hides itself
    );

    this.hotSpotZone = new HotSpotZone(this.scene, this.parkSurface);

    this.airportFlyover = new AirportFlyover(this.scene, this.audio);
    this.pelicanFlyover = new PacificPelicanFlyover(this.scene);
    this.pelicanFlyover.onFlyoverStart = () => this.audio.playPelicanCall();
    this.dolphinPod = new PacificDolphinPod(this.scene);
    this.beachLife = new PacificBeachLife(this.scene);
    this.pacificaDressing = new PacificaDressing(this.scene);
    this.pacificSwellEvent = new PacificSwellEvent(this.scene);
    this.tacoChefQuest = new PacificTacoChefQuest(this.scene, this.parkSurface);
    this.dogtownNeighbor = new DogtownNeighborEvent(this.scene, this.parkSurface);
    this.nazareBigWaves = new NazareBigWaves(this.scene);
    this.hud.setOnChefBriefingAccept(() => this.acceptLiveQuestBriefing());
    this.scooterRider = new ScooterRiderNPC(this.scene, this.parkSurface, this.hud, this.audio);
    this.landingPage = new LandingPage(
      this.parkSurface,
      () => {
        void this.startGameplayWhenReady();
      },
      (modelUrl, skater) => {
        void this.skaterVisuals.load(modelUrl);
        if (skater) {
          this.controller.setSkaterStats(skater.stats);
        }
      },
      (park) => {
        void this.switchPark(park);
      },
      (board) => {
        this.controller.setBoardSpec(board);
        this.skaterVisuals.setBoardSpec(board);
      }
    );
    this.landingPage.onSelectTruckFeel = (preset) => this.setTruckFeel(preset);
    this.landingPage.onLockedBoardFallback = (lockedBoard, activeBoard) => {
      this.pendingLockedBoardToast = t('board.lockedFallbackToast', {
        locked: lockedBoard.name,
        active: activeBoard.name,
      });
    };
    this.tutorial = new FirstRunTutorial({
      getControlMode: () => this.controlMode,
      isTouchDevice: () => this.touchControls.isEnabled,
      onStart: () => {
        this.syncSessionTimerPause();
        document.body.classList.add('tutorial-active', 'tutorial-focus-mode');
        if (!this.landingPage.isVisible) {
          this.touchControls.setVisible(true);
        }
      },
      onStepComplete: () => {
        this.audio.playManeuverChime();
      },
      onAllStepsComplete: () => {
        this.audio.playPretzelPickup(true);
      },
      onComplete: () => {
        // Finished or skipped (not merely aborted): the quick drill must not follow on the next run
        if (this.tutorial.hasSeen()) {
          this.firstRunDrill.markDone();
        }
        this.syncSessionTimerPause();
        document.body.classList.remove('tutorial-active', 'tutorial-focus-mode');
      },
    });
    this.firstRunDrill = new FirstRunDrill({
      getControlMode: () => this.controlMode,
      isTouchDevice: () => this.touchControls.isTouchActive(),
      onPumpTick: () => {
        this.audio.playManeuverChime();
      },
      onStep1Complete: () => {
        this.audio.playManeuverChime();
      },
      onComplete: () => {
        this.audio.playPretzelPickup(true);
        this.syncSessionTimerPause(); // the drill is over: unpause so the reward counts
        this.hud.addBonusScore(500);
      },
    });
    this.controller.setSkaterStats(this.landingPage.getSelectedSkater().stats);
    this.landingPage.onCycleQuality = () => this.cycleGraphicsQuality();
    this.landingPage.onToggleFullscreen = () => this.toggleFullscreen();
    this.landingPage.onToggleSound = () => this.toggleMusic();
    this.landingPage.onOpenTutorial = () => {
      if (this.landingPage.isVisible) {
        this.forceStartTutorialOnDropIn = true;
        this.landingPage.startGame();
      } else {
        this.tutorial.open();
      }
    };
    this.landingPage.onSelectGameMode = (mode) => {
      this.gameMode = mode;
    };
    this.gameMode = this.landingPage.getSelectedGameMode();
    const initialParkId = this.landingPage.getSelectedPark().id;
    const initialSpecialParkId = this.normalizeSpecialParkId(initialParkId);
    const initialAtmosphere: AtmosphereMode =
      initialParkId === 'airport_skatepark' ||
      initialParkId === 'pacifica_bowl' ||
      initialParkId === 'dogtown_pool' ||
      initialParkId === 'nazare_farol'
        ? 'golden_hour'
        : 'night';
    this.worldScene.setAtmosphereMode(initialAtmosphere);
    this.pelicanFlyover.setEnabled(this.landingPage.getSelectedPark().id === 'pacifica_bowl');
    this.dolphinPod.setPark(initialParkId);
    this.beachLife.setEnabled(this.landingPage.getSelectedPark().id === 'pacifica_bowl');
    this.pacificSwellEvent.setEnabled(this.landingPage.getSelectedPark().id === 'pacifica_bowl');
    this.tacoChefQuest.setEnabled(this.landingPage.getSelectedPark().id === 'pacifica_bowl');
    this.dogtownNeighbor.setEnabled(this.landingPage.getSelectedPark().id === 'dogtown_pool');
    this.nazareBigWaves.setEnabled(initialParkId === 'nazare_farol');
    this.syncFarolPlazaLife(initialParkId);
    this.parkCrew = new ParkCrewEncounters(this.scene, this.parkSurface, initialSpecialParkId);
    this.parkCrew.rootGroup.visible =
      initialParkId !== 'dogtown_pool' && initialParkId !== 'nazare_farol';
    this.afterHoursWanted = new AfterHoursWanted(this.scene, this.parkSurface, initialSpecialParkId);
    this.afterHoursWanted.setNightMode(initialAtmosphere === 'night');
    this.hud.setParkTheme(initialSpecialParkId);
    this.progression.setPark(initialSpecialParkId);
    this.syncProgressionUI();
    const initialBoard = this.landingPage.getSelectedUnlockedBoard();
    this.controller.setBoardSpec(initialBoard);
    this.skaterVisuals.setBoardSpec(initialBoard);

    this.audio.onTrackChange = () => {
      this.syncHUDButtons();
    };

    this.followGovernor(initialParkId);
    this.applyEffectiveQuality();
    this.coverShoot = new FarolCoverShoot({
      renderer: this.renderer,
      scene: this.scene,
      rider: this.skaterVisuals,
      liveCamera: this.surfCamera.camera,
      controller: this.controller,
      groundAt: (x, z) => this.parkSurface.evaluateHeight(x, z),
      overlayParent: this.viewportContainer,
      getFlashLight: () =>
        (this.farolEvents?.group.getObjectByProperty('isPointLight', true) as THREE.PointLight) ?? null,
      adaptDetail: (camera, height) => this.updateDetail(camera, height, true),
      getMood: () => this.worldScene.mode,
      getQuality: () => this.effectiveQuality,
      getRiderName: () => this.landingPage.getSelectedSkaterName(),
      isSwellRush: () => this.farolEvents?.getSwellState().phase === 'rush',
      isBriefing: () => this.farolEvents?.getQuestSnapshot().isBriefingOpen ?? false,
      isSessionOver: () => this.hud.sessionEnded,
      canOpen: () => !this.landingPage.isVisible && this.isGameplayActive(),
      onOpen: () => {
        this.keys.clear();
        this.hud.setDockOpen(false);
        this.touchControls.setVisible(false);
        this.audio.stopSurfskateAudio();
        this.audio.pause();
      },
      onClose: () => {
        this.keys.clear();
        this.audio.resume();
        this.touchControls.setVisible(true);
        // Roll back in through a short slow motion instead of a cold start at full speed
        this.slowMoTimer = Math.max(this.slowMoTimer, 0.4);
        this.focusGameSurface(false);
      },
    });
    this.bindEvents();
    this.handleResize();
    this.syncHUDButtons();
    applyDomTranslations(document);
    onLangChange(() => {
      this.dogtownPlay?.refreshLanguage();
      this.progression.refreshMissionTexts();
      this.syncProgressionUI();
      this.syncHUDButtons();
      this.syncFullscreenUI();
      this.tutorial.refresh();
    });
    this.initAssets();
  }

  private applyLoadedParkState(parkId: string): void {
    if (parkId === 'airport_skatepark') {
      this.controller.setSpawn(2.94, 11.32, -0.175);
    } else if (parkId === 'pacifica_bowl') {
      this.controller.setSpawn(15.5, -18.8, 2.88);
    } else if (parkId === 'dogtown_pool') {
      this.controller.setSpawn(12.6, -7.2, 2.35);
    } else if (parkId === 'nazare_farol') {
      // Village street at the top of Estrada do Farol, facing down the road
      const top = roadToWorld(FAROL_ROAD.sSpawn, 0);
      this.controller.setSpawn(top.x, top.z, top.heading);
    } else {
      this.controller.setSpawn(15.2, 4.2, 1.38);
    }
    this.pelicanFlyover.setEnabled(parkId === 'pacifica_bowl');
    this.dolphinPod.setPark(parkId);
    this.beachLife.setEnabled(parkId === 'pacifica_bowl');
    this.pacificaDressing.setEnabled(parkId === 'pacifica_bowl');
    this.pacificSwellEvent.setEnabled(parkId === 'pacifica_bowl');
    this.tacoChefQuest.setEnabled(parkId === 'pacifica_bowl');
    this.dogtownNeighbor.setEnabled(parkId === 'dogtown_pool');
    this.nazareBigWaves.setEnabled(parkId === 'nazare_farol');
    this.syncFarolPlazaLife(parkId, true);
    this.syncDogtownPlay(parkId);
    this.hud.updateTacoQuestStatus(
      parkId === 'dogtown_pool'
        ? this.dogtownNeighbor.getHUDState()
        : this.tacoChefQuest.getHUDState()
    );
    this.resetPacificaStuntState();
    (this.flowLine as unknown as { refreshSurfaceHeights: (parkId?: string) => void }).refreshSurfaceHeights(
      parkId
    );
    this.hotSpotZone.setPark(parkId);
    this.hud.setParkTheme(parkId);
    this.progression.setPark(parkId);
    this.pretzels.setPark(parkId, this.parkSurface);
    this.syncProgressionUI();
    const normParkId = this.normalizeSpecialParkId(parkId);
    const crewNpcId = this.getCrewNpcIdForPark(normParkId);
    this.parkCrew.setPark(normParkId, this.parkSurface);
    this.parkCrew.rootGroup.visible = parkId !== 'dogtown_pool' && parkId !== 'nazare_farol';
    this.crowdDetail.rescan();
    this.afterHoursWanted.setPark(normParkId, this.parkSurface);
    this.afterHoursWanted.setNightMode(this.worldScene.mode === 'night');
    this.inOutlawSpotlight = false;
    this.hud.updateCrewInteract(false, crewNpcId, false);
    this.hud.hideCrewDialogue();
    this.hud.updateCrewQuestPill('idle', crewNpcId, 0, 4);
    this.hud.updateWantedStatus({
      active: this.worldScene.mode === 'night',
      stars: 0,
      inOutlawSpotlight: false,
      bustedProgress: 0,
    });
    this.controller.resetToSpawn();
    this.skaterVisuals.resetTrail();
    this.surfCamera.reset(this.controller);
    if (this.followGovernor(parkId)) this.applyEffectiveQuality();
    else this.renderer.setPixelRatio(this.autoQuality.current.ratio);
    this.syncHUDButtons();
  }

  private setLoadingOverlayVisible(visible: boolean): void {
    const loadingEl = document.getElementById('loading-overlay');
    if (loadingEl) {
      loadingEl.classList.toggle('hidden', !visible);
    }
  }

  private async startGameplayWhenReady(): Promise<void> {
    this.hud.setDockOpen(false);
    if (TouchControls.isTouchDevice() && !this.isFullscreen()) {
      this.toggleFullscreen();
    }
    const selectedPark = this.landingPage.getSelectedPark();
    const needsLoad =
      !this.assetsInitialized ||
      this.isParkSwitching ||
      this.loadedParkId !== selectedPark.id;

    if (needsLoad) {
      this.isWaitingForParkLoad = true;
      this.touchControls.setVisible(false);
      this.setLoadingOverlayVisible(true);
      this.keys.clear();

      if (!this.activeParkSwitchPromise || this.pendingParkId !== selectedPark.id) {
        void this.switchPark(selectedPark);
      }
      while (this.activeParkSwitchPromise) {
        const currentPromise = this.activeParkSwitchPromise;
        try {
          await currentPromise;
        } catch (err) {
          console.error('Error waiting for park load:', err);
          break;
        }
        if (this.landingPage.isVisible) {
          this.isWaitingForParkLoad = false;
          this.setLoadingOverlayVisible(false);
          return;
        }
        const latestPark = this.landingPage.getSelectedPark();
        if (this.loadedParkId === latestPark.id && !this.isParkSwitching) {
          break;
        }
      }
      this.isWaitingForParkLoad = false;
      if (this.landingPage.isVisible) {
        this.setLoadingOverlayVisible(false);
        return;
      }
      this.beginGameplaySession();
      this.setLoadingOverlayVisible(false);
      return;
    }

    this.beginGameplaySession();
  }

  private beginGameplaySession(): void {
    this.gameMode = this.landingPage.getSelectedGameMode();
    const selectedSkater = this.landingPage.getSelectedSkater();
    this.controller.setSkaterStats(selectedSkater.stats);
    const selectedBoard = this.landingPage.getSelectedUnlockedBoard();
    this.controller.setBoardSpec(selectedBoard);
    this.skaterVisuals.setBoardSpec(selectedBoard);
    this.controller.setTruckPreset(this.landingPage.getSelectedTruckFeel());
    void this.skaterVisuals.load(selectedSkater.modelUrl);
    this.resetSession();
    if (this.pendingLockedBoardToast) {
      this.hud.showMissionToast(this.pendingLockedBoardToast);
      this.pendingLockedBoardToast = null;
    }
    if (this.gameMode === 'flow_cup') {
      (this.flowLine as unknown as { setTier?: (t: 0 | 1 | 2) => void }).setTier?.(0);
      this.hud.showTrickBanner(t('hud.flowCupBanner'), true);
    }
    this.audio.resume();
    this.lastTime = performance.now();
    this.touchControls.setVisible(true);
    this.syncHUDButtons();
    this.focusGameSurface(true);
    const isNewPlayer =
      this.tutorial.shouldAutoOpenOnStart() &&
      !this.firstRunDrill.isDone() &&
      !this.progression.hasSavedProgress();
    if (this.forceStartTutorialOnDropIn || isNewPlayer) {
      this.forceStartTutorialOnDropIn = false;
      this.firstRunDrill.hideForLanding();
      this.tutorial.open();
    } else if (this.firstRunDrill.shouldAutoStart()) {
      this.firstRunDrill.start(false);
      this.syncSessionTimerPause();
    }
    try {
      track('game_start', {
        skater: this.landingPage.getSelectedSkaterName(),
        board: selectedBoard.id,
        mode: this.gameMode,
      });
    } catch {}
  }

  private async initAssets(): Promise<void> {
    const token = ++this.parkSwitchToken;
    const initialPark = this.landingPage.getSelectedPark();
    this.pendingParkId = initialPark.id;
    this.isParkSwitching = true;
    try {
      const initialSkater = this.landingPage.getSelectedSkater();
      const [, worldLoaded] = await Promise.all([
        this.parkSurface.loadLidarGrid(
          initialPark.lidarUrl || 'models/airport_skatepark_lidar.json?v=2',
          initialPark.id
        ),
        this.worldScene.load(initialPark.id),
        this.skaterVisuals.load(initialSkater.modelUrl),
        this.landingPage.load(),
      ]);
      if (token === this.parkSwitchToken && worldLoaded) {
        this.applyLoadedParkState(initialPark.id);
        this.loadedParkId = initialPark.id;
      }
    } catch (err) {
      console.error('Error loading GLB/LiDAR assets:', err);
      if (token === this.parkSwitchToken) {
        this.controller.resetToSpawn();
        this.skaterVisuals.resetTrail();
        this.surfCamera.reset(this.controller);
      }
    } finally {
      if (token === this.parkSwitchToken) {
        this.isParkSwitching = false;
      }
    }
    await loadersIdle(LATE_MODELS_MS);
    this.assetsInitialized = true;
    if (token === this.parkSwitchToken) {
      this.warmUpShaders();
      this.shadersWarmedForParkToken = token;
    }
    if (!this.isWaitingForParkLoad) {
      this.setLoadingOverlayVisible(false);
    }
    this.lastTime = performance.now();
    requestAnimationFrame((t) => this.animate(t));

    const params = new URLSearchParams(window.location.search);
    if (params.get('perf') === '1') void this.startPerfRecorder();
    if (params.get('play') === '1') {
      this.landingPage.startGame();
    }
  }

  private async startPerfRecorder(): Promise<void> {
    const { PerfRecorder } = await import('./utils/perfRecorder');
    this.perf = new PerfRecorder({
      renderer: this.renderer,
      getPark: () => this.worldScene.currentParkId,
      getState: () => `${this.effectiveQuality}@${this.renderer.getPixelRatio()}`,
      getShadowDraws: () => this.worldScene.sunShadows.stats.keptDraws,
      isGarage: () => this.landingPage.isVisible,
      watch: [
        { object: this.hud, methods: { showMissionToast: 'toast', showTrickBanner: 'banner', showCrewDialogue: 'dialogue' } },
        { object: this.audio, methods: { playNextTrack: 'next song' } },
        { object: this, methods: { warmUpShaders: 'warm-up', resetSession: 'session reset' } },
      ],
    });
    this.hotSpotZone.onHotSpotActivated = () => this.perf?.mark('hot spot');
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.updateAppDimensions());
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', () => this.updateAppDimensions());
      window.visualViewport.addEventListener('scroll', () => this.updateAppDimensions());
    }
    window.addEventListener('orientationchange', () => {
      setTimeout(() => this.updateAppDimensions(), 100);
      setTimeout(() => this.updateAppDimensions(), 300);
    });
    const handleFsChange = () => this.handleFullscreenChange();
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    window.addEventListener('fullscreenchange', handleFsChange);
    window.addEventListener('webkitfullscreenchange', handleFsChange);
    window.addEventListener('blur', () => this.keys.clear());
    new ResizeObserver(() => this.updateAppDimensions()).observe(this.viewportContainer);
    window.addEventListener('pointerdown', () => this.audio.initOnFirstGesture(), { once: true });

    const focusCanvasOnPointer = () => this.focusGameSurface(true);
    this.renderer.domElement.addEventListener('pointerdown', focusCanvasOnPointer, { passive: true });
    this.renderer.domElement.addEventListener('mousedown', focusCanvasOnPointer, { passive: true });
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.webglContextLost = true;
      console.warn('[SRFSK8] WebGL context lost — pausing render until restored.');
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      this.webglContextLost = false;
      console.info('[SRFSK8] WebGL context restored — reinitializing shadows & shaders.');
      this.worldScene.sunShadows.invalidate(true);
      this.applyEffectiveQuality();
      this.warmUpShaders();
    });

    const focusViewportOnPointer = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable], button, a, label')) {
        return;
      }
      this.focusGameSurface(true);
    };
    this.viewportContainer.addEventListener('pointerdown', focusViewportOnPointer, { passive: true });
    this.viewportContainer.addEventListener('mousedown', focusViewportOnPointer, { passive: true });
    document.addEventListener('visibilitychange', () => {
      this.audio.handleVisibilityChange(!document.hidden);
      if (!document.hidden) {
        this.autoQuality.reset();
      }
    });

    const hudGarageBtn = document.getElementById('btn-hud-garage');
    if (hudGarageBtn) {
      hudGarageBtn.addEventListener('click', () => {
        this.pauseGameAndOpenLanding();
      });
    }
    const dockGarageBtn = document.getElementById('btn-garage');
    if (dockGarageBtn) {
      dockGarageBtn.addEventListener('click', () => {
        this.pauseGameAndOpenLanding();
      });
    }

    const btnFlowRec = document.getElementById('btn-flow-recorder');
    if (btnFlowRec) {
      btnFlowRec.addEventListener('click', () => {
        this.toggleFlowLineRecording();
      });
    }
    const pillDevRec = document.getElementById('hud-dev-recorder-pill');
    if (pillDevRec) {
      pillDevRec.addEventListener('click', () => {
        if (
          !this.flowLine.isRecording &&
          this.flowLine.getRecordedPointsCount() >= 3 &&
          !this.flowLine.isExportModalOpen()
        ) {
          this.flowLine.reopenExportModal();
        } else {
          this.toggleFlowLineRecording();
        }
      });
    }
    const dockFlowRec = document.getElementById('btn-dock-flow-rec');
    if (dockFlowRec) {
      dockFlowRec.addEventListener('click', () => {
        this.toggleFlowLineRecording();
      });
    }

    const btnReplayQuickDrill = document.getElementById('btn-replay-quick-drill');
    if (btnReplayQuickDrill) {
      btnReplayQuickDrill.addEventListener('click', (e) => {
        e.stopPropagation();
        this.hud.setDockOpen(false);
        if (this.tutorial.isOpen()) {
          this.tutorial.abort();
        }
        this.firstRunDrill.start(true);
        this.syncSessionTimerPause();
        this.focusGameSurface(true);
      });
    }

    const crewInteractBtn = document.getElementById('hud-crew-interact');
    if (crewInteractBtn) {
      crewInteractBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.triggerCrewInteract();
      });
    }

    // Help & Controls Modal (#help-modal)
    const btnHudHelp = document.getElementById('btn-hud-help');
    const btnLandingHelp = document.getElementById('landing-help-btn');
    const helpCloseBtn = document.getElementById('help-modal-close');
    const helpBackdrop = document.getElementById('help-modal-backdrop');
    const helpOkBtn = document.getElementById('help-modal-ok-btn');
    const helpTutorialBtn = document.getElementById('help-replay-tutorial-btn');
    const tabMobile = document.getElementById('help-tab-mobile');
    const tabKeyboard = document.getElementById('help-tab-keyboard');

    if (btnHudHelp) btnHudHelp.addEventListener('click', () => this.openHelpModal());
    if (btnLandingHelp) btnLandingHelp.addEventListener('click', () => this.openHelpModal());
    if (helpCloseBtn) helpCloseBtn.addEventListener('click', () => this.closeHelpModal());
    if (helpBackdrop) helpBackdrop.addEventListener('click', () => this.closeHelpModal());
    if (helpOkBtn) helpOkBtn.addEventListener('click', () => this.closeHelpModal());
    if (helpTutorialBtn) {
      helpTutorialBtn.addEventListener('click', () => {
        this.closeHelpModal();
        this.keys.clear();
        if (this.landingPage.isVisible) {
          this.forceStartTutorialOnDropIn = true;
          this.landingPage.startGame();
        } else {
          this.tutorial.open();
        }
      });
    }
    if (tabMobile) tabMobile.addEventListener('click', () => this.switchHelpTab('mobile'));
    if (tabKeyboard) tabKeyboard.addEventListener('click', () => this.switchHelpTab('keyboard'));

    window.addEventListener(
      'keydown',
      (e) => {
        const isTextInput = (el: HTMLElement | null): boolean => {
          const tag = el?.tagName;
          return (
            tag === 'INPUT' ||
            tag === 'TEXTAREA' ||
            tag === 'SELECT' ||
            Boolean(el?.isContentEditable)
          );
        };
        if (this.coverShoot.handleKeyDown(e)) return;
        const activeEl = document.activeElement as HTMLElement | null;
        const targetEl = e.target as HTMLElement | null;
        if (isTextInput(activeEl) || isTextInput(targetEl)) {
          return;
        }

        const code = e.code;
        const isScrollableModalOpen = this.isScrollableModalOpen();
        const isNavOrActionKey =
          code === 'ArrowUp' ||
          code === 'ArrowDown' ||
          code === 'ArrowLeft' ||
          code === 'ArrowRight' ||
          code === 'Space' ||
          e.key === ' ';
        const isInGameScrollKey =
          !this.landingPage.isVisible && (code === 'PageUp' || code === 'PageDown');
        const isAltBrakeKey =
          !this.landingPage.isVisible && (code === 'AltLeft' || code === 'AltRight');

        if (!isScrollableModalOpen && (isNavOrActionKey || isInGameScrollKey || isAltBrakeKey)) {
          e.preventDefault();
        }

        this.audio.initOnFirstGesture();

        if (e.key === '?' || (e.shiftKey && code === 'Slash')) {
          e.preventDefault();
          const helpModal = document.getElementById('help-modal');
          if (helpModal && !helpModal.classList.contains('hidden')) {
            this.closeHelpModal();
          } else {
            this.openHelpModal();
          }
          return;
        }

        if (this.landingPage.isVisible) {
          if (code === 'Escape') {
            const helpModal = document.getElementById('help-modal');
            if (helpModal && !helpModal.classList.contains('hidden')) {
              e.preventDefault();
              this.closeHelpModal();
              return;
            }
            this.landingPage.handleKeyDown(code);
            return;
          }
          if (isScrollableModalOpen) {
            return;
          }
          if (code === 'Enter' || code === 'NumpadEnter') {
            e.preventDefault();
            this.landingPage.startGame();
          } else if (
            code === 'Space' ||
            code === 'ArrowUp' ||
            code === 'ArrowDown' ||
            code === 'ArrowLeft' ||
            code === 'ArrowRight' ||
            code === 'KeyW' ||
            code === 'KeyS' ||
            code === 'KeyA' ||
            code === 'KeyD'
          ) {
            e.preventDefault();
            this.landingPage.handleKeyDown(code);
          } else if (code === 'Tab') {
            e.preventDefault();
            this.toggleControlMode();
          } else if (code === 'KeyF') {
            this.toggleFullscreen();
          } else if (code === 'KeyR') {
            this.toggleAspectMode();
          } else if (code === 'KeyM') {
            this.toggleMusic();
          } else if (code === 'KeyU' || code === 'KeyQ') {
            this.cycleGraphicsQuality();
          }
          return;
        }

        if (this.landingPage.isLeaderboardModalOpen()) {
          if (code === 'Escape') {
            e.preventDefault();
            this.landingPage.closeLeaderboardModal();
          }
          return;
        }

        if (this.hud.isSummaryModalOpen()) {
          if (code === 'Space' || code === 'Enter' || code === 'NumpadEnter') {
            e.preventDefault();
            this.hud.closeSessionSummary();
            window.setTimeout(() => this.resetSession(), 80);
            return;
          }
          if (code === 'Escape') {
            e.preventDefault();
            this.hud.closeSessionSummary();
            this.pauseGameAndOpenLanding();
            return;
          }
          return;
        }

        if (
          this.tacoChefQuest.isBriefingActive() ||
          this.dogtownNeighbor.isBriefingActive() ||
          Boolean(this.farolEvents?.isBriefingActive())
        ) {
          // A key still held from riding must not flick through the missions
          if (!e.repeat && this.farolEvents?.handleBriefingKey(code)) {
            e.preventDefault();
            return;
          }
          if (code === 'Space' || code === 'Enter' || code === 'NumpadEnter' || code === 'Escape') {
            e.preventDefault();
            this.keys.delete(code);
            if (code === 'Escape' && this.farolEvents?.isBriefingActive()) {
              this.farolEvents.dismissBriefing();
            } else {
              this.acceptLiveQuestBriefing();
            }
            return;
          }
        }

        if (code === 'Escape') {
          const helpModal = document.getElementById('help-modal');
          if (helpModal && !helpModal.classList.contains('hidden')) {
            this.closeHelpModal();
            return;
          }
          if (this.flowLine.isExportModalOpen()) {
            this.flowLine.closeExportModal();
            return;
          }
          if (this.tutorial.isOpen() && this.tutorial.handleKeyDown(e)) {
            e.preventDefault();
            return;
          }
          this.pauseGameAndOpenLanding();
          return;
        }

        if (code === 'KeyL') {
          const activeTag = document.activeElement?.tagName.toLowerCase();
          if (activeTag !== 'input' && activeTag !== 'textarea') {
            // In WASD mode plain L is the reverse trick: starting needs Shift+L, stopping does not
            if (this.controlMode === 'arrows' || e.shiftKey || this.flowLine.isRecording) {
              e.preventDefault();
              this.toggleFlowLineRecording();
              return;
            }
          }
        }

        this.keys.add(code);

        if (['KeyA', 'KeyD', 'ArrowLeft', 'ArrowRight', 'KeyW', 'ArrowUp'].includes(code)) {
          if (this.autoFlowEnabled) {
            this.autoFlowEnabled = false;
            this.syncHUDButtons();
          }
        }

        if (code === 'Tab') {
          e.preventDefault();
          this.toggleControlMode();
        } else if (code === 'Digit1' || code === 'Numpad1') {
          this.setCameraStyle('follow');
        } else if (code === 'Digit2' || code === 'Numpad2') {
          this.setCameraStyle('filmer');
        } else if (code === 'Digit3' || code === 'Numpad3') {
          this.setCameraStyle('mural');
        } else if (
          code === 'Digit4' ||
          code === 'Numpad4' ||
          (code === 'KeyO' && this.controlMode === 'arrows') // O is the snap trick in WASD mode
        ) {
          this.setCameraStyle(this.surfCamera.cameraStyle === 'orbit' ? 'follow' : 'orbit');
        } else if (code === 'KeyR') {
          this.toggleAspectMode();
        } else if (code === 'KeyT') {
          this.cycleTruckFeel();
        } else if (code === 'KeyJ') {
          this.toggleAutoFlow();
        } else if (code === 'KeyM') {
          this.toggleMusic();
        } else if (code === 'KeyN') {
          this.nextTrack();
        } else if (code === 'KeyU') {
          this.cycleGraphicsQuality();
        } else if (code === 'KeyE') {
          const helpModal = document.getElementById('help-modal');
          const helpOpen = Boolean(helpModal && !helpModal.classList.contains('hidden'));
          if (!helpOpen && !this.flowLine.isExportModalOpen()) {
            if (this.triggerCrewInteract()) {
              e.preventDefault();
            }
          }
        } else if (code === 'Backspace' || code === 'KeyX') {
          this.resetSession();
        }
      },
      { capture: true, passive: false }
    );

    window.addEventListener(
      'keyup',
      (e) => {
        if (
          !this.landingPage.isVisible &&
          !this.isScrollableModalOpen() &&
          (e.code === 'AltLeft' || e.code === 'AltRight')
        ) {
          e.preventDefault();
        }
        this.keys.delete(e.code);
      },
      { capture: true, passive: false }
    );
  }

  private userSelectedAspect = false;

  public toggleAspectMode(): void {
    this.userSelectedAspect = true;
    this.surfCamera.aspectMode = this.surfCamera.aspectMode === '16:9' ? '9:16' : '16:9';
    document.body.classList.toggle('reel-mode', this.surfCamera.aspectMode === '9:16');
    this.handleResize();
    this.syncHUDButtons();
  }

  private syncDogtownPlay(parkId: string): void {
    this.dogtownPlay?.dispose();
    this.dogtownPlay = null;
    if (parkId !== 'dogtown_pool') return;
    this.dogtownPlay = new DogtownPlay({
      scene: this.scene,
      camera: this.surfCamera,
      controller: this.controller,
      hud: this.hud,
      audio: this.audio,
      neighbor: this.dogtownNeighbor,
      sampleGroundY: (x, z) => this.parkSurface.evaluateHeight(x, z),
      onScored: () => {
        this.progression.recordSessionScore(this.hud.totalScore);
        this.syncProgressionUI();
      },
      cheer: () => this.worldScene.dogtownYardLife.cheer(),
    });
    this.dogtownPlay.resetSession(this.gameMode === 'zen');
  }

  private syncFarolPlazaLife(parkId: string, forceRebuild = false): void {
    if (parkId === 'nazare_farol') {
      const sampleGroundY = (x: number, z: number): number => this.parkSurface.evaluateHeight(x, z);

      if (forceRebuild) {
        if (this.farolAtmosphere) {
          this.farolAtmosphere.dispose();
          this.farolAtmosphere = null;
        }
        if (this.farolEvents) {
          this.farolEvents.dispose();
          this.farolEvents = null;
        }
        this.farolRace?.dispose();
        this.farolRace = null;
        this.farolWaveBurst?.dispose();
        this.farolWaveBurst = null;
      }

      if (!this.farolPlazaLife) {
        this.farolPlazaLife = createFarolPlazaLife({
          scene: this.scene,
          camera: this.surfCamera.camera,
          sampleGroundY,
          plazaCenter: { x: 0.0, z: 35.5 },
        });
      }

      if (!this.farolWaveWatchers) {
        this.farolWaveWatchers = createFarolWaveWatchers({
          scene: this.scene,
          camera: this.surfCamera.camera,
          sampleGroundY,
          quality: this.effectiveQuality,
        });
      }

      if (!this.farolAtmosphere) {
        const { speedTrap } = FAROL_FEATURES;
        const trapScreen = roadToWorld(speedTrap.s - 0.2, speedTrap.d);
        this.farolAtmosphere = createFarolAtmosphere({
          scene: this.scene,
          renderer: this.renderer,
          sampleGroundY,
          lighthousePos: new THREE.Vector3(-3.40, 12.15, 79.50),
          speedTrapPos: {
            x: trapScreen.x,
            y:
              roadGradeY(speedTrap.s) + roadBankY(speedTrap.s, speedTrap.d) + speedTrap.screenAboveRoad,
            z: trapScreen.z,
            yaw: trapScreen.heading,
            triggerS: speedTrap.s,
            width: 1.06,
            height: 0.62,
          },
          // [d, s] road coordinates, alternating sides of the road
          flagPositions: (
            [
              [-6.3, -98.0, 'contest'],
              [6.3, -80.0, 'warning'],
              [-6.3, -69.5, 'contest'],
              [6.3, -46.0, 'warning'],
              [-6.3, -26.5, 'contest'],
              [6.3, -6.5, 'warning'],
              [-6.3, 9.5, 'contest'],
              [6.3, 23.0, 'warning'],
            ] as const
          ).map(([d, s, style]) => ({ ...roadToWorld(s, d), style })),
          onSpeedTrapTriggered: (kmh, isRecord) => {
            if (!this.isGameplayActive()) return;
            const rounded = Math.round(kmh);
            this.audio.playManeuverChime();
            if (rounded >= 35) {
              const swellMult = this.farolEvents?.getScoreMultiplier() ?? 1;
              const basePts = isRecord ? 750 : 500;
              const pts = basePts * swellMult;
              const callout = isRecord
                ? `⚡ ${rounded} KM/H RECORD! +${formatNum(pts)}`
                : `⚡ ${rounded} KM/H SPEED TRAP! +${formatNum(pts)}`;
              this.hud.awardBonusPoints(pts, callout);
              this.progression.recordSessionScore(this.hud.totalScore);
              this.syncProgressionUI();
            } else {
              this.hud.showTrickBanner(`⚡ RADAR: ${rounded} KM/H`, false, 'hype');
            }
          },
        });
      }

      if (!this.farolEvents) {
        this.farolEvents = createFarolEventsAndQuest({
          scene: this.scene,
          sampleGroundY,
          questAnchor: { x: 8.6, z: 45.2 },
          photographerPos: { x: 9.2, z: 46.8 },
          zones: {
            fortPool: {
              centerX: 0.0,
              centerZ: 65.5,
              radiusX: 7.8,
              radiusZ: 6.8,
            },
          },
          onSwellStateChange: (state) => {
            if (!this.isGameplayActive()) return;
            if (state.phase === 'incoming') {
              this.hud.showMissionToast('🌊 MONSTER SWELL INCOMING — GET READY FOR 2× SCORE!');
            } else if (state.phase === 'rush') {
              this.audio.playManeuverChime();
              this.hud.showTrickBanner('🌊 SWELL RUSH! 2× SCORE!', true, 'hype');
            }
          },
          onQuestBriefingOpen: (challengeId) => {
            this.coverShoot.prepare(challengeId);
            this.keys.clear();
            this.audio.playManeuverChime();
          },
          onQuestPicked: (challengeId) => {
            this.coverShoot.prepare(challengeId);
            this.audio.playTileClack(0.6);
          },
          onQuestStarted: (challengeId, title) => {
            this.goToCoverShotStart(challengeId);
            this.coverShoot.start(challengeId);
            this.audio.playManeuverChime();
            this.hud.showTrickBanner(`📸 COVER SHOT: ${title}`, false, 'hype');
          },
          onQuestCompleted: (challengeId, rewardPts, flowBoost) => {
            this.coverShoot.complete(challengeId, rewardPts);
            this.hud.awardBonusPoints(
              rewardPts,
              `📸 COVER SHOT! +${formatNum(rewardPts)}`
            );
            this.controller.flowMeter = Math.min(100, this.controller.flowMeter + flowBoost);
            this.progression.recordSessionScore(this.hud.totalScore);
            this.syncProgressionUI();
            this.audio.playTacoQuestComplete();
          },
          onQuestFailed: () => {
            this.coverShoot.cancel();
            this.hud.showMissionToast('📸 LIGHT LOST — ROLL BY THE PHOTOGRAPHER TO TRY AGAIN!');
          },
          onShutterFlash: () => {
            this.audio.playTileClack(0.95);
          },
        });
      }

      if (!this.farolRace) {
        this.farolRace = createFarolDownhillRace({
          scene: this.scene,
          sampleGroundY,
          onStart: () => this.audio.playManeuverChime(),
          onCheckpoint: () => this.audio.playPretzelPickup(false),
          onFinish: (result) => {
            const pts = result.points * (this.farolEvents?.getScoreMultiplier() ?? 1);
            this.hud.awardBonusPoints(pts, farolRaceFinishText(result, pts), 'trick');
            this.progression.recordSessionScore(this.hud.totalScore);
            this.syncProgressionUI();
            this.audio.playPretzelPickup(result.medal === 'gold' || result.isNewBest);
          },
        });
      }

      if (!this.farolWaveBurst) {
        this.farolWaveBurst = createFarolWaveBurst({
          scene: this.scene,
          sampleGroundY,
          quality: this.effectiveQuality,
          onBuildUp: (leadSec, nearness) => this.audio.playWaveBreak(leadSec, nearness),
          onShower: () => {
            const pts = 300 * (this.farolEvents?.getScoreMultiplier() ?? 1);
            this.hud.awardBonusPoints(pts, t('farol.waveShower', { pts: formatNum(pts) }));
            this.controller.flowMeter = Math.min(100, this.controller.flowMeter + 25);
            this.progression.recordSessionScore(this.hud.totalScore);
            this.syncProgressionUI();
          },
        });
      }
    } else {
      if (this.farolPlazaLife) {
        this.farolPlazaLife.dispose();
        this.farolPlazaLife = null;
      }
      this.farolWaveWatchers?.dispose();
      this.farolWaveWatchers = null;
      if (this.farolAtmosphere) {
        this.farolAtmosphere.dispose();
        this.farolAtmosphere = null;
      }
      if (this.farolEvents) {
        this.farolEvents.dispose();
        this.farolEvents = null;
      }
      this.farolRace?.dispose();
      this.farolRace = null;
      this.farolWaveBurst?.dispose();
      this.farolWaveBurst = null;
    }
    this.farolSkyDeckCooldown = 0;
    this.farolRescueGapCooldown = 0;
    this.farolRescueTakeoffArmed = false;
    this.farolRescueGapPassedOver = false;
    this.farolCabRoofCooldown = 0;
  }

  private normalizeSpecialParkId(parkId: string): CrewParkId & WantedParkId {
    if (parkId === 'airport_skatepark') return 'airport_skatepark';
    if (parkId === 'pacifica_bowl') return 'pacifica_bowl';
    return 'im_gefilde';
  }

  private getCrewNpcIdForPark(parkId: CrewParkId): CrewNpcId {
    if (parkId === 'airport_skatepark') return 'michi';
    if (parkId === 'pacifica_bowl') return 'kai';
    return 'sepp';
  }

  private getCrewNpcIcon(npcId: CrewNpcId): string {
    if (npcId === 'sepp') return '👴';
    if (npcId === 'michi') return '📸';
    return '🤙';
  }

  public triggerCrewInteract(): boolean {
    const helpModal = document.getElementById('help-modal');
    const helpOpen = Boolean(helpModal && !helpModal.classList.contains('hidden'));
    if (
      this.landingPage.isVisible ||
      this.tutorial.isOpen() ||
      this.hud.isSummaryModalOpen() ||
      helpOpen ||
      this.flowLine.isExportModalOpen()
    ) {
      return false;
    }

    const res = this.parkCrew.interact();
    if (!res) return false;

    this.audio.playManeuverChime();
    const npcName = t(`crew.${res.npcId}.name` as TranslationKey);
    const npcIcon = this.getCrewNpcIcon(res.npcId);
    const quoteKey =
      res.action === 'started'
        ? `crew.${res.npcId}.dialogueStarted`
        : res.action === 'reminder'
          ? `crew.${res.npcId}.dialogueReminder`
          : `crew.${res.npcId}.dialogueCompletedChat`;

    this.hud.showCrewDialogue(
      npcIcon,
      npcName,
      t(quoteKey as TranslationKey, { collected: res.collected, total: res.total })
    );
    if (res.action === 'started') {
      this.hud.updateCrewQuestPill('active', res.npcId, res.collected, res.total);
    }
    return true;
  }

  private announceWantedStar(star: number): void {
    const clamped = Math.max(1, Math.min(5, Math.round(star)));
    this.hud.showMissionToast(t(`wanted.star${clamped}Toast` as TranslationKey));
  }

  public toggleAtmosphereMode(): void {
    this.worldScene.toggleAtmosphere();
    this.setAtmosphereMode(this.worldScene.mode);
  }

  public setAtmosphereMode(mode: AtmosphereMode): void {
    if (this.worldScene.mode !== mode) {
      this.worldScene.setAtmosphereMode(mode);
    }
    const { escapedViaDaylight } = this.afterHoursWanted.setNightMode(mode === 'night');
    if (escapedViaDaylight) {
      this.inOutlawSpotlight = false;
      this.hud.awardBonusPoints(1000, t('wanted.daylightEscapeBanner'));
      this.hud.showMissionToast(t('wanted.daylightEscapeToast'));
      this.audio.playPretzelPickup(true);
    }
    this.hud.updateWantedStatus({
      active: mode === 'night',
      stars: 0,
      inOutlawSpotlight: false,
      bustedProgress: 0,
    });
    this.syncHUDButtons();
  }

  private isScrollableModalOpen(): boolean {
    const isVisible = (id: string): boolean => {
      const el = document.getElementById(id);
      return Boolean(el && !el.classList.contains('hidden'));
    };
    return (
      isVisible('leaderboard-modal') ||
      isVisible('help-modal') ||
      isVisible('terms-modal') ||
      this.hud.isSummaryModalOpen()
    );
  }

  private focusGameSurface(blurButtons = false): void {
    const activeEl = document.activeElement as HTMLElement | null;
    const tag = activeEl?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || activeEl?.isContentEditable) {
      return;
    }
    if (blurButtons && activeEl instanceof HTMLButtonElement) {
      activeEl.blur();
    }
    try {
      window.focus();
    } catch {}
    if (!this.landingPage.isVisible && !this.isScrollableModalOpen()) {
      try {
        this.renderer.domElement.focus({ preventScroll: true });
      } catch {}
    }
  }

  private handleFullscreenChange(): void {
    this.keys.clear();
    this.syncFullscreenUI();
    this.focusGameSurface(true);
    window.setTimeout(() => this.focusGameSurface(true), 100);
  }

  public toggleFullscreen(): void {
    const doc = document as any;
    const docEl = document.documentElement as any;
    const refocus = () => {
      this.focusGameSurface(true);
      window.setTimeout(() => this.focusGameSurface(true), 100);
    };
    if (!doc.fullscreenElement && !doc.webkitFullscreenElement) {
      if (docEl.requestFullscreen) {
        docEl
          .requestFullscreen()
          .then(refocus)
          .catch(() => {});
      } else if (docEl.webkitRequestFullscreen) {
        docEl.webkitRequestFullscreen();
        refocus();
      }
    } else {
      if (doc.exitFullscreen) {
        doc
          .exitFullscreen()
          .then(refocus)
          .catch(() => {});
      } else if (doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
        refocus();
      }
    }
  }

  public isFullscreen(): boolean {
    const doc = document as any;
    return !!(doc.fullscreenElement || doc.webkitFullscreenElement);
  }

  public syncFullscreenUI(): void {
    const isFs = this.isFullscreen();
    document.body.classList.toggle('is-fullscreen', isFs);
    this.hud.updateFullscreenState(isFs);
    if (this.landingPage) {
      this.landingPage.updateFullscreenLabel(isFs);
    }
    this.updateAppDimensions();
  }

  public updateAppDimensions(): void {
    const vvHeight = window.visualViewport ? Math.round(window.visualViewport.height) : window.innerHeight;
    const h = Math.min(window.innerHeight, vvHeight);
    document.documentElement.style.setProperty('--app-height', `${h}px`);
    this.handleResize();
  }

  public setCameraStyle(style: CameraStyle): void {
    this.surfCamera.setCameraStyle(style, this.controller.position);
    this.syncHUDButtons();
  }

  public cycleCameraStyle(): void {
    this.surfCamera.cycleCameraStyle(this.controller.position);
    this.syncHUDButtons();
  }

  public switchPark(park: SkateparkLocation): Promise<void> {
    this.coverShoot.reset();
    const token = ++this.parkSwitchToken;
    this.pendingParkId = park.id;
    this.isParkSwitching = true;
    const directInGameSwitch = !this.landingPage.isVisible && !this.isWaitingForParkLoad;
    if (directInGameSwitch) {
      this.isWaitingForParkLoad = true;
      this.touchControls.setVisible(false);
      this.setLoadingOverlayVisible(true);
    }
    this.hud.setParkTheme(park.id);
    this.progression.setPark(park.id);
    this.syncProgressionUI();

    const run = (async () => {
      // Dispose outgoing park-specific modules & GPU buffers BEFORE loading the next park
      // so mobile phones stay well under WebGL/Jetsam memory limits.
      this.pacificaDressing.setEnabled(false);
      this.syncDogtownPlay('');
      this.syncFarolPlazaLife('');
      this.crowdDetail.rescan();
      try {
        const [worldLoaded] = await Promise.all([
          this.worldScene.load(park.id),
          this.parkSurface.loadLidarGrid(park.lidarUrl || 'models/im_gefilde_lidar.json', park.id),
        ]);
        if (token !== this.parkSwitchToken || !worldLoaded) return;
        this.applyLoadedParkState(park.id);
        this.loadedParkId = park.id;
        this.scooterRider.reset();
        this.jetwashCooldown = 0;
        this.jetwashSlowMoTimer = 0;
        this.resetPacificaStuntState();
        // Wait briefly for late park props/NPC models so we only prewarm ONCE per park switch
        await loadersIdle(1500);
        if (token !== this.parkSwitchToken) return;
        this.warmUpShaders();
        this.shadersWarmedForParkToken = token;
      } catch (e) {
        if (token !== this.parkSwitchToken) return;
        console.error('Error switching skatepark:', e);
      } finally {
        if (token === this.parkSwitchToken) {
          this.isParkSwitching = false;
          this.activeParkSwitchPromise = null;
          if (directInGameSwitch && !this.landingPage.isVisible) {
            this.isWaitingForParkLoad = false;
            this.setLoadingOverlayVisible(false);
            this.touchControls.setVisible(true);
          }
        }
      }
    })();

    this.activeParkSwitchPromise = run;
    return run;
  }

  public toggleControlMode(): void {
    this.setControlMode(this.controlMode === 'arrows' ? 'wasd' : 'arrows');
  }

  public setControlMode(mode: DriveControlMode): void {
    this.controlMode = mode;
    localStorage.setItem('surfsk8.controlMode', mode);
    this.hud.setControlMode(mode);
    this.syncHUDButtons();
    this.tutorial?.refresh();
    this.firstRunDrill?.refresh();
  }

  /** Single entry point for the garage, the options button and [T]. */
  public setTruckFeel(preset: TruckFeelPreset): void {
    this.controller.setTruckPreset(preset);
    saveTruckFeel(preset);
    this.syncHUDButtons();
  }

  public cycleTruckFeel(): void {
    this.setTruckFeel(stepTruckFeel(this.controller.truckPreset, 1));
  }

  public toggleAutoFlow(): void {
    this.autoFlowEnabled = !this.autoFlowEnabled;
    this.syncHUDButtons();
  }

  public toggleMusic(): void {
    this.audio.toggleMusic();
    this.syncHUDButtons();
  }

  public nextTrack(): void {
    this.audio.playNextTrack();
    this.syncHUDButtons();
  }

  public toggleTouchControls(): void {
    this.touchControls.toggleEnabled();
    this.syncHUDButtons();
    this.tutorial?.refresh();
    this.firstRunDrill?.refresh();
  }

  public openHelpModal(forceTab?: 'mobile' | 'keyboard'): void {
    this.landingPage?.closeSettingsPopover();
    const modal = document.getElementById('help-modal');
    if (!modal) return;
    const isTouch = forceTab ? forceTab === 'mobile' : this.touchControls.isTouchActive();
    this.switchHelpTab(isTouch ? 'mobile' : 'keyboard');
    modal.classList.remove('hidden');
  }

  public closeHelpModal(): void {
    const modal = document.getElementById('help-modal');
    if (!modal) return;
    modal.classList.add('hidden');
  }

  public switchHelpTab(tab: 'mobile' | 'keyboard'): void {
    const secMobile = document.getElementById('help-controls-mobile');
    const secKeyboard = document.getElementById('help-controls-keyboard');
    const tabMobile = document.getElementById('help-tab-mobile');
    const tabKeyboard = document.getElementById('help-tab-keyboard');

    if (secMobile && secKeyboard) {
      secMobile.classList.toggle('active', tab === 'mobile');
      secKeyboard.classList.toggle('active', tab === 'keyboard');
    }
    if (tabMobile && tabKeyboard) {
      tabMobile.classList.toggle('active', tab === 'mobile');
      tabKeyboard.classList.toggle('active', tab === 'keyboard');
    }
  }

  public pauseGameAndOpenLanding(): void {
    if (this.landingPage.isVisible) return;
    if (this.tutorial.isOpen()) {
      this.tutorial.abort();
    }
    this.coverShoot.reset();
    this.firstRunDrill.hideForLanding();
    this.hud.firstRunDrillActive = false;
    document.body.classList.remove('tutorial-active', 'tutorial-focus-mode');
    this.hud.closeSessionSummary();
    this.keys.clear();
    this.touchControls.setVisible(false);
    this.hud.updateCrewInteract(false, 'sepp', false);
    this.hud.hideCrewDialogue();
    if (this.tacoChefQuest.isBriefingActive()) {
      this.tacoChefQuest.resetSession();
      this.hud.updateTacoQuestStatus(this.tacoChefQuest.getHUDState());
    }
    if (this.dogtownNeighbor.isBriefingActive()) {
      this.dogtownNeighbor.resetSession();
      this.hud.updateTacoQuestStatus(this.dogtownNeighbor.getHUDState());
    }
    this.dogtownPlay?.abortEncounter();
    if (this.farolEvents?.isBriefingActive()) {
      this.farolEvents.dismissBriefing();
    }
    this.audio.stopSurfskateAudio();
    this.audio.pause();
    this.audio.playGarageMusic();
    this.slowMoTimer = 0;
    this.jetwashSlowMoTimer = 0;
    this.barrelSlowMoTimer = 0;
    this.audio.updateOceanAmbience(0, false, 0, 0);
    this.progression.recordSessionScore(this.hud.totalScore);
    this.syncProgressionUI();
    this.syncHUDButtons();
    this.skaterVisuals.resetTrail();
    this.landingPage.show();
  }

  private acceptLiveQuestBriefing(): void {
    if (this.farolEvents?.isBriefingActive()) {
      if (!this.farolEvents.acceptBriefing()) return;
      this.focusGameSurface(false);
      return;
    }
    if (this.dogtownNeighbor.isBriefingActive()) {
      if (!this.dogtownNeighbor.acceptBriefing(this.hud.totalScore)) return;
      this.audio.playManeuverChime();
      this.hud.updateTacoQuestStatus(this.dogtownNeighbor.getHUDState());
      this.focusGameSurface(false);
      return;
    }
    if (!this.tacoChefQuest.acceptBriefing(this.hud.totalScore)) return;
    this.audio.playManeuverChime();
    this.hud.updateTacoQuestStatus(this.tacoChefQuest.getHUDState());
    this.focusGameSurface(false);
  }

  /** The mission begins where its run begins: at the top of the road, or beside the fort pool. */
  private goToCoverShotStart(challengeId: FarolCoverChallengeId): void {
    if (challengeId === 'FORT_POOL_TRICKS') {
      this.controller.placeAt(0, 53, Math.PI);
    } else {
      this.controller.placeAtSpawn();
    }
    this.farolRescueTakeoffArmed = false;
    this.farolRescueGapPassedOver = false;
    this.skaterVisuals.resetTrail();
    this.surfCamera.reset(this.controller);
    this.keys.clear();
  }

  public cycleGraphicsQuality(): void {
    const cycle: GraphicsPreset[] = ['auto', 'high', 'medium', 'low'];
    const idx = cycle.indexOf(this.graphicsPreset);
    const next = cycle[(idx + 1) % cycle.length];
    this.setGraphicsPreset(next);
  }

  public setGraphicsPreset(preset: GraphicsPreset): void {
    this.graphicsPreset = preset;
    localStorage.setItem('surfsk8.graphicsPreset', preset);
    this.followGovernor(this.worldScene.currentParkId);
    this.applyEffectiveQuality();
    this.syncHUDButtons();
  }

  /** Nothing moves yet, so everything that takes a moment belongs here. */
  private startOfRide(): void {
    if (this.autoQuality.quietMoment()) this.followRung();
    if (this.shadersWarmedForParkToken !== this.parkSwitchToken) {
      this.warmUpShaders();
      this.shadersWarmedForParkToken = this.parkSwitchToken;
    }
    this.autoQuality.reset();
  }

  /** Brings the picture to the governor's present choice. */
  private followRung(): void {
    const { quality, ratio } = this.autoQuality.current;
    if (quality === this.effectiveQuality) {
      this.renderer.setPixelRatio(ratio);
      return;
    }
    this.effectiveQuality = quality;
    this.applyEffectiveQuality();
    this.syncHUDButtons();
  }

  /** Loads what the governor knows about this park and preset; true if that means another quality level. */
  private followGovernor(parkId: string): boolean {
    this.autoQuality.setContext(parkId, this.graphicsPreset);
    const { quality } = this.autoQuality.current;
    const changed = quality !== this.effectiveQuality;
    this.effectiveQuality = quality;
    return changed;
  }

  private applyEffectiveQuality(): void {
    this.autoQuality.reset();
    const q = this.effectiveQuality;
    this.renderer.setPixelRatio(this.autoQuality.current.ratio);

    this.postFX.setQuality(q);
    this.worldScene.setQuality(q);
    this.pacificaDressing.setQuality(q);
    this.skaterVisuals.setQuality(q);
    this.farolWaveBurst?.setQuality(q);
    this.farolWaveWatchers?.setQuality(q);
    if (this.landingPage) {
      this.landingPage.setQuality(q);
    }
    this.handleResize();
  }

  public resetSession(): void {
    this.coverShoot.reset();
    this.summaryShownForSession = false;
    if (!this.wasInGarage && this.autoQuality.quietMoment()) this.followRung(); // played again from the summary
    const isZen = this.gameMode === 'zen';
    (this.controller as unknown as { endlessMode?: boolean }).endlessMode = isZen;
    (this.controller as unknown as { hotSpotMultiplier?: number }).hotSpotMultiplier = 1.0;
    this.hud.endlessMode = isZen;
    this.hotSpotZone.setEnabled(this.gameMode === 'jam');
    this.hotSpotZone.reset();
    this.progression.recordSessionScore(this.hud.totalScore);
    this.progression.resetSessionCounters();
    this.controller.resetToSpawn();
    this.skaterVisuals.resetTrail();
    this.lastPumpEventSeq = this.controller.pumpEventSeq;
    this.surfCamera.reset(this.controller);
    this.hud.resetSession();
    this.syncSessionTimerPause();
    this.pretzels.reset();
    this.flowLine.reset();
    this.parkCrew.resetSession();
    this.afterHoursWanted.resetSession();
    this.tacoChefQuest.resetSession();
    this.dogtownNeighbor.resetSession();
    this.dogtownPlay?.resetSession(isZen);
    this.farolEvents?.resetSession();
    this.farolAtmosphere?.resetSpeedTrap();
    this.farolRace?.resetSession();
    this.farolWaveBurst?.resetSession();
    this.farolSkyDeckCooldown = 0;
    this.farolRescueGapCooldown = 0;
    this.farolRescueTakeoffArmed = false;
    this.farolRescueGapPassedOver = false;
    this.farolCabRoofCooldown = 0;
    const curParkId = this.parkSurface.getParkId();
    this.hud.updateTacoQuestStatus(
      curParkId === 'dogtown_pool'
        ? this.dogtownNeighbor.getHUDState()
        : this.tacoChefQuest.getHUDState()
    );
    this.afterHoursWanted.setNightMode(this.worldScene.mode === 'night');
    this.inOutlawSpotlight = false;
    this.jetwashCooldown = 0;
    this.jetwashSlowMoTimer = 0;
    this.resetPacificaStuntState();
    this.syncProgressionUI();
    this.syncFlowRecorderUI();
  }

  /** Single source of truth for the session timer: paused while the tutorial or quick drill runs. */
  private syncSessionTimerPause(): void {
    const tutorialOpen = this.tutorial.isOpen();
    const paused = tutorialOpen || this.firstRunDrill.isHoldingTimer();
    this.controller.sessionTimerPaused = paused;
    this.hud.sessionTimerPaused = paused;
    this.hud.tutorialActive = tutorialOpen;
  }

  public syncProgressionUI(): void {
    const rank = this.progression.getRankInfo();
    const missions = this.progression.missions;
    this.hud.updateMissionsWidget(rank, missions);
    if (this.landingPage) {
      this.landingPage.updateProgressionDisplay(rank, missions);
      const newlyUnlocked = this.landingPage.refreshBoardUnlocks(
        this.progression.getBoardUnlockProgress()
      );
      if (newlyUnlocked.length > 0 && !this.landingPage.isVisible) {
        const unlockedBoard = getBoardById(newlyUnlocked[0]);
        this.hud.showMissionToast(t('board.unlockedToast', { board: unlockedBoard.name }));
      }
    }
  }

  private isOvertimeWait(): boolean {
    if (this.controller.isBailing) return false;
    return (
      this.hud.comboMultiplier > 0 ||
      this.hud.comboTimeout > 0 ||
      !this.controller.isGrounded ||
      this.controller.isGrinding ||
      Boolean((this.controller as unknown as { sessionOvertime?: boolean }).sessionOvertime)
    );
  }

  private showSessionSummaryModal(): void {
    if (this.summaryShownForSession || this.hud.endlessMode) return;
    if (this.coverShoot.holdsSummary()) return; // animate() asks again once the cover is closed
    this.summaryShownForSession = true;
    this.keys.clear();
    // Raw park id: normalizing would file Dogtown and Farol results under Im Gefilde
    const activeParkId = this.landingPage.getSelectedPark().id;
    const summary = this.progression.getSessionSummary(
      activeParkId,
      this.hud.totalScore,
      this.hud.bestCombo,
      this.pretzels.collectedCount
    );
    this.syncProgressionUI();
    this.hud.openSessionSummary(
      summary,
      () => {
        window.setTimeout(() => this.resetSession(), 80);
      },
      () => {
        this.pauseGameAndOpenLanding();
      },
      (park) => {
        this.landingPage.openLeaderboardModal(park);
      }
    );
  }

  public toggleFlowLineRecording(): void {
    this.flowLine.toggleRecording(this.controller.position);
    this.syncFlowRecorderUI();
  }

  public syncFlowRecorderUI(): void {
    const isDev = new URLSearchParams(window.location.search).get('dev') === '1';
    const isRec = this.flowLine.isRecording;
    const pts = this.flowLine.getRecordedPointsCount();
    const hasRecorded = pts >= 3;
    const showDevButtons = isDev || isRec || hasRecorded;

    const pill = document.getElementById('hud-dev-recorder-pill');
    const pillText = document.getElementById('hud-dev-recorder-pill-text');
    const btnRec = document.getElementById('btn-flow-recorder');
    const btnLabel = document.getElementById('btn-flow-recorder-label');
    const dockRec = document.getElementById('btn-dock-flow-rec');
    const startKey = this.controlMode === 'wasd' ? 'Shift+L' : 'L';

    if (pill && pillText) {
      if (isRec) {
        pill.classList.remove('hidden');
        pill.classList.add('is-recording');
        pillText.textContent = t('rec.pillActive', { pts });
      } else if (hasRecorded) {
        pill.classList.remove('hidden');
        pill.classList.remove('is-recording');
        pillText.textContent = t('rec.pillSaved', { pts, key: startKey });
      } else if (isDev) {
        pill.classList.remove('hidden');
        pill.classList.remove('is-recording');
        pillText.textContent = t('rec.pillIdle', { key: startKey });
      } else {
        pill.classList.add('hidden');
        pill.classList.remove('is-recording');
      }
    }

    if (btnRec && btnLabel) {
      if (isRec) {
        btnRec.classList.remove('hidden');
        btnRec.classList.add('is-recording');
        btnLabel.textContent = t('rec.btnStop');
      } else if (showDevButtons) {
        btnRec.classList.remove('hidden');
        btnRec.classList.remove('is-recording');
        btnLabel.textContent = t('rec.btnStart', { key: startKey });
      } else {
        btnRec.classList.add('hidden');
        btnRec.classList.remove('is-recording');
      }
    }

    if (dockRec) {
      dockRec.classList.toggle('hidden', !showDevButtons);
    }
  }

  private syncHUDButtons(): void {
    const { current, total } = this.audio.trackInfo;
    this.hud.updateButtons(
      this.surfCamera.aspectMode,
      this.worldScene.mode,
      this.surfCamera.cameraStyle,
      this.controller.truckPreset,
      this.autoFlowEnabled,
      this.audio.isMusicActive,
      `${current}/${total}`
    );
    this.hud.updateQualityButton(this.graphicsPreset, this.effectiveQuality);
    this.hud.updateTouchButton(this.touchControls.isEnabled);
    this.landingPage?.updateSoundLabel(this.audio.isMusicActive);
    this.landingPage?.updateTruckDisplay(this.controller.truckPreset);
    this.syncFlowRecorderUI();
    const keyLabel = document.getElementById('hud-garage-key-label');
    if (keyLabel) {
      keyLabel.textContent = this.touchControls.isEnabled ? '⏸' : 'ESC';
    }
    document.body.classList.toggle(
      'has-touch-controls',
      this.touchControls.isEnabled && (this.touchControls.isVisible || TouchControls.isTouchDevice())
    );
    if (this.landingPage) {
      this.landingPage.updateQualityLabel(this.graphicsPreset, this.effectiveQuality);
    }
  }

  /** Compiles and uploads everything in the scene, hidden things included, so that it does not happen during the ride. */
  private warmUpShaders(): void {
    if (IS_PHONE) drawSinglePass(this.scene);
    this.postFX.withSceneTarget(() => {
      const { camera } = this.surfCamera;
      this.flowLine.warmup(this.renderer, this.scene, camera);
      this.crowdDetail.rescan();
      this.updateDetail();
      const { currentParkId, mode, sunShadows } = this.worldScene;
      prewarm(this.renderer, this.scene, camera, currentParkId, mode === 'night', this.hotSpotZone.textures, sunShadows);
    });
  }

  /** Picks triangle counts and skips whatever the camera does not see; last step before drawing. */
  private updateDetail(camera = this.surfCamera.camera, height = this.renderer.domElement.height, isPhoto = false): void {
    camera.updateMatrixWorld();
    this.worldScene.updateDetail(camera, height);
    this.crowdDetail.update(camera, height, this.controller.position, this.worldScene.sunShadows.reach, isPhoto);
  }

  private handleResize(): void {
    const rect = this.viewportContainer.getBoundingClientRect();
    const w = Math.max(320, rect.width);
    const h = Math.max(320, rect.height);

    if (!this.userSelectedAspect) {
      const isPortrait = window.innerWidth < window.innerHeight;
      this.surfCamera.aspectMode = isPortrait ? '9:16' : '16:9';
      document.body.classList.toggle('reel-mode', isPortrait);
    }

    this.renderer.setSize(w, h, false);
    this.surfCamera.setAspectRatio(w, h);
    if (this.landingPage) {
      this.landingPage.handleResize();
    }
    // Resizing clears the canvas and no frame follows behind a cover
    if (this.coverShoot?.isOpen()) this.postFX.render(this.scene, this.surfCamera.camera);
  }

  public buildInputState(timeSec: number): InputState {
    const touch = this.touchControls.getState();

    // Any manual touch interaction immediately yields control from auto-flow
    if (
      touch.steerLeft ||
      touch.steerRight ||
      touch.forwardPush ||
      touch.brake ||
      touch.jumpOllie ||
      (touch.analogSteer && Math.abs(touch.analogSteer) > 0.15)
    ) {
      if (this.autoFlowEnabled) {
        this.autoFlowEnabled = false;
        this.syncHUDButtons();
      }
    }

    if (this.autoFlowEnabled) {
      return this.computeAutoFlowInput(timeSec);
    }

    const isArrows = this.controlMode === 'arrows';
    const kbSteerLeft = isArrows ? this.keys.has('ArrowLeft') : this.keys.has('KeyA');
    const kbSteerRight = isArrows ? this.keys.has('ArrowRight') : this.keys.has('KeyD');
    const kbPush = isArrows ? this.keys.has('ArrowUp') : this.keys.has('KeyW');
    const kbCompressDown = isArrows ? this.keys.has('ArrowDown') : this.keys.has('KeyS');
    const kbShiftCrouch = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const kbBrake = this.keys.has('AltLeft') || this.keys.has('AltRight');
    const kbOllie = this.keys.has('Space');
    const kbSnap = isArrows
      ? this.keys.has('KeyQ') || this.keys.has('KeyF')
      : this.keys.has('KeyO') || this.keys.has('KeyF');
    const kbLayback = isArrows
      ? this.keys.has('KeyW') || this.keys.has('KeyG')
      : this.keys.has('KeyP') || this.keys.has('KeyG');
    const kbSlide = isArrows
      ? this.keys.has('KeyA') || this.keys.has('KeyV')
      : this.keys.has('KeyK') || this.keys.has('KeyV');
    const kbReverse = isArrows
      ? this.keys.has('KeyS') || this.keys.has('KeyB')
      : this.keys.has('KeyL') || this.keys.has('KeyB');
    const kbIndy =
      this.keys.has('KeyI') || (!this.controller.isGrounded && this.keys.has('Space'));
    const kbContextTrick = this.keys.has('KeyC');
    const touchContextTrick = Boolean(
      touch.contextTrick ||
        touch.snapTrick ||
        touch.snapSlide ||
        touch.laybackTrick ||
        touch.reverseTrick
    );

    const analogSteer =
      touch.analogSteer !== undefined && Math.abs(touch.analogSteer) > 0.05
        ? touch.analogSteer
        : (kbSteerRight ? 1 : 0) - (kbSteerLeft ? 1 : 0);

    return {
      steerLeft: kbSteerLeft || touch.steerLeft,
      steerRight: kbSteerRight || touch.steerRight,
      forwardPush: kbPush || touch.forwardPush,
      brake: kbBrake || Boolean(touch.brake),
      compressCrouch: kbCompressDown || kbShiftCrouch || touch.compressCrouch,
      jumpOllie: kbOllie || touch.jumpOllie,
      grindSlash: false,
      snapTrick: kbSnap,
      laybackTrick: kbLayback,
      snapSlide: kbSlide,
      reverseTrick: kbReverse,
      contextTrick: kbContextTrick || touchContextTrick,
      indyGrabTrick:
        kbIndy ||
        touch.indyGrabTrick ||
        (!this.controller.isGrounded && (kbOllie || touch.jumpOllie)),
      analogSteer,
    };
  }

  private computeAutoFlowInput(timeSec: number): InputState {
    const target = this.flowWaypoints[this.currentWaypointIdx];
    const dx = target.x - this.controller.position.x;
    const dz = target.y - this.controller.position.z;
    const dist = Math.hypot(dx, dz);

    if (dist < 4.2) {
      this.currentWaypointIdx = (this.currentWaypointIdx + 1) % this.flowWaypoints.length;
    }

    const desiredHeading = Math.atan2(-dx, -dz);
    let angleDiff = desiredHeading - this.controller.heading;
    while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
    while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

    // Auto-shred pumps like a human: alternate ← → roughly every 0.48 s (perfect rhythm)
    const pumpDir = Math.sin((timeSec * Math.PI) / 0.48) > 0 ? 1 : -1;
    const combinedSteer = angleDiff * 0.8 + pumpDir * 0.5;

    const inDeepTransition = this.controller.currentSurface.height > 0.85;
    const compressWave = Math.sin(timeSec * 5.2 + Math.PI * 0.5) > 0.35;

    return {
      steerLeft: combinedSteer > 0.08,
      steerRight: combinedSteer < -0.08,
      forwardPush: this.controller.speed < 0.3,
      brake: false,
      compressCrouch: compressWave && !inDeepTransition,
      jumpOllie: false,
      grindSlash: false,
      snapSlide: false,
      snapTrick: this.controller.snapWindow === 'READY',
      laybackTrick: false,
      reverseTrick: false,
      contextTrick: false,
      indyGrabTrick: !this.controller.isGrounded && this.controller.indyGrabReady,
    };
  }

  private isGameplayActive(): boolean {
    const helpModal = document.getElementById('help-modal');
    return (
      !this.tutorial.isOpen() &&
      !this.hud.isSummaryModalOpen() &&
      !(helpModal && !helpModal.classList.contains('hidden')) &&
      !this.flowLine.isExportModalOpen()
    );
  }

  private canTriggerJetwashStunt(activeParkId: string): boolean {
    if (
      activeParkId !== 'airport_skatepark' ||
      this.jetwashCooldown > 0 ||
      this.controller.isBailing ||
      !this.isGameplayActive()
    ) {
      return false;
    }
    const shadow = this.airportFlyover?.getShadowInfo();
    if (!shadow?.active) return false;
    const pos = this.controller.position;
    return Math.hypot(pos.x - shadow.x, pos.z - shadow.z) <= shadow.radius + 3.5;
  }

  private triggerJetwashStunt(): void {
    this.jetwashCooldown = this.jetwashCooldownDuration;
    this.jetwashSlowMoTimer = this.jetwashSlowMoDuration;
    this.airportFlyover.triggerJetwashPulse();
    if (this.surfCamera.cameraStyle !== 'orbit') {
      this.surfCamera.camera.fov = Math.min(92, this.surfCamera.camera.fov + 4.0);
      this.surfCamera.camera.updateProjectionMatrix();
    }
    this.surfCamera.triggerBailShake(0.22, 0.07);
    this.hud.addBonusScore(2000);
    this.progression.recordSessionScore(this.hud.totalScore);
    this.syncProgressionUI();
    this.hud.showTrickBanner(t('stunt.jetwashBanner'), true);
    this.audio.playPretzelPickup(true);
  }

  private resetPacificaStuntState(): void {
    this.barrelSlowMoTimer = 0;
    this.tileSlashCooldown = 0;
    this.poolTransferCooldown = 0;
    this.pacificaCrowdHypeCooldown = 0;
    this.airTakeoffPoolId = null;
    this.lastPacificaPoolId = null;
    this.lastPoolSeenTimer = 0;
  }

  private isNearPacificaBarrelZone(pos: THREE.Vector3): boolean {
    return (
      Math.hypot(pos.x + 18.6, pos.z - 4.4) < 12.5 ||
      pos.x > 21 ||
      (pos.x < -21 && pos.z < -4)
    );
  }

  private canTriggerPacificaBarrel(
    activeParkId: string,
    swellState: PacificSwellFrameState
  ): boolean {
    return (
      activeParkId === 'pacifica_bowl' &&
      swellState.isPeakWindow &&
      swellState.barrelAvailable &&
      !this.controller.isBailing &&
      this.isGameplayActive() &&
      this.isNearPacificaBarrelZone(this.controller.position)
    );
  }

  private triggerPacificaBarrel(): void {
    if (!this.pacificSwellEvent.consumeBarrelStunt()) return;
    this.barrelSlowMoTimer = this.barrelSlowMoDuration;
    if (this.surfCamera.cameraStyle !== 'orbit') {
      this.surfCamera.camera.fov = Math.min(92, this.surfCamera.camera.fov + 4.5);
      this.surfCamera.camera.updateProjectionMatrix();
    }
    this.surfCamera.triggerBailShake(0.24, 0.08);
    this.hud.awardBonusPoints(2000, `${t('pacifica.barrelStunt')} +${formatNum(2000)}`);
    this.progression.recordSessionScore(this.hud.totalScore);
    this.syncProgressionUI();
    this.audio.playTileClack(1.0);
    this.beachLife.triggerSpectatorCheer(3.2);
    this.controller.perfectPumpFlashTimer = Math.max(this.controller.perfectPumpFlashTimer, 0.35);
  }

  private tryTriggerPacificaTileSlash(activeParkId: string): void {
    if (
      activeParkId !== 'pacifica_bowl' ||
      this.tileSlashCooldown > 0 ||
      this.controller.isBailing ||
      !this.controller.isGrounded ||
      !this.isGameplayActive()
    ) {
      return;
    }
    const pos = this.controller.position;
    const surf = this.controller.currentSurface;
    const groundY = surf.height;
    const slope = Math.hypot(surf.slopeX, surf.slopeZ);
    if (groundY < -1.10 || groundY > -0.06 || slope < 0.42) {
      return;
    }
    if (this.parkSurface.getPacificaPoolId(pos.x, pos.z) === null) {
      return;
    }
    this.tileSlashCooldown = 2.8;
    this.audio.playTileClack(0.95);
    this.hud.awardBonusPoints(800, `${t('pacifica.tileSlash')} +${formatNum(800)}`);
    this.tacoChefQuest.notifyTileSlash();
    this.progression.recordSessionScore(this.hud.totalScore);
    this.syncProgressionUI();
    this.controller.perfectPumpFlashTimer = Math.max(this.controller.perfectPumpFlashTimer, 0.22);
  }

  private triggerPacificaCrowdHype(showBanner = true): void {
    this.pacificaCrowdHypeCooldown = 12.0;
    this.beachLife.triggerSpectatorCheer(2.6);
    const label = `${t('pacifica.crowdHype')} +${formatNum(500)}`;
    if (showBanner) {
      this.hud.awardBonusPoints(500, label, 'hype');
    } else {
      this.hud.addBonusScore(500);
      this.hud.showMissionToast(label);
    }
    this.progression.recordSessionScore(this.hud.totalScore);
    this.syncProgressionUI();
    this.audio.playPretzelPickup(false);
  }

  private animate(now: number): void {
    try {
      this.animateFrame(now);
    } catch (err) {
      console.error('[SRFSK8] animate frame error:', err);
    } finally {
      requestAnimationFrame((t) => this.animate(t));
    }
  }

  private animateFrame(now: number): void {
    if (this.webglContextLost) {
      this.lastTime = now;
      return;
    }
    if (this.coverShoot.isOpen()) {
      // Everything stands still behind the magazine cover
      this.coverHoldMs += Math.max(0, now - this.lastTime);
      this.lastTime = now;
      return;
    }
    const frameMs = now - this.lastFrame;
    if (IS_PHONE && frameMs > 0 && frameMs < 10) {
      // 120 Hz display: a steady 60 is smoother than an unsteady 120, and the phone stays cool
      return;
    }
    this.lastFrame = now;
    this.perf?.begin();
    // A frame timestamp can lie before lastTime, which is also set from performance.now()
    const realDt = THREE.MathUtils.clamp((now - this.lastTime) * 0.001, 0, 0.05);
    this.lastTime = now;
    const timeSec = (now - this.coverHoldMs) * 0.001;

    if (this.landingPage.isVisible) {
      this.audio.stopSurfskateAudio();
      this.audio.updateOceanAmbience(realDt, false, 0, 0);
      this.landingPage.update(timeSec, realDt);
      this.wasInGarage = true;
      return;
    }
    if (this.isWaitingForParkLoad || this.isParkSwitching) {
      // Keep physics, session timer & 3D rendering paused while the loading overlay covers park switching
      this.audio.stopSurfskateAudio();
      this.audio.updateOceanAmbience(realDt, false, 0, 0);
      this.wasInGarage = true;
      return;
    }
    if (this.wasInGarage) {
      this.wasInGarage = false;
      this.startOfRide();
    }

    // SNAP slow motion: hold at slowMoScale, then ease back to real time over the last 0.4 s
    let timeScale = 1;
    if (this.slowMoTimer > 0) {
      this.slowMoTimer = Math.max(0, this.slowMoTimer - realDt);
      const easeOut = Math.min(1, this.slowMoTimer / 0.4);
      timeScale = this.slowMoScale + (1 - this.slowMoScale) * (1 - easeOut);
    }
    // Jetwash Stunt slow-motion pulse: dip to 0.28 and ease smoothly back to 1.0 over the last 0.10 s
    if (this.jetwashSlowMoTimer > 0) {
      this.jetwashSlowMoTimer = Math.max(0, this.jetwashSlowMoTimer - realDt);
      const easeOut = Math.min(1, this.jetwashSlowMoTimer / 0.10);
      const jetwashScale = this.jetwashSlowMoScale + (1 - this.jetwashSlowMoScale) * (1 - easeOut);
      timeScale = Math.min(timeScale, jetwashScale);
    }
    // Pacific Barrel slow-motion pulse: dip to 0.28 and ease smoothly back to 1.0 over the last 0.14 s
    if (this.barrelSlowMoTimer > 0) {
      this.barrelSlowMoTimer = Math.max(0, this.barrelSlowMoTimer - realDt);
      const easeOut = Math.min(1, this.barrelSlowMoTimer / 0.14);
      const barrelScale = this.barrelSlowMoScale + (1 - this.barrelSlowMoScale) * (1 - easeOut);
      timeScale = Math.min(timeScale, barrelScale);
    }
    const dt = realDt * timeScale;

    if (this.isGameplayActive()) {
      if (this.jetwashCooldown > 0) {
        this.jetwashCooldown = Math.max(0, this.jetwashCooldown - realDt);
      }
      if (this.tileSlashCooldown > 0) {
        this.tileSlashCooldown = Math.max(0, this.tileSlashCooldown - realDt);
      }
      if (this.poolTransferCooldown > 0) {
        this.poolTransferCooldown = Math.max(0, this.poolTransferCooldown - realDt);
      }
      if (this.pacificaCrowdHypeCooldown > 0) {
        this.pacificaCrowdHypeCooldown = Math.max(0, this.pacificaCrowdHypeCooldown - realDt);
      }
      if (this.lastPoolSeenTimer > 0) {
        this.lastPoolSeenTimer = Math.max(0, this.lastPoolSeenTimer - realDt);
      }
    }

    const activeParkId = this.landingPage.getSelectedPark().id;
    const isPacifica = activeParkId === 'pacifica_bowl';
    const swellState = this.pacificSwellEvent.update(dt, this.controller.position, isPacifica);
    this.worldScene.setPacificaBigSwell(swellState.swellFactor);
    if (swellState.justStarted && this.isGameplayActive()) {
      this.hud.showMissionToast(t('pacifica.bigSwellIncoming'));
    }
    this.hotSpotZone.update(dt, timeSec, this.controller.position, activeParkId);
    const inHotSpot = this.hotSpotZone.isSkaterInside(this.controller.position);
    (this.controller as unknown as { hotSpotMultiplier?: number }).hotSpotMultiplier = inHotSpot
      ? 2.0
      : 1.0;
    this.hud.updateHotSpotStatus(
      this.hotSpotZone.activeSpot?.name ?? null,
      this.hotSpotZone.activeTimer,
      inHotSpot
    );

    const wasGroundedBeforeUpdate = this.controller.isGrounded;
    const prevAirTime = this.controller.airTime;
    const prevSkaterX = this.controller.position.x;
    const prevSkaterZ = this.controller.position.z;

    const isChefBriefingPaused =
      this.tacoChefQuest.isBriefingActive() ||
      this.dogtownNeighbor.isBriefingActive() ||
      Boolean(this.farolEvents?.isBriefingActive());
    const input = this.buildInputState(timeSec);
    this.syncSessionTimerPause();
    // Latched for the whole frame, so the trick that completes the drill is still practice
    const isPractice = this.hud.sessionTimerPaused;
    if (!isChefBriefingPaused) {
    this.controller.update(dt, input, (ev) => {
      this.tutorial.notifyManeuver(ev);
      this.firstRunDrill.notifyManeuver(ev);
      const farolSwellMult =
        activeParkId === 'nazare_farol' && this.farolEvents
          ? this.farolEvents.getScoreMultiplier()
          : 1;
      const pointScale = (this.inOutlawSpotlight ? 2.5 : 1.0) * farolSwellMult;
      const effectiveEv =
        pointScale > 1.0 && ev.points > 0
          ? { ...ev, points: Math.round(ev.points * pointScale) }
          : ev;
      if (!isPractice) {
        this.hud.onManeuver(effectiveEv);
        this.progression.onManeuver(effectiveEv, inHotSpot);
        this.tacoChefQuest.notifyManeuver(effectiveEv);
        this.dogtownNeighbor.notifyManeuver(effectiveEv);
        if (activeParkId === 'nazare_farol' && this.farolEvents) {
          this.coverShoot.notifyManeuver(effectiveEv);
          this.farolEvents.notifyManeuver(effectiveEv, this.controller.position);
          const curZone =
            effectiveEv.zone ||
            this.parkSurface.sample(this.controller.position.x, this.controller.position.z).zoneName;
          if (curZone === 'Fort Courtyard Skate Pool' && (effectiveEv.trick || effectiveEv.points > 0)) {
            this.farolEvents.notifyFortPoolTrick();
          }
        }
        this.syncProgressionUI();
        if (this.inOutlawSpotlight && effectiveEv.points > 0) {
          const esc = this.afterHoursWanted.notifyTrickLanded(effectiveEv.points);
          if (esc.escalatedToStar !== null) {
            this.announceWantedStar(esc.escalatedToStar);
          }
        }
      }
      if (ev.trick) {
        // Every scoring trick: big swoosh, slow motion, zoom-in and its name on screen
        const perfect = ev.quality === 'PERFECT';
        this.audio.playTrickSwoosh(ev.trick, perfect);
        this.slowMoTimer = this.slowMoDuration;
        this.surfCamera.triggerSnapZoom(this.slowMoDuration + 0.2);
        if (ev.trick === 'INDYGRAB') {
          this.surfCamera.triggerIndyOrbit(this.slowMoDuration + 0.35);
        }
        this.hud.showTrickBanner(ev.name, perfect);
        try {
          track('trick', { trick: ev.trick, quality: ev.quality, points: effectiveEv.points });
        } catch {}
      }

      // Presentation above still plays in practice; bonuses, stunts and quest hooks do not
      if (isPractice) return;

      if (this.isGameplayActive() && !this.controller.isBailing && ev.points >= 350) {
        const hype = this.parkCrew?.checkCrowdHype(this.controller.position, ev.points);
        if (hype) {
          this.hud.addBonusScore(hype.bonus);
          this.progression.recordSessionScore(this.hud.totalScore);
          this.syncProgressionUI();
          const npcName = t(`crew.${hype.npcId}.name` as TranslationKey);
          const npcIcon = this.getCrewNpcIcon(hype.npcId);
          const shoutoutKeys: TranslationKey[] = [
            `crew.${hype.npcId}.hype1` as TranslationKey,
            `crew.${hype.npcId}.hype2` as TranslationKey,
          ];
          const idx = this.crowdHypeQuoteIdx[hype.npcId] % shoutoutKeys.length;
          this.crowdHypeQuoteIdx[hype.npcId] = idx + 1;
          this.hud.showCrewDialogue(npcIcon, npcName, t(shoutoutKeys[idx]), 3200);
          this.audio.playPretzelPickup(false);
        }
      }

      const isAirManeuver =
        ev.trick === 'INDYGRAB' || /\b(air|ollie|indy)\b/i.test(ev.name);
      if (isAirManeuver && this.canTriggerJetwashStunt(activeParkId)) {
        this.triggerJetwashStunt();
      }

      const isPacificaBarrelTrick =
        isAirManeuver ||
        ev.trick === 'SNAP' ||
        ev.trick === 'LAYBACK' ||
        /\b(snap|layback)\b/i.test(ev.name);
      if (isPacificaBarrelTrick && this.canTriggerPacificaBarrel(activeParkId, swellState)) {
        this.triggerPacificaBarrel();
      }

      if (ev.trick === 'SNAP' || ev.trick === 'LAYBACK' || ev.trick === 'BERTSLIDE') {
        this.tryTriggerPacificaTileSlash(activeParkId);
      }
    });
    }
    if (this.controller.pumpEventSeq !== this.lastPumpEventSeq) {
      this.lastPumpEventSeq = this.controller.pumpEventSeq;
      this.audio.playPumpWhoosh(
        Math.max(0.65, this.controller.lastPumpSurge),
        this.controller.lastPumpType === 'wall'
      );
      this.hud.triggerPumpPulse(this.controller.lastPumpType);
      if (!isPractice) {
        this.tacoChefQuest.notifyPump();
        this.dogtownNeighbor.notifyPump();
      }
      this.firstRunDrill.notifyPump(this.controller.lastPumpType);
    }
    if (this.controller.kickPushSoundSeq !== this.lastKickPushSoundSeq) {
      this.lastKickPushSoundSeq = this.controller.kickPushSoundSeq;
      this.audio.playKickPush();
    }
    this.worldScene.update(timeSec);
    this.worldScene.sunShadows.focus.copy(this.controller.position);
    this.skaterVisuals.update(dt, this.controller);
    this.pretzels.update(dt, this.controller.position);
    this.flowLine.quietDropOut = this.farolRace?.isRunning() ?? false;
    this.flowLine.update(dt, timeSec, this.controller);
    this.tutorial.update(realDt, this.controller, input);
    const helpModalEl = document.getElementById('help-modal');
    const isHelpOpen = Boolean(helpModalEl && !helpModalEl.classList.contains('hidden'));
    const drillPaused =
      this.landingPage.isVisible ||
      this.tutorial.isOpen() ||
      this.hud.isDialogueOverlayOpen() ||
      isChefBriefingPaused ||
      isHelpOpen ||
      this.hud.sessionEnded;
    this.firstRunDrill.setPaused(drillPaused);
    this.firstRunDrill.update(realDt, this.controller, input);
    this.hud.firstRunDrillActive = this.firstRunDrill.isVisible();

    const isGameplayActive = this.isGameplayActive();

    if (isGameplayActive) {
      if (
        !isPractice &&
        !this.controller.isGrounded &&
        this.controller.airTime > 0.08 &&
        this.canTriggerJetwashStunt(activeParkId)
      ) {
        this.triggerJetwashStunt();
      }

      if (isPacifica) {
        if (
          !isPractice &&
          !this.controller.isGrounded &&
          this.controller.airTime > 0.08 &&
          this.canTriggerPacificaBarrel(activeParkId, swellState)
        ) {
          this.triggerPacificaBarrel();
        }

        if (
          !isPractice &&
          this.controller.isGrounded &&
          (this.controller.snapActive ||
            this.controller.laybackActive ||
            this.controller.bertSlideActive)
        ) {
          this.tryTriggerPacificaTileSlash(activeParkId);
        }

        if (
          swellState.isPeakWindow &&
          !this.controller.isBailing &&
          this.controller.isGrounded &&
          this.controller.speed > 0.6
        ) {
          const tailwindBonus = Math.max(0, swellState.tailwindMultiplier - 1.0);
          if (tailwindBonus > 0) {
            const speedCap = this.controller.maxSpeedLimit * 0.96;
            if (this.controller.speed < speedCap) {
              this.controller.speed = Math.min(
                speedCap,
                this.controller.speed + tailwindBonus * 2.2 * dt
              );
            }
            this.controller.flowMeter = Math.min(
              100,
              this.controller.flowMeter + tailwindBonus * 4.0 * dt
            );
          }
        }

        if (this.controller.isBailing) {
          this.airTakeoffPoolId = null;
          this.lastPacificaPoolId = null;
          this.lastPoolSeenTimer = 0;
        } else {
          if (wasGroundedBeforeUpdate && !this.controller.isGrounded) {
            this.airTakeoffPoolId =
              this.parkSurface.getPacificaPoolId(prevSkaterX, prevSkaterZ) ??
              (this.lastPoolSeenTimer > 0 ? this.lastPacificaPoolId : null);
          }

          if (this.controller.isGrounded) {
            const curPoolId = this.parkSurface.getPacificaPoolId(
              this.controller.position.x,
              this.controller.position.z
            );
            if (curPoolId) {
              this.lastPacificaPoolId = curPoolId;
              this.lastPoolSeenTimer = 0.65;
            }

            if (!wasGroundedBeforeUpdate) {
              let didPoolTransfer = false;
              if (
                !isPractice &&
                curPoolId &&
                this.airTakeoffPoolId &&
                curPoolId !== this.airTakeoffPoolId &&
                this.poolTransferCooldown <= 0
              ) {
                didPoolTransfer = true;
                this.poolTransferCooldown = 2.5;
                this.hud.awardBonusPoints(
                  1200,
                  `${t('pacifica.poolTransfer')} +${formatNum(1200)}`
                );
                this.progression.recordSessionScore(this.hud.totalScore);
                this.syncProgressionUI();
                this.audio.playTileClack(0.85);
                this.beachLife.triggerSpectatorCheer(2.6);
                this.tacoChefQuest.notifyPoolTransfer();
              }
              this.airTakeoffPoolId = null;

              if (!isPractice && prevAirTime >= 0.25) {
                this.tacoChefQuest.notifyAirLanding(prevAirTime);
              }

              if (!isPractice && prevAirTime >= 0.48 && this.pacificaCrowdHypeCooldown <= 0) {
                this.triggerPacificaCrowdHype(!didPoolTransfer);
              }
            }
          }
        }
      }
      if (
        !isPractice &&
        activeParkId === 'dogtown_pool' &&
        !wasGroundedBeforeUpdate &&
        this.controller.isGrounded &&
        !this.controller.isBailing &&
        prevAirTime >= 0.24
      ) {
        this.dogtownNeighbor.notifyAirLanding(prevAirTime);
        if (prevAirTime >= 0.75) this.worldScene.dogtownYardLife.cheer();
      }
      if (
        this.parkSurface.getParkId() !== 'dogtown_pool' &&
        this.parkSurface.getParkId() !== 'nazare_farol'
      ) {
        const crewState = this.parkCrew.update(dt, this.controller.position, this.controller.speed);
        this.hud.updateCrewInteract(
          crewState.canInteract,
          crewState.npcId,
          this.touchControls.isTouchActive()
        );
        this.hud.updateCrewQuestPill(
          crewState.questState,
          crewState.npcId,
          crewState.collected,
          crewState.total
        );

        if (crewState.newlyCollected && !crewState.justCompleted) {
          this.audio.playPretzelPickup(false);
          const collectKey = `crew.${crewState.npcId}.collectToast` as TranslationKey;
          this.hud.showMissionToast(
            t(collectKey, { collected: crewState.collected, total: crewState.total })
          );
        }

        if (crewState.justCompleted) {
          this.hud.addBonusScore(crewState.bonusPoints);
          const { newRank, missionTitle } = this.progression.recordCrewMissionCompleted(
            crewState.npcId
          );
          this.syncProgressionUI();
          this.audio.playPretzelPickup(true);

          const npcName = t(`crew.${crewState.npcId}.name` as TranslationKey);
          const npcIcon = this.getCrewNpcIcon(crewState.npcId);
          const doneQuoteKey = `crew.${crewState.npcId}.dialogueJustCompleted` as TranslationKey;
          this.hud.showCrewDialogue(npcIcon, npcName, t(doneQuoteKey));

          if (!newRank) {
            this.hud.showMissionToast(
              t('crew.completedToast', {
                mission: missionTitle,
                pts: formatNum(crewState.bonusPoints),
              })
            );
            this.hud.showTrickBanner(
              t('crew.completedBanner', { pts: formatNum(crewState.bonusPoints) }),
              true
            );
          }
        }
      } else {
        this.hud.updateCrewInteract(false, 'kai', false);
      }

      const wantedState = this.afterHoursWanted.update(
        dt,
        this.controller.position,
        this.controller.speed
      );
      this.inOutlawSpotlight = wantedState.inOutlawSpotlight;
      this.hud.updateWantedStatus(wantedState);

      if (wantedState.newlyKnockedSign) {
        this.audio.playManeuverChime();
        if (wantedState.escalatedToStar === null) {
          this.hud.showMissionToast(
            t('wanted.signKnockedToast', {
              count: wantedState.signsKnocked,
              total: wantedState.totalSigns,
            })
          );
        }
      }

      if (wantedState.escalatedToStar !== null) {
        this.announceWantedStar(wantedState.escalatedToStar);
      }

      if (wantedState.justBusted) {
        this.hud.showBailBanner(t('wanted.bustedBanner'));
        this.hud.showMissionToast(t('wanted.bustedToast'));
        this.controller.comboCount = 0;
        this.controller.comboScore = 0;
        this.controller.speed = Math.min(this.controller.speed, 1.0) * 0.2;
        this.audio.playBailSound();
        this.surfCamera.triggerBailShake(0.32, 0.22);
      }

      if (wantedState.justEscapedSpray) {
        const ptsStr = formatNum(wantedState.escapeBonus);
        this.hud.awardBonusPoints(
          wantedState.escapeBonus,
          t('wanted.sprayEscapeBanner', { pts: ptsStr })
        );
        this.hud.showMissionToast(t('wanted.sprayEscapeToast', { pts: ptsStr }));
        this.audio.playPretzelPickup(true);
      }
    }

    this.airportFlyover.update(dt, activeParkId);
    this.pelicanFlyover.update(dt, activeParkId);
    this.dolphinPod.update(dt, activeParkId);
    this.beachLife.update(dt, activeParkId);
    this.pacificaDressing.update(dt, this.controller.position);
    const nazareEvents = this.nazareBigWaves.update(
      dt,
      this.controller.position,
      isGameplayActive && !this.controller.isBailing,
      activeParkId
    );
    if (nazareEvents.justTriggeredLoopPad) {
      this.controller.resetToSpawn();
      this.controller.speed = 4.2;
      this.skaterVisuals.resetTrail();
      this.surfCamera.reset(this.controller);
      this.audio.playManeuverChime();
      this.hud.showTrickBanner('⬆️ TOP OF ESTRADA DO FAROL — DROP IN!', true, 'hype');
    }
    if (activeParkId === 'nazare_farol') {
      const skaterPos = this.controller.position;
      const speedKmh = this.controller.speed * 3.6;

      if (this.farolSkyDeckCooldown > 0) {
        this.farolSkyDeckCooldown = Math.max(0, this.farolSkyDeckCooldown - realDt);
      }
      if (this.farolRescueGapCooldown > 0) {
        this.farolRescueGapCooldown = Math.max(0, this.farolRescueGapCooldown - realDt);
      }
      if (this.farolCabRoofCooldown > 0) {
        this.farolCabRoofCooldown = Math.max(0, this.farolCabRoofCooldown - realDt);
      }

      if (this.farolPlazaLife) {
        this.farolPlazaLife.update(timeSec, dt, skaterPos);
        if (isGameplayActive && !this.controller.isBailing) {
          this.farolPlazaLife.resolveCarCollision?.(skaterPos);
        }
      }
      if (this.farolWaveWatchers) {
        this.farolWaveWatchers.update(dt, skaterPos, {
          burstTime: this.farolWaveBurst?.getBurstTime() ?? null,
          swellIntensity: this.farolEvents?.getSwellIntensity() ?? 0,
        });
        if (isGameplayActive && !this.controller.isBailing) {
          this.farolWaveWatchers.resolveCollision(skaterPos);
        }
      }

      if (this.farolEvents) {
        this.farolEvents.update(timeSec, dt, skaterPos, speedKmh, {
          isGameplayActive: isGameplayActive && !isPractice,
          isBailing: this.controller.isBailing,
          isAirborne: !this.controller.isGrounded,
          airTimeSec: this.controller.airTime,
        });
      }

      const farolSwellIntensity = this.farolEvents?.getSwellIntensity() ?? 0;
      const farolSwellMult = this.farolEvents?.getScoreMultiplier() ?? 1;
      this.worldScene.setNazareSwellFog(farolSwellIntensity);

      if (this.farolAtmosphere) {
        this.farolAtmosphere.update(timeSec, dt, skaterPos, speedKmh, farolSwellIntensity);
      }

      const isScoringPlay = isGameplayActive && !isPractice && !isChefBriefingPaused;
      this.farolRace?.update(timeSec, dt, skaterPos, {
        isActive: isScoringPlay,
        isBailing: this.controller.isBailing,
      });
      this.nazareBigWaves.setNight(this.worldScene.mode === 'night');
      this.farolWaveBurst?.update(dt, skaterPos, {
        isActive: isScoringPlay,
        isBailing: this.controller.isBailing,
        isNight: this.worldScene.mode === 'night',
        swellIntensity: farolSwellIntensity,
      });

      // Nazaré Farol Wave 2 & 3 Bonus Obstacle & Cover Shot Detectors
      if (isGameplayActive && !isPractice) {
        if (this.controller.isBailing) {
          this.farolRescueTakeoffArmed = false;
          this.farolRescueGapPassedOver = false;
        } else {
          const { s, d } = worldToRoad(skaterPos.x, skaterPos.z, this.farolRoadCoord);
          const aboveRoad = skaterPos.y - roadGradeY(s) - roadBankY(s, d);
          const { rescueGap, skyDeck, truck } = FAROL_FEATURES;

          // 1. Rescue Jet-Ski Gap: takeoff ramp, over the trailer, land on or after the landing ramp
          const gapOffset = Math.abs(d - rescueGap.d);
          if (gapOffset <= 1.45 && s >= rescueGap.takeoffS0 - 0.3 && s <= rescueGap.takeoffS1 + 1.0) {
            this.farolRescueTakeoffArmed = true;
          } else if (s < rescueGap.takeoffS0 - 3.5 || s > rescueGap.landingS1 + 12.0 || gapOffset > 5.0) {
            this.farolRescueTakeoffArmed = false;
            this.farolRescueGapPassedOver = false;
          }

          if (
            this.farolRescueTakeoffArmed &&
            !this.controller.isGrounded &&
            gapOffset <= 1.75 &&
            s >= rescueGap.landingS0 - 2.0 &&
            s <= rescueGap.landingS0 + 0.5
          ) {
            this.farolRescueGapPassedOver = true;
          }

          if (
            this.controller.isGrounded &&
            this.farolRescueGapPassedOver &&
            s >= rescueGap.landingS0 - 0.5 &&
            this.farolRescueGapCooldown <= 0
          ) {
            const pts = 750 * farolSwellMult;
            this.farolRescueGapCooldown = 4.0;
            this.farolRescueTakeoffArmed = false;
            this.farolRescueGapPassedOver = false;
            this.hud.awardBonusPoints(pts, `🚤 RESCUE GAP! +${formatNum(pts)}`);
            this.progression.recordSessionScore(this.hud.totalScore);
            this.syncProgressionUI();
            this.audio.playManeuverChime();
            this.farolEvents?.notifyRescueGap();
          }

          // 2. Cliffside Sky-Deck High-Line (elevated +1.68m above the road)
          if (
            this.farolSkyDeckCooldown <= 0 &&
            d >= skyDeck.d0 - 0.25 &&
            d <= skyDeck.d1 + 0.2 &&
            s >= skyDeck.deckS0 &&
            s <= skyDeck.deckS1 &&
            aboveRoad >= 1.2
          ) {
            const pts = 1000 * farolSwellMult;
            this.farolSkyDeckCooldown = 6.0;
            this.hud.awardBonusPoints(pts, `🌉 SKYLINE TRANSFER! +${formatNum(pts)}`);
            this.progression.recordSessionScore(this.hud.totalScore);
            this.syncProgressionUI();
            this.audio.playManeuverChime();
          }

          // 3. Pickup Cab Roof Jump (y_rel >= 1.65m, >= 28 km/h)
          if (
            this.farolCabRoofCooldown <= 0 &&
            speedKmh >= 28 &&
            Math.abs(d - truck.d) <= 1.3 &&
            s >= truck.cabDeckS0 - 0.6 &&
            s <= truck.cabDeckS1 + 1.2 &&
            aboveRoad >= 1.65
          ) {
            this.farolCabRoofCooldown = 3.0;
            this.farolEvents?.notifyCabRoofJump(speedKmh);
          }

          // 4. Air landing forward for Farol Cover Shot quest
          if (
            !wasGroundedBeforeUpdate &&
            this.controller.isGrounded &&
            prevAirTime >= 0.24
          ) {
            this.farolEvents?.notifyAirLanding(prevAirTime, skaterPos, speedKmh);
          }
        }
      }
    }
    this.scooterRider.update(dt, timeSec, activeParkId);

    const tacoEvents = this.tacoChefQuest.update(
      dt,
      this.controller.position,
      isGameplayActive && !isPractice,
      this.controller.isBailing,
      this.hud.totalScore
    );
    if (tacoEvents.justOpenedBriefing) {
      this.audio.playTacoOrderBell();
      this.keys.clear();
    }
    if (tacoEvents.justStarted) {
      this.audio.playTacoOrderBell();
      this.hud.showTrickBanner(
        `🌮 CHEF'S SPECIAL: ${tacoEvents.startedSummary}!`,
        false,
        'hype'
      );
    }
    if (tacoEvents.justCompletedObjective && !tacoEvents.justCompletedQuest) {
      this.audio.playManeuverChime();
    }
    if (tacoEvents.justCompletedQuest) {
      this.hud.awardBonusPoints(
        tacoEvents.rewardPts,
        `🌮 CHEF'S SPECIAL! +${formatNum(tacoEvents.rewardPts)}`
      );
      this.controller.flowMeter = Math.min(100, this.controller.flowMeter + tacoEvents.flowBoost);
      this.progression.recordSessionScore(this.hud.totalScore);
      this.syncProgressionUI();
      this.audio.playTacoQuestComplete();
      this.beachLife.triggerSpectatorCheer(3.0);
    }
    if (tacoEvents.justExpired) {
      this.hud.showMissionToast('🌮 ORDER COLD — ROLL BY FOR NEXT SPECIAL');
    }

    const neighborEvents = this.dogtownNeighbor.update(
      dt,
      this.controller.position,
      isGameplayActive && !isPractice,
      this.controller.isBailing,
      this.hud.totalScore
    );
    if (neighborEvents.justOpenedBriefing) {
      this.audio.playNeighborHeyAlert();
      this.keys.clear();
    }
    if (neighborEvents.justStarted) {
      this.audio.playNeighborHeyAlert();
      this.hud.showTrickBanner(
        `🤬 MR. HENDERSON: ${neighborEvents.startedSummary}!`,
        false,
        'hype'
      );
    }
    if (neighborEvents.justCompletedObjective && !neighborEvents.justCompletedQuest) {
      this.audio.playManeuverChime();
    }
    if (neighborEvents.justCompletedQuest) {
      this.hud.awardBonusPoints(
        neighborEvents.rewardPts,
        `🛹 DOGTOWN LEGEND! +${formatNum(neighborEvents.rewardPts)}`
      );
      this.controller.flowMeter = Math.min(100, this.controller.flowMeter + neighborEvents.flowBoost);
      this.progression.recordSessionScore(this.hud.totalScore);
      this.syncProgressionUI();
      this.audio.playDogtownVictoryHorn();
      this.worldScene.dogtownYardLife.cheer(3);
    }
    if (neighborEvents.justExpired) {
      this.hud.showMissionToast('🤬 COPS CALLED — ROLL BY THE FENCE TO TRY AGAIN!');
    }

    this.dogtownPlay?.update(dt, {
      isActive: isGameplayActive && !isChefBriefingPaused && !this.hud.sessionEnded,
      isPractice,
      isNight: this.worldScene.mode === 'night',
      isZen: this.hud.endlessMode,
      timeLeft: this.hud.sessionTimeRemaining,
    });

    this.hud.updateTacoQuestStatus(
      activeParkId === 'dogtown_pool'
        ? this.dogtownNeighbor.getHUDState()
        : this.tacoChefQuest.getHUDState()
    );

    this.surfCamera.update(realDt, this.controller, this.parkSurface);
    this.worldScene.updateLensFlare(this.surfCamera.camera, realDt, timeSec, this.parkSurface);
    const prevActiveComboScore = this.hud.activeComboBase * this.hud.comboMultiplier;
    const prevHudTotalScore = this.hud.totalScore;
    this.hud.update(isChefBriefingPaused ? 0 : dt, this.controller);
    if (
      !isPractice &&
      isPacifica &&
      isGameplayActive &&
      !this.controller.isBailing &&
      prevActiveComboScore >= 2500 &&
      this.hud.comboMultiplier === 0 &&
      this.hud.totalScore >= prevHudTotalScore + prevActiveComboScore &&
      this.pacificaCrowdHypeCooldown <= 0
    ) {
      this.triggerPacificaCrowdHype(true);
    }
    if (!isPractice) {
      this.progression.update(
        dt,
        this.controller,
        this.hud.totalScore,
        this.hud.getCurrentOrBestComboScore(),
        this.pretzels.collectedCount
      );
    }
    const shouldStopSurfAudio =
      document.hidden ||
      this.landingPage.isVisible ||
      this.hud.isSummaryModalOpen() ||
      this.isScrollableModalOpen() ||
      this.flowLine.isExportModalOpen() ||
      this.landingPage.isLeaderboardModalOpen();

    if (shouldStopSurfAudio) {
      this.audio.stopSurfskateAudio();
    } else {
      this.audio.update(this.controller);
      this.audio.updateSurfskateAudio(
        this.controller.speed,
        Math.abs(this.controller.leanAngle),
        this.controller.isGrounded,
        this.controller.isSlidingNow,
        this.controller.railDriftIntensity
      );
    }
    this.audio.updateOceanAmbience(
      dt,
      isPacifica && !shouldStopSurfAudio,
      this.controller.position.z,
      swellState.swellFactor
    );

    const ctrlAny = this.controller as unknown as {
      sessionTimer?: number;
      sessionFinished?: boolean;
    };
    if (
      !this.hud.endlessMode &&
      !this.summaryShownForSession &&
      (this.hud.sessionEnded ||
        Boolean(ctrlAny.sessionFinished) ||
        (typeof ctrlAny.sessionTimer === 'number' &&
          ctrlAny.sessionTimer <= 0 &&
          !this.isOvertimeWait()))
    ) {
      this.showSessionSummaryModal();
    }

    // FPS measurement, live HUD counter and auto-quality watchdog (steps down and back up)
    const rungChanged = this.autoQuality.update(frameMs);

    this.fpsDisplayTimer += realDt;
    if (this.fpsDisplayTimer >= 0.35) {
      this.fpsDisplayTimer = 0;
      this.hud.updateFPS(this.autoQuality.fps);
      this.syncProgressionUI();
    }

    if (rungChanged) {
      const before = this.effectiveQuality;
      this.followRung();
      const now = this.effectiveQuality;
      if (now !== before) {
        const label = now === 'low' ? 'PERFORMANCE' : now.toUpperCase();
        this.hud.showTrickBanner(t('hud.autoQualityBanner', { quality: label }), false, 'hype');
      }
    }

    this.updateDetail();
    this.postFX.setLook(activeParkId, this.worldScene.mode);
    this.postFX.render(this.scene, this.surfCamera.camera);
    this.coverShoot.update(realDt, dt);
    this.perf?.end();
  }
}

/** People and garden models of a park arrive after the park itself. */
const LATE_MODELS_MS = 5000;

/** Resolves when nothing is being loaded any more, or after `maxMs`. */
async function loadersIdle(maxMs: number): Promise<void> {
  const deadline = performance.now() + maxMs;
  let quiet = 0;
  // Quiet twice in a row: one finished file often starts the next
  while (quiet < 2 && performance.now() < deadline) {
    quiet = loading.active ? 0 : quiet + 1;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

const loading = { active: false };
THREE.DefaultLoadingManager.onStart = () => (loading.active = true);
THREE.DefaultLoadingManager.onLoad = () => (loading.active = false);

function isBelow(object: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (o === root) return true;
  return false;
}

function initGame(): void {
  document.documentElement.classList.toggle('is-phone', IS_PHONE);
  const existingGame = (window as unknown as Record<string, unknown>).surfskateGame;
  if (!existingGame) {
    const game = new SurfskateMunichGame();
    (window as unknown as Record<string, unknown>).surfskateGame = game;
  }
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', () => initGame());
} else {
  initGame();
}
