import { ManeuverEvent, SurfskateController } from '../physics/SurfskateController';
import { formatNum, onLangChange, t, TranslationKey } from '../i18n/i18n';
import type { BoardUnlockProgress } from '../config/SurfBoards';
import type { CrewNpcId } from '../world/ParkCrewEncounters';

export type GameModeId = 'jam' | 'flow_cup' | 'zen';

export interface SkaterRankInfo {
  level: number;
  icon: string;
  title: string;
  fullLabel: string;
}

export interface SurfMission {
  id: string;
  title: string;
  shortTitle: string;
  target: number;
  progress: number;
  completed: boolean;
  unit?: string;
}

export interface MedalInfo {
  id: 'none' | 'bronze' | 'silver' | 'gold' | 'sick';
  icon: string;
  label: string;
  threshold: number;
}

export interface SessionSummaryData {
  parkId: string;
  score: number;
  bestCombo: number;
  pretzels: number;
  highScore: number;
  isNewHighScore: boolean;
  medal: MedalInfo;
  nextMedal: MedalInfo | null;
  pointsToNextMedal: number;
  nearMissHint: string;
  rank: SkaterRankInfo;
  missions: SurfMission[];
}

interface PersistedProgressionState {
  version: 1;
  rankLevel: number;
  completedMissionIds: string[];
  totalCompletedMissions: number;
  parkHighScores: Record<string, number>;
  parkBestMedals: Record<string, MedalInfo['id']>;
  bestSessionScore?: number;
}

const STORAGE_KEY = 'surfsk8.progression.v1';

export const SKATER_RANKS: SkaterRankInfo[] = [
  { level: 1, icon: '🥉', title: 'GROM', fullLabel: '🥉 LVL 1 • GROM' },
  { level: 2, icon: '🌊', title: 'ASPHALT SURFER', fullLabel: '🌊 LVL 2 • ASPHALT SURFER' },
  { level: 3, icon: '⚡', title: 'BOWL CARVER', fullLabel: '⚡ LVL 3 • BOWL CARVER' },
  { level: 4, icon: '🔥', title: 'PARK LOCAL', fullLabel: '🔥 LVL 4 • PARK LOCAL' },
  { level: 5, icon: '💎', title: 'STYLE MASTER', fullLabel: '💎 LVL 5 • STYLE MASTER' },
  { level: 6, icon: '👑', title: 'SOUL SURFER LEGEND', fullLabel: '👑 LVL 6 • SOUL SURFER LEGEND' },
];

export const PARK_MEDALS: MedalInfo[] = [
  { id: 'bronze', icon: '🥉', label: 'BRONZE MEDAILLE', threshold: 5000 },
  { id: 'silver', icon: '🥈', label: 'SILBER MEDAILLE', threshold: 12000 },
  { id: 'gold', icon: '🥇', label: 'GOLD MEDAILLE', threshold: 25000 },
  { id: 'sick', icon: '💎', label: 'SICK SCORE LEGEND', threshold: 45000 },
];

const NO_MEDAL: MedalInfo = {
  id: 'none',
  icon: '🛹',
  label: 'SESSION COMPLETE',
  threshold: 0,
};

interface MissionTemplate {
  id: string;
  target: number;
  unit?: string;
}

type CollectibleTheme = 'pretzel' | 'taco' | 'tape' | 'fin';

function getCollectibleTheme(parkId: string): CollectibleTheme {
  if (parkId === 'pacifica_bowl') return 'taco';
  if (parkId === 'dogtown_pool') return 'tape';
  if (parkId === 'nazare_farol') return 'fin';
  return 'pretzel';
}

function resolveMissionTextBaseId(baseId: string, theme: CollectibleTheme): string {
  if (theme === 'taco') {
    if (baseId === 'l1_pretzels_3') return 'l1_tacos_3';
    if (baseId === 'l3_pretzels_5') return 'l3_tacos_5';
  } else if (theme === 'tape') {
    if (baseId === 'l1_pretzels_3') return 'l1_tapes_3';
    if (baseId === 'l3_pretzels_5') return 'l3_tapes_5';
  } else if (theme === 'fin') {
    if (baseId === 'l1_pretzels_3') return 'l1_fins_3';
    if (baseId === 'l3_pretzels_5') return 'l3_fins_5';
  }
  return baseId;
}

