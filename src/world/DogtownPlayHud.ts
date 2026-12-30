import type { PoolRoundMode, PoolSpotId } from './DogtownPoolSpots';
import { t } from '../i18n/i18n';

/** Small HUD pieces of the backyard: the four pool spots, a knock counter and the card of a running encounter. */

const STYLE_ID = 'dogtown-play-styles';

const CSS = `
  .dt-spots {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    background: rgba(18, 16, 14, 0.80);
    border-right: 3px solid #38bdf8;
    transform: skewX(var(--skew));
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
    pointer-events: none;
    font-family: var(--font-hud);
  }
  .dt-spots > * { transform: skewX(calc(var(--skew) * -1)); }
  .dt-spot {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: rgba(245, 245, 245, 0.55);
    border: 1.5px solid rgba(245, 245, 245, 0.28);
    transition: color 0.2s, background 0.2s, border-color 0.2s;
  }
  .dt-spot svg { width: 15px; height: 15px; display: block; }
  .dt-spot.lit { color: #1a1408; background: #facc15; border-color: #fff3bf; box-shadow: 0 0 10px rgba(250, 204, 21, 0.75); }
  .dt-spot.next { color: #fff; border-color: #facc15; animation: dtNext 0.9s ease-in-out infinite alternate; }
  @keyframes dtNext { to { box-shadow: 0 0 9px 2px rgba(250, 204, 21, 0.8); } }
  .dt-spots-note {
    min-width: 0;
    font-size: 13px;
    font-weight: 900;
    letter-spacing: 0.04em;
    color: #facc15;
    font-variant-numeric: tabular-nums;
  }
  .dt-spots-note:empty { display: none; }
  .dt-knock {
    display: none;
    align-items: baseline;
    gap: 8px;
    padding: 3px 11px 4px;
    background: rgba(18, 16, 14, 0.84);
    border-right: 3px solid var(--orange);
    transform: skewX(var(--skew));
    font-family: var(--font-hud);
    font-weight: 900;
    font-size: 15px;
    color: #fff;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    pointer-events: none;
    white-space: nowrap;
  }
  .dt-knock.visible { display: flex; }
  .dt-knock > * { transform: skewX(calc(var(--skew) * -1)); }
  .dt-knock b { color: var(--yellow); font-size: 18px; }
  .dt-knock small { color: var(--muted); font-size: 12px; font-weight: 800; }
  .dt-card {
    display: none;
    box-sizing: border-box;
    width: 236px;
    padding: 7px 11px 9px;
    background: linear-gradient(155deg, rgba(20, 22, 16, 0.92), rgba(14, 15, 20, 0.90));
    border: 1.5px solid rgba(250, 204, 21, 0.85);
    border-radius: 10px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
    font-family: var(--font-hud);
    pointer-events: none;
  }
  .dt-card.visible { display: block; animation: dtIn 0.28s cubic-bezier(0.2, 1.3, 0.4, 1); }
  .dt-card.done { border-color: rgba(74, 222, 128, 0.95); }
  .dt-card.over { border-color: rgba(203, 213, 225, 0.6); }
  @keyframes dtIn { from { transform: translateX(24px); opacity: 0; } }
  .dt-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .dt-card-title { font-size: 17px; font-weight: 900; letter-spacing: 0.04em; color: #facc15; line-height: 1.1; }
  .dt-card.done .dt-card-title { color: #4ade80; }
  .dt-card.over .dt-card-title { color: #e2e8f0; }
  .dt-card-time { font-size: 15px; font-weight: 900; color: #fef3c7; font-variant-numeric: tabular-nums; }
  .dt-card-time.urgent { color: #fca5a5; }
  .dt-card-text { margin-top: 2px; font-size: 13px; font-weight: 700; line-height: 1.25; color: #f1f5f9; }
  .dt-card-bar { margin-top: 6px; height: 5px; border-radius: 3px; background: rgba(255, 255, 255, 0.16); overflow: hidden; }
  .dt-card-bar.hidden { display: none; }
  .dt-card-bar i { display: block; height: 100%; width: 100%; background: #facc15; transform-origin: left; }
  .dt-card.done .dt-card-bar i { background: #4ade80; }
  @media (pointer: coarse), (max-height: 540px), (max-width: 900px) {
    .dt-spots { padding: 2px 7px; }
    .dt-spot { width: 20px; height: 20px; }
    .dt-spot svg { width: 12px; height: 12px; }
    .dt-knock { font-size: 13px; padding: 2px 9px; }
    .dt-knock b { font-size: 15px; }
    .dt-card { width: 196px; padding: 5px 9px 6px; }
    .dt-card-title { font-size: 14px; }
    .dt-card-time { font-size: 13px; }
    .dt-card-text { font-size: 11.5px; }
    .dt-card-bar { margin-top: 4px; height: 4px; }
  }
  /* Upright phones: below the push-off hint in the middle of the screen */
  @media (max-width: 520px) and (orientation: portrait) { .dt-card { margin-top: 40px; } }
  body.tutorial-focus-mode .dt-spots, body.tutorial-focus-mode .dt-knock, body.tutorial-focus-mode .dt-card { display: none; }
  @media (prefers-reduced-motion: reduce) { .dt-spot.next, .dt-card.visible { animation: none; } }
`;

