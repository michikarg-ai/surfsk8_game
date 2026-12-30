import * as THREE from 'three';
import type { SurfAudio } from '../audio/SurfAudio';
import type { SurfCamera } from '../camera/SurfCamera';
import { formatNum, t, TranslationKey } from '../i18n/i18n';
import type { SurfskateController } from '../physics/SurfskateController';
import type { SurfHUD } from '../ui/SurfHUD';
import { DogtownDogActor } from './DogtownDog';
import { DogtownDust, DogtownFenceFlap, DogtownSaucer, DogtownSprinkler, DogtownYardOverlay } from './DogtownEffects';
import {
  DOGTOWN_ENCOUNTER, DogEncounter, ENCOUNTER_IDS, EncounterCue, EncounterHost, EncounterId, EncounterResult,
  EncounterScheduler, QuakeEncounter, SaucerEncounter, SkaterView, SprinklerEncounter,
} from './DogtownEncounters';
import { DogtownKnockables, KnockEvent } from './DogtownKnockables';
import { loadDogtownDog, loadDogtownProps } from './DogtownModels';
import type { DogtownNeighborEvent } from './DogtownNeighborEvent';
import { DogtownPlayHud } from './DogtownPlayHud';
import { DOGTOWN_SPOTS, DogtownPoolSpots, POOL_SPOT_IDS, PoolRoundMode, PoolSpotEvent, PoolSpotId } from './DogtownPoolSpots';

/** Everything there is to play with in Dogtown Backyard besides riding: pool spots, garden things, surprises. */

export interface DogtownPlayDeps {
  scene: THREE.Scene;
  camera: SurfCamera;
  controller: SurfskateController;
  hud: SurfHUD;
  audio: SurfAudio;
  neighbor: DogtownNeighborEvent;
  sampleGroundY: (x: number, z: number) => number;
  /** Points were given: the score has to be saved and shown */
  onScored: () => void;
  cheer: () => void;
}

export interface DogtownPlayFrame {
  /** Gameplay runs: no dialog, no tutorial window */
  isActive: boolean;
  /** Tutorial or first ride drill: nothing pays, nothing surprises */
  isPractice: boolean;
  isNight: boolean;
  isZen: boolean;
  timeLeft: number;
}

const SEEN_KEY = 'surfsk8.dogtownEncounters.v1';
const MAX_BOOST_SPEED = 8.5;

function readSeen(): Set<EncounterId> {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]');
    return new Set(ENCOUNTER_IDS.filter((id) => Array.isArray(list) && list.includes(id)));
  } catch {
    return new Set();
  }
}

export class DogtownPlay implements EncounterHost {
  public readonly groundY: (x: number, z: number) => number;
  public readonly dust: DogtownDust;
  public knockables!: DogtownKnockables;
  public readonly skater: SkaterView = {
    position: new THREE.Vector3(), vx: 0, vz: 0, speed: 0, grounded: true, bailing: false, pumped: false,
  };
  public readonly scheduler: EncounterScheduler;
  public readonly spots: DogtownPoolSpots;
  public dog: DogEncounter | null = null;
  public quake: QuakeEncounter;
  public saucer: SaucerEncounter;
  public sprinkler: SprinklerEncounter;

  private readonly hud: DogtownPlayHud;
  private readonly overlay: DogtownYardOverlay;
  private readonly flap: DogtownFenceFlap;
  private readonly saucerModel: DogtownSaucer;
  private readonly sprinklerModel: DogtownSprinkler;
  private dogActor: DogtownDogActor | null = null;
  private readonly seen = readSeen();
  private readonly paid = new Map<EncounterId, number>();
  private disposed = false;
  private pumpSeq = 0;
  private cardHold = 0;
  private floatTimer = 0;
  private shoutCd = 0;
  private knocksSinceShout = 0;
  private shoutIndex = 0;
  private practice = false;
  private night = false;
  private zen = false;
  private warmAgain = false;
  private warm: Array<{ object: THREE.Object3D; frames: number; y: number; visible: boolean }> = [];