function getMissionTitle(baseId: string, theme: CollectibleTheme = 'pretzel'): string {
  const resolved = resolveMissionTextBaseId(baseId, theme);
  return t(`mission.${resolved}.title` as TranslationKey);
}

function getMissionShortTitle(baseId: string, theme: CollectibleTheme = 'pretzel'): string {
  const resolved = resolveMissionTextBaseId(baseId, theme);
  return t(`mission.${resolved}.short` as TranslationKey);
}

function getMedalLabel(id: MedalInfo['id']): string {
  return t(`medal.${id}` as TranslationKey);
}

function getMedalShortLabel(id: MedalInfo['id']): string {
  switch (id) {
    case 'bronze':
      return t('medal.bronzeShort');
    case 'silver':
      return t('medal.silverShort');
    case 'gold':
      return t('medal.goldShort');
    case 'sick':
      return t('medal.sickShort');
    default:
      return t('medal.none');
  }
}

const LEVEL_MISSION_SETS: MissionTemplate[][] = [
  // Level 1: Grom
  [
    { id: 'l1_carves_snaps', target: 3 },
    { id: 'l1_pretzels_3', target: 3 },
    { id: 'l1_score_2500', target: 2500, unit: 'PTS' },
  ],
  // Level 2: Asphalt Surfer
  [
    { id: 'l2_bert_layback', target: 2 },
    { id: 'l2_combo_1500', target: 1500, unit: 'PTS' },
    { id: 'l2_surfzone_8s', target: 8, unit: 's' },
  ],
  // Level 3: Bowl Carver
  [
    { id: 'l3_flow_line', target: 1 },
    { id: 'l3_pretzels_5', target: 5 },
    { id: 'l3_score_12000', target: 12000, unit: 'PTS' },
  ],
  // Level 4: Park Local
  [
    { id: 'l4_indy_360', target: 3 },
    { id: 'l4_hotspot_tricks', target: 2 },
    { id: 'l4_combo_4000', target: 4000, unit: 'PTS' },
  ],
  // Level 5: Style Master
  [
    { id: 'l5_perfect_tricks', target: 4 },
    { id: 'l5_surfzone_15s', target: 15, unit: 's' },
    { id: 'l5_score_25000', target: 25000, unit: 'PTS' },
  ],
  // Level 6+: Soul Surfer Legend (Rotating Pro Challenges Set A)
  [
    { id: 'l6_hotspot_4', target: 4 },
    { id: 'l6_combo_8000', target: 8000, unit: 'PTS' },
    { id: 'l6_score_45000', target: 45000, unit: 'PTS' },
  ],
  // Level 7+: Rotating Pro Challenges Set B
  [
    { id: 'l7_flow_lines_2', target: 2 },
    { id: 'l7_surfzone_22s', target: 22, unit: 's' },
    { id: 'l7_snaps_5', target: 5 },
  ],
];

export class SurfProgression {
  private state: PersistedProgressionState;
  private parkId = 'im_gefilde';
  public missions: SurfMission[] = [];

  // Session-specific tracking counters
  private sessionCarvesOrSnaps = 0;
  private sessionBertOrLaybacks = 0;
  private sessionIndyOr360s = 0;
  private sessionHotSpotTricks = 0;
  private sessionSnapsOrBerts = 0;
  private sessionFlowLinesCompleted = 0;
  private sessionSurfZoneSeconds = 0;
  private sessionUniqueTricks = new Set<string>();
  private crewMissionsCompletedThisSession = new Set<CrewNpcId>();

  public onMissionCompleted?: (mission: SurfMission) => void;
  public onRankUp?: (newRank: SkaterRankInfo) => void;

  constructor() {
    this.state = this.loadState();
    this.rebuildActiveMissions();
    onLangChange(() => {
      this.refreshMissionTexts();
    });
  }

  public setPark(parkId: string): void {
    if (this.parkId === parkId) return;
    this.parkId = parkId;
    this.refreshMissionTexts();
  }

