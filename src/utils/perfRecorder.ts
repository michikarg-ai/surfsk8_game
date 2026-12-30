import type * as THREE from 'three';

/** What the recorder reads from the game. */
export interface PerfSource {
  renderer: THREE.WebGLRenderer;
  getPark(): string;
  getState(): string;
  getShadowDraws(): number;
  isGarage(): boolean;
  /** Objects whose listed methods are noted by name when they are called. */
  watch: Array<{ object: object; methods: Record<string, string> }>;
}

const LONG_MS = 40;
const ROWS = 12;

interface Entry {
  start: number;
  end: number;
  row: string;
  tags: string[];
}

/** The part of a "long-animation-frame" entry used here; not in the DOM typings yet. */
interface LongFrame extends PerformanceEntry {
  styleAndLayoutStart: number;
  scripts?: Array<{ duration: number; invoker?: string }>;
}

/**
 * On-screen list of the last long frames and what happened in them. Only loaded with `?perf=1`: made for a screenshot
 * from a real phone, where no debugger is at hand.
 */
export class PerfRecorder {
  private readonly box = document.createElement('div');
  private readonly started = performance.now();
  private readonly entries: Entry[] = [];
  private readonly gaps: number[] = [];
  private tags = new Map<string, number>();
  private lastFrame = 0;
  private lastPaint = 0;
  private scriptMs = 0;
  private longCount = 0;
  private wasGarage = true;
  private rideFrom = 0;
  private counts = { programs: 0, textures: 0, geometries: 0, shadows: 0, state: '', heap: 0 };

  constructor(private readonly source: PerfSource) {
    this.box.style.cssText =
      'position:fixed;left:4px;top:172px;z-index:99999;pointer-events:none;max-width:78vw;padding:4px 6px;' +
      'background:rgba(0,0,0,.72);color:#fff;font:10px/1.35 ui-monospace,monospace;white-space:pre-wrap;border-radius:4px';
    document.body.append(this.box);
    this.watchGraphics();
    for (const { object, methods } of source.watch) {
      const target = object as Record<string, (...args: unknown[]) => unknown>;
      for (const [method, label] of Object.entries(methods)) {
        const original = target[method];
        target[method] = (...args) => {
          this.tag(label);
          return original.apply(object, args);
        };
      }
    }
    try {
      new PerformanceObserver((list) => list.getEntries().forEach((e) => this.addLongFrame(e as LongFrame))).observe({
        type: 'long-animation-frame',
      });
    } catch {
      // Not in this browser: the list just has fewer details
    }
    this.paint();
  }

  /** First thing of every drawn frame. */
  public begin(): void {
    const now = performance.now();
    const gap = now - this.lastFrame;
    const garage = this.source.isGarage();
    if (this.wasGarage && !garage) this.rideFrom = now;
    this.compare();
    if (this.lastFrame > 0 && !garage && !this.wasGarage && gap < 5000) {
      this.gaps.push(gap);
      if (this.gaps.length > 600) this.gaps.shift();
      if (gap > LONG_MS) this.note(now, gap);
    }
    this.wasGarage = garage;
    this.tags.clear();
    this.lastFrame = now;
    if (now - this.lastPaint > 1000) this.paint();
  }

  /** Last thing of every drawn frame. */
  public end(): void {
    this.scriptMs = performance.now() - this.lastFrame;
  }

  public mark(label: string): void {
    this.tag(label);
  }

  private tag(label: string, amount = 1): void {
    this.tags.set(label, (this.tags.get(label) ?? 0) + amount);
  }

  private compare(): void {
    const { info } = this.source.renderer;
    const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
    const now = {
      programs: info.programs?.length ?? 0,
      textures: info.memory.textures,
      geometries: info.memory.geometries,
      shadows: this.source.getShadowDraws(),
      state: this.source.getState(),
      heap,
    };
    const was = this.counts;
    if (now.programs !== was.programs) this.tag('programs', now.programs - was.programs);
    if (now.textures !== was.textures) this.tag('textures', now.textures - was.textures);
    if (now.geometries !== was.geometries) this.tag('geometries', now.geometries - was.geometries);
    if (now.shadows !== was.shadows) this.tag('shadow redraw');
    if (now.state !== was.state) this.tag(`${was.state} to ${now.state}`);
    if (was.heap - now.heap > 1e6) this.tag('GC MB', Math.round((was.heap - now.heap) / 1e6));
    this.counts = now;
  }

  private note(now: number, gap: number): void {
    this.longCount++;
    const seconds = (this.lastFrame - this.rideFrom) / 1000;
    const tags = [...this.tags].map(([label, n]) => (n === 1 ? label : `${label} ${Math.round(n * 10) / 10}`));
    this.entries.unshift({
      start: this.lastFrame,
      end: now,
      row: `${seconds.toFixed(1)}s ${gap.toFixed(0)}ms ${this.source.getPark().slice(0, 6)} js ${this.scriptMs.toFixed(0)}`,
      tags,
    });
    this.entries.length = Math.min(this.entries.length, ROWS);
    this.paint();
  }

  /** Comes a moment after the frame it describes. */
  private addLongFrame(frame: LongFrame): void {
    const end = frame.startTime + frame.duration;
    const entry = this.entries.find((e) => frame.startTime < e.end && end > e.start);
    if (!entry) return;
    const layout = frame.styleAndLayoutStart > 0 ? end - frame.styleAndLayoutStart : 0;
    if (layout > 4) entry.tags.push(`layout ${layout.toFixed(0)}ms`);
    for (const s of frame.scripts ?? []) {
      if (s.duration > 8 && !/requestAnimationFrame|FrameRequestCallback/.test(s.invoker ?? '')) {
        entry.tags.push(`${(s.invoker ?? 'script').slice(0, 28)} ${s.duration.toFixed(0)}ms`);
      }
    }
  }

  private watchGraphics(): void {
    const gl = this.source.renderer.getContext() as unknown as Record<string, (...args: unknown[]) => unknown>;
    const wrap = (name: string, after: (args: unknown[]) => void): void => {
      const original = gl[name].bind(gl);
      gl[name] = (...args) => {
        after(args);
        return original(...args);
      };
    };
    wrap('linkProgram', () => this.tag('compile'));
    const upload = (args: unknown[]): void => {
      const image = args[args.length - 1] as { width?: number; height?: number } | null;
      if (image?.width && !(image instanceof HTMLVideoElement)) this.tag(`upload ${image.width}x${image.height}`);
    };
    wrap('texImage2D', upload);
    wrap('texSubImage2D', upload);
    wrap('bufferData', ([, data]) => {
      const bytes = (data as ArrayBufferView | null)?.byteLength ?? 0;
      if (bytes > 20000) this.tag('buffer KB', bytes / 1024);
    });
  }

  private paint(): void {
    this.lastPaint = performance.now();
    const sorted = [...this.gaps].sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1] ?? 0;
    const seconds = this.rideFrom ? (this.lastPaint - this.rideFrom) / 1000 : 0;
    const head = `${median ? (1000 / median).toFixed(0) : '-'} fps ${this.source.getState()} | ride ${seconds.toFixed(0)}s | ${this.longCount} over ${LONG_MS}ms in ${((this.lastPaint - this.started) / 1000).toFixed(0)}s`;
    this.box.textContent = [head, ...this.entries.map((e) => `${e.row}${e.tags.length ? ` | ${e.tags.join(', ')}` : ''}`)].join('\n');
  }
}