  constructor(private readonly deps: DogtownPlayDeps) {
    const { scene } = deps;
    this.groundY = deps.sampleGroundY;
    this.hud = new DogtownPlayHud(POOL_SPOT_IDS);
    this.dust = new DogtownDust(scene);
    this.overlay = new DogtownYardOverlay(scene, this.groundY);
    this.flap = new DogtownFenceFlap(scene);
    this.saucerModel = new DogtownSaucer(scene);
    this.sprinklerModel = new DogtownSprinkler(scene, this.groundY);
    this.quake = new QuakeEncounter(this.overlay, this);
    this.saucer = new SaucerEncounter(this.saucerModel, this.overlay, this);
    this.sprinkler = new SprinklerEncounter(this.sprinklerModel, this);
    this.scheduler = new EncounterScheduler(Math.random, this.seen, () => {
      try {
        localStorage.setItem(SEEN_KEY, JSON.stringify([...this.seen]));
      } catch {
        // Private mode: the yard just forgets
      }
    });
    this.spots = new DogtownPoolSpots({
      scene,
      sampleGroundY: this.groundY,
      names: this.spotNames(),
      onSpot: (ev) => this.onSpot(ev),
      onKing: (mode, points, next) => this.onKing(mode, points, next),
      onTimeUp: () => deps.hud.showMissionToast(t('dt.spots.timeUp')),
      onChange: () => this.showSpots(),
    });
    this.pumpSeq = deps.controller.pumpEventSeq;
    this.warmHidden();
    this.resetSession(false);
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const models = await loadDogtownProps();
      if (this.disposed) {
        models.forEach((g) => g.dispose());
        return;
      }
      this.knockables = new DogtownKnockables({
        scene: this.deps.scene,
        camera: this.deps.camera.camera,
        models,
        sampleGroundY: this.groundY,
        onKnock: (ev) => this.onKnock(ev),
        onSound: (sound, strength) => this.deps.audio.playDogtownKnock(sound, strength),
        onDust: (x, y, z, s) => this.dust.puff(x, y, z, 4, 0.7 * s, 0.3),
      });
      // The dog needs a gnome, so it comes after the garden things
      const model = await loadDogtownDog();
      if (this.disposed) {
        model.geometry.dispose();
        return;
      }
      this.dogActor = new DogtownDogActor(model, this.groundY);
      this.dogActor.teleport(0, -8, 0);
      this.dogActor.update(0.016);
      this.deps.scene.add(this.dogActor.group);
      this.dog = new DogEncounter(this.dogActor, this.flap, this);
      this.warmHidden();
    } catch (err) {
      console.warn('[DogtownPlay] garden models could not be loaded:', err);
    }
  }

  private warmHidden(): void {
    this.warmAgain = Boolean(this.scheduler.current) || this.warm.length > 0;
    if (this.warmAgain) return;
    for (const o of [this.saucerModel.group, this.sprinklerModel.group, this.overlay.mesh]) this.warmUp(o);
    if (this.dog && this.dogActor && this.dog.state === 'hidden' && !this.dog.isLeaving) {
      this.dog.warmUp(true);
      this.warmUp(this.dogActor.group);
    }
    this.flap.knock(0.01);
  }

  /** Draws a hidden thing far below the deck for two frames, so its first real appearance does not stutter. */
  private warmUp(object: THREE.Object3D): void {
    this.warm.push({ object, frames: 3, y: object.position.y, visible: false });
    object.position.y = -90;
    object.visible = true;
    object.traverse((o) => {
      o.userData.dtCulled = o.frustumCulled;
      o.frustumCulled = false;
    });
  }

  private updateWarmUp(): void {
    for (const w of this.warm) {
      w.object.visible = true;
      if (--w.frames > 0) continue;
      w.object.position.y = w.y;
      w.object.visible = w.visible;
      w.object.traverse((o) => (o.frustumCulled = o.userData.dtCulled !== false));
    }
    this.warm = this.warm.filter((w) => w.frames > 0);
    if (this.warm.length === 0) this.dog?.warmUp(false);
  }

  private idleWarmUp(): void {
    if (this.warm.length) this.updateWarmUp();
    else if (this.warmAgain && !this.scheduler.current) this.warmHidden();
  }

  private spotNames(): Record<PoolSpotId, string> {
    const names = {} as Record<PoolSpotId, string>;
    for (const id of POOL_SPOT_IDS) names[id] = t(`dt.spot.${id}`).toUpperCase();
    return names;
  }

  public refreshLanguage(): void {
    this.spots.setNames(this.spotNames());
    this.hud.refreshLabels();
    this.showSpots();
  }

  // --- Points -------------------------------------------------------------------------------------------------

  private award(points: number, flow: number, label?: string, category: 'trick' | 'hype' = 'trick'): void {
    if (this.practice) return;
    if (label) this.deps.hud.awardBonusPoints(points, label, category);
    else this.deps.hud.addBonusScore(points);
    const c = this.deps.controller;
    c.flowMeter = Math.min(100, c.flowMeter + flow);
    this.deps.onScored();
  }

  private onSpot(ev: PoolSpotEvent): void {
    this.deps.audio.playDogtownSpot(ev.step);
    this.award(ev.points, DOGTOWN_SPOTS.spotFlow, `${t(`dt.spot.${ev.id}`).toUpperCase()} +${formatNum(ev.points)}`);
  }

  private onKing(mode: PoolRoundMode, points: number, next: PoolRoundMode): void {
    this.deps.audio.playDogtownVictoryHorn();
    this.award(points, DOGTOWN_SPOTS.kingFlow, t('dt.spots.king', { pts: formatNum(points) }), 'hype');
    this.deps.cheer();
    this.deps.hud.showMissionToast(t(next === 'order' ? 'dt.spots.nextOrder' : 'dt.spots.nextTimed', { sec: DOGTOWN_SPOTS.timeLimitSec }));
  }

  private showSpots(): void {
    // Called once from inside the constructor of the spots
    if (!this.spots) return;
    const s = this.spots.getState();
    this.hud.setSpots(s.lit, s.mode, s.next, s.timeLeft, s.running);
  }

  private onKnock(ev: KnockEvent): void {
    this.hud.showKnock(ev.points, ev.multiplier, ev.count, ev.total);
    this.award(ev.points, 2);
    if (ev.chaos) {
      if (ev.chaosPoints > 0) {
        this.award(ev.chaosPoints, 20, t('dt.knock.chaos', { pts: formatNum(ev.chaosPoints) }), 'hype');
        this.deps.cheer();
      }
      this.shout(true);
      return;
    }
    this.knocksSinceShout++;
    if (this.knocksSinceShout >= 3 && this.shoutCd <= 0) this.shout(false);
  }

  /** Mr. Henderson has seen it. */
  private shout(chaos: boolean): void {
    if (this.deps.neighbor.isBusy() || this.scheduler.current) return;
    this.knocksSinceShout = 0;
    this.shoutCd = 24;
    const key: TranslationKey = chaos ? 'dt.shout.chaos' : (['dt.shout.1', 'dt.shout.2', 'dt.shout.3'] as const)[this.shoutIndex++ % 3];
    this.deps.audio.playNeighborHeyAlert();
    this.deps.neighbor.getAngry(3);
    this.deps.hud.showCrewDialogue('🤬', 'MR. HENDERSON', t(key), 2600);
  }

  // --- EncounterHost ------------------------------------------------------------------------------------------

  public boost(amount: number): void {
    const c = this.deps.controller;
    if (!c.isBailing) c.speed = Math.max(c.speed, Math.min(MAX_BOOST_SPEED, c.speed + amount));
  }

  public rumble(level: number): void {
    this.deps.camera.setRumble(level);
  }

  public cue(cue: EncounterCue, level = 1): void {
    const a = this.deps.audio;
    switch (cue) {
      case 'fenceRattle': return a.playDogtownKnock('wood', 0.5);
      case 'fenceBurst': return a.playDogtownKnock('wood', 1);
      case 'bark': return a.playDogBark(1, 0.8 * level);
      case 'happyBark': return a.playDogBark(1.28, 0.7);
      case 'gnomeGrab': return a.playDogtownKnock('clay', 0.5);
      case 'rumble': return a.playQuakeRumble(14);
      case 'wave': return a.playQuakeWave();
      case 'saucerHum': return a.setDogtownLoop('saucer', level);
      case 'saucerZip': return a.playSaucerZip();
      case 'beamTick': return a.playDogtownSpot(level * 7, 0.35);
      case 'hiss': return a.setDogtownLoop('sprinkler', level);
      case 'splash': return a.playSplash();
      default:
    }
  }

  private scale(id: EncounterId): number {
    return (this.paid.get(id) ?? 0) > 1 ? DOGTOWN_ENCOUNTER.repeatScale : 1;
  }

  public report(result: EncounterResult, n = 0): void {
    const { hud, audio } = this.deps;
    const E = DOGTOWN_ENCOUNTER;
    const open = (key: string, bar: boolean): void => {
      hud.showTrickBanner(t(`dt.${key}.banner` as TranslationKey), true, 'hype');
      this.hud.showCard(t(`dt.${key}.title` as TranslationKey), t(`dt.${key}.text` as TranslationKey), 'live', bar);
      this.hud.setBar(bar ? (key === 'ufo' ? 0 : 1) : 0);
      this.cardHold = 0;
    };
    const close = (title: TranslationKey, text: TranslationKey, won: boolean): void => {
      this.hud.showCard(t(title), t(text), won ? 'done' : 'over', false);
      this.cardHold = 4;
      this.endEncounter();
    };
    switch (result) {
      case 'dogStart':
        open('dog', true);
        break;
      case 'dogSteal':
        this.hud.setText(t('dt.dog.steal'));
        break;
      case 'dogCaught': {
        const pts = n > 1 ? E.dogRepeatPoints * this.scale('dog') : E.dogPoints;
        this.award(pts, 30, t('dt.dog.caught', { pts: formatNum(pts) }), 'hype');
        audio.playDogtownVictoryHorn();
        this.deps.cheer();
        close('dt.dog.doneTitle', n > 1 ? 'dt.dog.doneAgain' : 'dt.dog.doneText', true);
        break;
      }
      case 'dogEscaped':
        close('dt.dog.goneTitle', 'dt.dog.goneText', false);
        break;
      case 'quakeStart':
        open('quake', false);
        break;
      case 'quakeRide': {
        const pts = (n === 1 ? E.quakePoints : E.quakeRepeatPoints) * this.scale('quake');
        this.award(pts, n === 1 ? 15 : 6, t('dt.quake.ride', { pts: formatNum(pts) }), 'hype');
        audio.playDogtownSpot(n);
        break;
      }
      case 'quakePump': {
        const pts = E.quakePumpPoints * this.scale('quake');
        this.award(pts, 10, t('dt.quake.pump', { pts: formatNum(pts) }));
        audio.playDogtownSpot(n + 2);
        break;
      }
      case 'quakeEnd':
        if (n > 0) this.deps.cheer();
        close(n > 0 ? 'dt.quake.doneTitle' : 'dt.quake.goneTitle', n > 0 ? 'dt.quake.doneText' : 'dt.quake.goneText', n > 0);
        break;
      case 'ufoStart':
        open('ufo', true);
        break;
      case 'ufoDone': {
        const pts = E.ufoPoints * this.scale('ufo');
        this.award(pts, 40, t('dt.ufo.done', { pts: formatNum(pts) }), 'hype');
        this.floatTimer = E.ufoFloatSec;
        audio.playDogtownVictoryHorn();
        close('dt.ufo.doneTitle', 'dt.ufo.doneText', true);
        break;
      }
      case 'ufoGone':
        close('dt.ufo.goneTitle', 'dt.ufo.goneText', false);
        break;
      case 'sprinklerStart':
        open('sprinkler', false);
        break;
      case 'sprinklerWet': {
        const pts = (n === 1 ? E.sprinklerPoints : E.sprinklerRepeatPoints) * this.scale('sprinkler');
        this.award(pts, 8, t('dt.sprinkler.wet', { pts: formatNum(pts) }), 'hype');
        break;
      }
      case 'sprinklerEnd':
        close(n > 0 ? 'dt.sprinkler.doneTitle' : 'dt.sprinkler.goneTitle', n > 0 ? 'dt.sprinkler.doneText' : 'dt.sprinkler.goneText', n > 0);
        break;
    }
  }

  // --- Life cycle ---------------------------------------------------------------------------------------------

  private startEncounter(id: EncounterId): void {
    this.paid.set(id, (this.paid.get(id) ?? 0) + 1);
    this.deps.neighbor.setBlocked(true);
    if (id === 'dog') this.dog?.start();
    else if (id === 'quake') this.quake.start();
    else if (id === 'ufo') this.saucer.start();
    else this.sprinkler.start();
  }

  private endEncounter(): void {
    this.scheduler.finish();
    this.deps.neighbor.setBlocked(false);
  }

  /** For tests and the curious: `surfskateGame.dogtownPlay.trigger('dog')` */
  public trigger(id: EncounterId): boolean {
    if (this.scheduler.current || this.deps.neighbor.isBusy() || !this.dog || this.warm.length > 0) return false;
    this.startEncounter(this.scheduler.begin(id));
    return true;
  }

  /** The garage opens, or the park changes: end everything that runs, without points. */
  public abortEncounter(): void {
    this.dog?.abort();
    if (this.quake.running) this.quake.stop();
    if (this.saucer.running) this.saucer.stop();
    if (this.sprinkler.running) this.sprinkler.stop(this.deps.camera.camera);
    this.deps.camera.setRumble(0);
    this.deps.audio.stopDogtownLoops();
    this.scheduler.abort();
    this.deps.neighbor.setBlocked(false);
    this.hud.reset();
    this.floatTimer = this.cardHold = 0;
  }

  public resetSession(zen: boolean): void {
    this.zen = zen;
    this.abortEncounter();
    this.dog?.reset();
    this.knockables?.resetSession();
    this.spots.resetSession();
    this.paid.clear();
    this.knocksSinceShout = 0;
    this.shoutCd = 8;
    this.scheduler.start(zen);
  }

  public update(dt: number, frame: DogtownPlayFrame): void {
    if (this.disposed) return;
    const { controller: c, camera, neighbor } = this.deps;
    this.idleWarmUp();
    this.practice = frame.isPractice;
    if (this.night !== frame.isNight) {
      this.night = frame.isNight;
      this.spots.setNight(this.night);
      // Day and night use other lights, so everything hidden is prepared once more
      this.warmHidden();
    }
    if (this.zen !== frame.isZen) {
      this.zen = frame.isZen;
      this.scheduler.start(frame.isZen);
    }
    // Dialogs stop the yard, but not the drawing of it
    const step = frame.isActive ? dt : 0;
    const s = this.skater;
    if (step > 0) {
      s.vx = (c.position.x - s.position.x) / step;
      s.vz = (c.position.z - s.position.z) / step;
      if (Math.hypot(s.vx, s.vz) > 25) s.vx = s.vz = 0;
    }
    s.position.copy(c.position);
    s.speed = c.speed;
    s.grounded = c.isGrounded;
    s.bailing = c.isBailing;
    s.pumped = c.pumpEventSeq !== this.pumpSeq;
    this.pumpSeq = c.pumpEventSeq;
    this.shoutCd -= step;

    const scoring = frame.isActive && !frame.isPractice && !c.isBailing;
    this.spots.update(step, c.position, camera.camera, scoring);

    if (this.knockables) {
      const loss = this.knockables.update(step, c.position, { isActive: frame.isActive, isScoring: scoring, isBailing: c.isBailing });
      if (loss > 0) c.speed *= 1 - loss;
    }

    if (this.floatTimer > 0) {
      this.floatTimer -= step;
      if (!c.isGrounded && !c.isBailing) c.velocity.y += 0.42 * 9.81 * step;
    }

    const next = this.scheduler.update(step, {
      active: frame.isActive && !frame.isPractice,
      blocked: neighbor.isBusy() || c.isBailing || !this.dog || this.dog.isLeaving || this.warm.length > 0,
      night: frame.isNight,
      timeLeft: frame.isZen ? null : frame.timeLeft,
    });
    if (next) this.startEncounter(next);

    this.dog?.update(step);
    this.dog?.updateLeaving(step);
    this.quake.update(step);
    this.saucer.update(step);
    this.sprinkler.update(step, camera.camera);
    this.updateCard(step);
    this.overlay.update(step, frame.isNight);
    this.dust.update(step, camera.camera, frame.isNight);
    this.hud.update(step);
  }

  private updateCard(dt: number): void {
    const id = this.scheduler.current;
    if (!id) {
      if (this.cardHold > 0 && (this.cardHold -= dt) <= 0) this.hud.hideCard();
      return;
    }
    if (id === 'dog' && this.dog) {
      const run = this.dog.fleeing;
      this.hud.setTime(run ? this.dog.timeLeft : null);
      this.hud.setBar(run ? this.dog.timeLeft / DOGTOWN_ENCOUNTER.dogSec : 1);
    } else if (id === 'quake') {
      this.hud.setTime(this.quake.timeLeft);
    } else if (id === 'ufo') {
      this.hud.setTime(this.saucer.timeLeft);
      this.hud.setBar(this.saucer.held / DOGTOWN_ENCOUNTER.ufoHoldSec);
    } else {
      this.hud.setTime(this.sprinkler.timeLeft);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.abortEncounter();
    this.disposed = true;
    this.spots.dispose();
    this.knockables?.dispose();
    this.dogActor?.dispose();
    this.dogActor?.group.removeFromParent();
    this.flap.dispose();
    this.overlay.dispose();
    this.saucerModel.dispose();
    this.sprinklerModel.dispose();
    this.dust.dispose();
    this.hud.dispose();
  }
}