  public refreshMissionTexts(): void {
    const theme = getCollectibleTheme(this.parkId);
    for (const m of this.missions) {
      const baseId = m.id.replace(/_lvl\d+$/, '');
      m.title = getMissionTitle(baseId, theme);
      m.shortTitle = getMissionShortTitle(baseId, theme);
    }
  }

  private loadState(): PersistedProgressionState {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedProgressionState>;
        if (parsed && typeof parsed.rankLevel === 'number' && parsed.rankLevel >= 1) {
          const completedIds = Array.isArray(parsed.completedMissionIds) ? parsed.completedMissionIds : [];
          const totalDone =
            typeof parsed.totalCompletedMissions === 'number' && parsed.totalCompletedMissions >= 0
              ? parsed.totalCompletedMissions
              : (parsed.rankLevel - 1) * 3 + completedIds.length;
          const parkHighScores =
            parsed.parkHighScores && typeof parsed.parkHighScores === 'object' ? parsed.parkHighScores : {};
          const maxParkScore = Math.max(
            0,
            ...Object.values(parkHighScores).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
          );
          const bestSessionScore = Math.max(
            maxParkScore,
            typeof parsed.bestSessionScore === 'number' && Number.isFinite(parsed.bestSessionScore)
              ? parsed.bestSessionScore
              : 0
          );
          return {
            version: 1,
            rankLevel: parsed.rankLevel,
            completedMissionIds: completedIds,
            totalCompletedMissions: totalDone,
            parkHighScores,
            parkBestMedals: parsed.parkBestMedals && typeof parsed.parkBestMedals === 'object' ? parsed.parkBestMedals : {},
            bestSessionScore,
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return {
      version: 1,
      rankLevel: 1,
      completedMissionIds: [],
      totalCompletedMissions: 0,
      parkHighScores: {},
      parkBestMedals: {},
      bestSessionScore: 0,
    };
  }

  private saveState(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // ignore storage errors
    }
  }

  /** True once anything has been persisted, i.e. this is a returning player. */
  public hasSavedProgress(): boolean {
    try {
      return localStorage.getItem(STORAGE_KEY) !== null;
    } catch {
      return false;
    }
  }

  public getRankInfo(level = this.state.rankLevel): SkaterRankInfo {
    if (level <= SKATER_RANKS.length) {
      return SKATER_RANKS[level - 1];
    }
    const baseLegend = SKATER_RANKS[SKATER_RANKS.length - 1];
    return {
      level,
      icon: baseLegend.icon,
      title: `${baseLegend.title} II+${level - 6}`,
      fullLabel: `👑 LVL ${level} • ${baseLegend.title}`,
    };
  }

  private getTemplatesForLevel(level: number): MissionTemplate[] {
    if (level <= 5) {
      return LEVEL_MISSION_SETS[level - 1];
    }
    const proIdx = 5 + ((level - 6) % (LEVEL_MISSION_SETS.length - 5));
    const templates = LEVEL_MISSION_SETS[proIdx];
    return templates.map((t) => ({
      ...t,
      id: `${t.id}_lvl${level}`,
    }));
  }

  private rebuildActiveMissions(): void {
    const templates = this.getTemplatesForLevel(this.state.rankLevel);
    const theme = getCollectibleTheme(this.parkId);
    this.missions = templates.map((tpl) => {
      const done = this.state.completedMissionIds.includes(tpl.id);
      const baseId = tpl.id.replace(/_lvl\d+$/, '');
      return {
        id: tpl.id,
        title: getMissionTitle(baseId, theme),
        shortTitle: getMissionShortTitle(baseId, theme),
        target: tpl.target,
        progress: done ? tpl.target : 0,
        completed: done,
        unit: tpl.unit,
      };
    });
  }

  public startSession(): void {
    this.resetSessionCounters();
  }

  public resetSessionCounters(): void {
    this.sessionCarvesOrSnaps = 0;
    this.sessionBertOrLaybacks = 0;
    this.sessionIndyOr360s = 0;
    this.sessionHotSpotTricks = 0;
    this.sessionSnapsOrBerts = 0;
    this.sessionFlowLinesCompleted = 0;
    this.sessionSurfZoneSeconds = 0;
    this.sessionUniqueTricks.clear();
    this.crewMissionsCompletedThisSession.clear();

    for (const m of this.missions) {
      if (!m.completed) {
        m.progress = 0;
      } else {
        m.progress = m.target;
      }
    }
  }

  public recordCrewMissionCompleted(npcId: CrewNpcId): {
    newRank: SkaterRankInfo | null;
    missionTitle: string;
  } {
    const missionTitle = t(`crew.${npcId}.missionTitle` as TranslationKey);
    this.crewMissionsCompletedThisSession.add(npcId);
    this.state.totalCompletedMissions += 1;

    if (this.state.totalCompletedMissions >= this.state.rankLevel * 3) {
      this.state.rankLevel += 1;
      this.state.completedMissionIds = [];
      this.saveState();
      const newRank = this.getRankInfo(this.state.rankLevel);
      this.rebuildActiveMissions();
      this.onRankUp?.(newRank);
      return { newRank, missionTitle };
    }

    this.saveState();
    return { newRank: null, missionTitle };
  }

  public onManeuver(ev: ManeuverEvent, inHotSpot = false): void {
    const nameUpper = (ev.name || '').toUpperCase();
    const trickId = ev.trick;

    // Count carves, pumps, snaps, or any trick for Level 1 mission 1
    if (
      trickId ||
      ev.isSnap ||
      nameUpper.includes('SNAP') ||
      nameUpper.includes('CARVE') ||
      nameUpper.includes('PUMP') ||
      nameUpper.includes('LAYBACK') ||
      nameUpper.includes('BERT')
    ) {
      this.sessionCarvesOrSnaps++;
    }

    if (
      trickId === 'BERTSLIDE' ||
      trickId === 'LAYBACK' ||
      nameUpper.includes('BERT') ||
      nameUpper.includes('LAYBACK')
    ) {
      this.sessionBertOrLaybacks++;
    }

    if (
      trickId === 'INDYGRAB' ||
      trickId === 'REVERSE360' ||
      nameUpper.includes('INDY') ||
      nameUpper.includes('360')
    ) {
      this.sessionIndyOr360s++;
    }

    if (
      trickId === 'SNAP' ||
      trickId === 'BERTSLIDE' ||
      nameUpper.includes('SNAP') ||
      nameUpper.includes('BERT')
    ) {
      this.sessionSnapsOrBerts++;
    }

    if (trickId) {
      this.sessionUniqueTricks.add(trickId);
    }

    if (inHotSpot && (trickId || ev.points >= 100)) {
      this.sessionHotSpotTricks++;
    }

    this.evaluateMissionProgress(0, 0, 0);
  }

  public onFlowLineCompleted(): void {
    this.sessionFlowLinesCompleted++;
    this.evaluateMissionProgress(0, 0, 0);
  }

  public update(
    dt: number,
    ctrl: SurfskateController,
    totalScore: number,
    bestOrActiveCombo: number,
    pretzelsCollected: number
  ): void {
    const isSurfZone =
      Boolean((ctrl as unknown as { isSurfZoneActive?: boolean }).isSurfZoneActive) ||
      ctrl.flowMeter >= 80;
    const ctrlSurfTimer = (ctrl as unknown as { surfZoneTimer?: number }).surfZoneTimer;

    if (typeof ctrlSurfTimer === 'number' && ctrlSurfTimer > this.sessionSurfZoneSeconds) {
      this.sessionSurfZoneSeconds = ctrlSurfTimer;
    } else if (isSurfZone && ctrl.speed > 0.8 && !ctrl.isBailing) {
      this.sessionSurfZoneSeconds += dt;
    }

    const cleanScore = Math.floor(totalScore);
    const prevBest = this.state.bestSessionScore || 0;
    if (cleanScore > prevBest) {
      this.state.bestSessionScore = cleanScore;
      // Persist immediately if we just crossed the Golden Pretzel unlock threshold
      if (prevBest < 25000 && cleanScore >= 25000) {
        this.saveState();
      }
    }

    this.evaluateMissionProgress(totalScore, bestOrActiveCombo, pretzelsCollected);
  }

  public recordSessionScore(score: number): void {
    const cleanScore = Math.floor(score);
    if (cleanScore > (this.state.bestSessionScore || 0)) {
      this.state.bestSessionScore = cleanScore;
      this.saveState();
    }
  }

  public getBoardUnlockProgress(): BoardUnlockProgress {
    let parkMax = 0;
    const highScores = this.state.parkHighScores;
    if (highScores) {
      for (const k in highScores) {
        const v = highScores[k];
        if (typeof v === 'number' && Number.isFinite(v) && v > parkMax) {
          parkMax = v;
        }
      }
    }
    return {
      rankLevel: this.state.rankLevel,
      totalCompletedMissions: this.state.totalCompletedMissions,
      bestSessionScore: Math.max(this.state.bestSessionScore || 0, parkMax),
    };
  }

  private evaluateMissionProgress(
    totalScore: number,
    bestOrActiveCombo: number,
    pretzelsCollected: number
  ): void {
    let newlyCompletedAny = false;

    for (const m of this.missions) {
      if (m.completed) {
        m.progress = m.target;
        continue;
      }

      const baseId = m.id.replace(/_lvl\d+$/, '');
      let val = m.progress;

      switch (baseId) {
        case 'l1_carves_snaps':
          val = this.sessionCarvesOrSnaps;
          break;
        case 'l1_pretzels_3':
        case 'l3_pretzels_5':
          val = Math.max(m.progress, pretzelsCollected);
          break;
        case 'l1_score_2500':
        case 'l3_score_12000':
        case 'l5_score_25000':
        case 'l6_score_45000':
          val = Math.max(m.progress, Math.floor(totalScore));
          break;
        case 'l2_bert_layback':
          val = this.sessionBertOrLaybacks;
          break;
        case 'l2_combo_1500':
        case 'l4_combo_4000':
        case 'l6_combo_8000':
          val = Math.max(m.progress, Math.floor(bestOrActiveCombo));
          break;
        case 'l2_surfzone_8s':
        case 'l5_surfzone_15s':
        case 'l7_surfzone_22s':
          val = Math.max(m.progress, Math.floor(this.sessionSurfZoneSeconds));
          break;
        case 'l3_flow_line':
        case 'l7_flow_lines_2':
          val = this.sessionFlowLinesCompleted;
          break;
        case 'l4_indy_360':
          val = this.sessionIndyOr360s;
          break;
        case 'l4_hotspot_tricks':
        case 'l6_hotspot_4':
          val = this.sessionHotSpotTricks;
          break;
        case 'l5_perfect_tricks':
          val = this.sessionUniqueTricks.size;
          break;
        case 'l7_snaps_5':
          val = this.sessionSnapsOrBerts;
          break;
      }

      m.progress = Math.min(m.target, val);

      if (m.progress >= m.target && !m.completed) {
        m.completed = true;
        if (!this.state.completedMissionIds.includes(m.id)) {
          this.state.completedMissionIds.push(m.id);
          this.state.totalCompletedMissions += 1;
        }
        newlyCompletedAny = true;
        this.saveState();
        this.onMissionCompleted?.(m);
      }
    }

    if (
      newlyCompletedAny &&
      (this.missions.every((m) => m.completed) ||
        this.state.totalCompletedMissions >= this.state.rankLevel * 3)
    ) {
      this.state.rankLevel += 1;
      this.state.completedMissionIds = [];
      this.saveState();
      const newRank = this.getRankInfo(this.state.rankLevel);
      this.rebuildActiveMissions();
      this.onRankUp?.(newRank);
    }
  }

  public getMedalForScore(score: number): {
    medal: MedalInfo;
    nextMedal: MedalInfo | null;
    pointsToNextMedal: number;
  } {
    let earned: MedalInfo = { ...NO_MEDAL, label: getMedalLabel('none') };
    let next: MedalInfo | null = { ...PARK_MEDALS[0], label: getMedalLabel(PARK_MEDALS[0].id) };

    for (let i = 0; i < PARK_MEDALS.length; i++) {
      if (score >= PARK_MEDALS[i].threshold) {
        earned = { ...PARK_MEDALS[i], label: getMedalLabel(PARK_MEDALS[i].id) };
        const nextTpl = PARK_MEDALS[i + 1];
        next = nextTpl ? { ...nextTpl, label: getMedalLabel(nextTpl.id) } : null;
      }
    }

    const pointsToNextMedal = next ? Math.max(0, next.threshold - Math.floor(score)) : 0;
    return { medal: earned, nextMedal: next, pointsToNextMedal };
  }

  public getParkHighScore(parkId: string): number {
    return this.state.parkHighScores[parkId] || 0;
  }

  public getSessionSummary(
    parkId: string,
    score: number,
    bestCombo: number,
    pretzels: number
  ): SessionSummaryData {
    const cleanScore = Math.floor(score);
    const prevHigh = this.getParkHighScore(parkId);
    const isNewHighScore = cleanScore > prevHigh && cleanScore > 0;
    const highScore = Math.max(prevHigh, cleanScore);

    if (isNewHighScore) {
      this.state.parkHighScores[parkId] = highScore;
    }
    if (cleanScore > (this.state.bestSessionScore || 0)) {
      this.state.bestSessionScore = cleanScore;
    }

    const { medal, nextMedal, pointsToNextMedal } = this.getMedalForScore(cleanScore);
    if (medal.id !== 'none') {
      const rankOrder: MedalInfo['id'][] = ['none', 'bronze', 'silver', 'gold', 'sick'];
      const prevBestMedal = this.state.parkBestMedals[parkId] || 'none';
      if (rankOrder.indexOf(medal.id) > rankOrder.indexOf(prevBestMedal)) {
        this.state.parkBestMedals[parkId] = medal.id;
      }
    }
    this.saveState();

    const nearMissHint = this.buildNearMissHint(cleanScore, nextMedal, pointsToNextMedal);

    const crewMissions: SurfMission[] = Array.from(this.crewMissionsCompletedThisSession).map(
      (npcId) => ({
        id: `crew_${npcId}`,
        title: t(`crew.${npcId}.missionTitle` as TranslationKey),
        shortTitle: t(`crew.${npcId}.missionShort` as TranslationKey),
        target: 4,
        progress: 4,
        completed: true,
      })
    );

    return {
      parkId,
      score: cleanScore,
      bestCombo: Math.floor(bestCombo),
      pretzels,
      highScore,
      isNewHighScore,
      medal,
      nextMedal,
      pointsToNextMedal,
      nearMissHint,
      rank: this.getRankInfo(),
      missions: [...this.missions.map((m) => ({ ...m })), ...crewMissions],
    };
  }

  private buildNearMissHint(
    score: number,
    nextMedal: MedalInfo | null,
    pointsToNextMedal: number
  ): string {
    // 1. Check if an active mission is >= 50% complete
    const halfDoneMission = this.missions.find(
      (m) => !m.completed && m.target > 1 && m.progress / m.target >= 0.5
    );

    // 2. If very close to next medal (within 40% of threshold or < 3500 pts)
    if (nextMedal && pointsToNextMedal > 0) {
      const ratio = score / nextMedal.threshold;
      if (ratio >= 0.62 || pointsToNextMedal <= 2500) {
        return t('nearmiss.medalClose', {
          medalShort: getMedalShortLabel(nextMedal.id),
          pts: formatNum(pointsToNextMedal),
          icon: nextMedal.icon,
          medalLabel: nextMedal.label,
        });
      }
    }

    if (halfDoneMission) {
      const rem = Math.max(1, halfDoneMission.target - halfDoneMission.progress);
      const unitStr = halfDoneMission.unit ? ` ${halfDoneMission.unit}` : '';
      return t('nearmiss.missionHalf', {
        rem: formatNum(rem),
        unit: unitStr,
        mission: halfDoneMission.shortTitle,
      });
    }

    if (nextMedal) {
      return t('nearmiss.nextGoal', {
        pts: formatNum(pointsToNextMedal),
        icon: nextMedal.icon,
        medalLabel: nextMedal.label,
        threshold: formatNum(nextMedal.threshold),
      });
    }

    return t('nearmiss.sickLegend');
  }
}