const svg = (body: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS: Record<PoolSpotId, string> = {
  light: svg('<circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>'),
  stairs: svg('<path d="M2 21v-5h6v-5h6V6h8"/>'),
  deathbox: svg('<path d="M7 13a7 7 0 1 1 10 0v3H7z"/><path d="M9.5 9.5h.01M14.5 9.5h.01M4 21h16"/>'),
  coping: svg('<circle cx="10" cy="7" r="4.5"/><path d="M2 14h12c1 5 4 7 8 8"/>'),
};

export type CardTone = 'live' | 'done' | 'over';

export class DogtownPlayHud {
  private readonly style = document.createElement('style');
  private readonly spots = document.createElement('div');
  private readonly note = document.createElement('span');
  private readonly icons: HTMLElement[] = [];
  private readonly knock = document.createElement('div');
  private readonly card = document.createElement('div');
  private readonly title = document.createElement('span');
  private readonly time = document.createElement('span');
  private readonly text = document.createElement('div');
  private readonly bar = document.createElement('div');
  private readonly barFill = document.createElement('i');
  private knockTimer = 0;
  private lastTime = '';
  private lastBar = -1;

  constructor(private readonly ids: readonly PoolSpotId[]) {
    const column = document.querySelector('.hud-top-right-stack');
    document.getElementById(STYLE_ID)?.remove();
    this.style.id = STYLE_ID;
    this.style.textContent = CSS;
    document.head.appendChild(this.style);

    this.spots.className = 'dt-spots';
    this.spots.id = 'dogtown-spots';
    for (const id of ids) {
      const el = document.createElement('span');
      el.className = 'dt-spot';
      el.innerHTML = ICONS[id];
      this.icons.push(el);
      this.spots.appendChild(el);
    }
    this.note.className = 'dt-spots-note';
    this.spots.appendChild(this.note);

    this.knock.className = 'dt-knock';
    this.knock.id = 'dogtown-knock';

    this.card.className = 'dt-card';
    this.card.id = 'dogtown-encounter';
    this.card.setAttribute('aria-live', 'polite');
    const head = document.createElement('div');
    head.className = 'dt-card-head';
    this.title.className = 'dt-card-title';
    this.time.className = 'dt-card-time';
    this.text.className = 'dt-card-text';
    this.bar.className = 'dt-card-bar';
    this.bar.appendChild(this.barFill);
    head.append(this.title, this.time);
    this.card.append(head, this.text, this.bar);

    // Above the neighbour's quest card, in the same flowing column: nothing can overlap
    const quest = column?.querySelector('#hud-taco-quest-card') ?? null;
    for (const el of [this.spots, this.card, this.knock]) column?.insertBefore(el, quest);
    this.refreshLabels();
  }

  public refreshLabels(): void {
    this.ids.forEach((id, i) => (this.icons[i].title = t(`dt.spot.${id}`)));
  }

  public setSpots(lit: readonly boolean[], mode: PoolRoundMode, next: number, timeLeft: number, running: boolean): void {
    this.icons.forEach((el, i) => {
      el.className = `dt-spot${lit[i] ? ' lit' : ''}${next === i ? ' next' : ''}`;
    });
    this.note.textContent = mode === 'timed' ? `${Math.max(0, Math.ceil(timeLeft))}s` : '';
    this.note.style.opacity = running ? '1' : '0.6';
  }

  public showKnock(points: number, multiplier: number, count: number, total: number): void {
    this.knock.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = `+${points}`;
    const chain = document.createElement('span');
    chain.textContent = multiplier > 1 ? `×${multiplier}` : '';
    const small = document.createElement('small');
    small.textContent = `${count}/${total}`;
    this.knock.append(b, chain, small);
    this.knock.classList.add('visible');
    this.knockTimer = 2.4;
  }

  public showCard(title: string, text: string, tone: CardTone, withBar: boolean): void {
    this.title.textContent = title;
    this.text.textContent = text;
    this.card.className = `dt-card visible${tone === 'live' ? '' : ` ${tone}`}`;
    this.bar.classList.toggle('hidden', !withBar);
    this.setTime(null);
  }

  public setText(text: string): void {
    if (this.text.textContent !== text) this.text.textContent = text;
  }

  public setTime(sec: number | null): void {
    const s = sec === null ? '' : `${Math.max(0, Math.ceil(sec))}s`;
    if (s === this.lastTime) return;
    this.lastTime = s;
    this.time.textContent = s;
    this.time.classList.toggle('urgent', sec !== null && sec <= 6);
  }

  public setBar(v: number): void {
    const q = Math.round(Math.min(1, Math.max(0, v)) * 100);
    if (q === this.lastBar) return;
    this.lastBar = q;
    this.barFill.style.transform = `scaleX(${q / 100})`;
  }

  public hideCard(): void {
    this.card.className = 'dt-card';
  }

  public update(dt: number): void {
    if (this.knockTimer <= 0) return;
    this.knockTimer -= dt;
    if (this.knockTimer <= 0) this.knock.classList.remove('visible');
  }

  public reset(): void {
    this.hideCard();
    this.knock.classList.remove('visible');
    this.knockTimer = 0;
  }

  public dispose(): void {
    for (const el of [this.spots, this.knock, this.card, this.style]) el.remove();
  }
}
