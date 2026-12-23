import type { Catalog, Constellation, SkyObject } from './data.ts';
import { myrToSlider, positionAt, sliderToMyr, vec3 } from './math.ts';
import { FLOATS_PER_STAR } from './renderer.ts';

export type StoryId = 'today' | 'dinosaurs' | 'future' | 'proxima' | 'cinema';

export interface UiActions {
  scrub(myr: number): void;
  togglePlay(): void;
  setSpeed(myrPerSecond: number): void;
  setLines(opacity: number): void;
  setNames(visible: boolean): void;
  setClassMask(mask: number): void;
  story(id: StoryId): void;
  fly(item: SkyObject | Constellation): void;
  closeCard(): void;
}

export const ALL_CLASSES = 0x7f;
const CLASSES: [letter: string, color: string][] = [
  ['O', '#9db4ff'], ['B', '#b3c6ff'], ['A', '#d6e0ff'], ['F', '#f8f7ff'],
  ['G', '#fff0d6'], ['K', '#ffd2a1'], ['M', '#ffb07a'],
];
const SPEEDS: [myrPerSecond: number, label: string][] = [
  [0.01, '10,000 yr/s'], [0.1, '100,000 yr/s'], [1, '1 Myr/s'],
];
const LY_PER_PC = 3.261563777;

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

const integer = new Intl.NumberFormat('en-US');

export function formatEpoch(t: number): string {
  if (t === 0) return 'Today';
  const sign = t < 0 ? '\u2212' : '+';
  const years = Math.abs(t) * 1e6;
  if (years < 1e6) return `${sign}${integer.format(Math.max(Math.round(years / 1000) * 1000, 100))} years`;
  return `${sign}${(years / 1e6).toFixed(years < 1e7 ? 2 : 1)} million years`;
}

function formatDistance(ly: number): string {
  if (ly < 0.05) return `${integer.format(Math.round(ly * 63241))} au`;
  return `${ly < 100 ? ly.toFixed(2) : integer.format(Math.round(ly))} light-years`;
}

/** All DOM outside of the labels. Knows nothing about WebGL or the camera. */
export class Ui {
  private readonly time = $<HTMLInputElement>('time');
  private readonly epoch = $('epoch');
  private readonly caption = $('caption');
  private readonly fps = $('fps');
  private readonly count = $('count');
  private readonly play = $('play');
  private readonly card = $('card');
  private readonly rows = $('card-rows');
  private readonly hint = $('hint');
  private readonly layers = $('layers');
  private readonly layersToggle = $('layers-toggle');
  private readonly stories = [...document.querySelectorAll<HTMLButtonElement>('[data-story]')];
  private readonly scratch = vec3();
  private item: SkyObject | Constellation | null = null;
  private speed = 1;
  private shownEpoch = '';
  private hintTimer = 0;
  private storyCaption = '';

  constructor(actions: UiActions, catalog: Catalog) {
    this.time.addEventListener('input', () => actions.scrub(sliderToMyr(this.time.valueAsNumber)));
    this.play.addEventListener('click', () => actions.togglePlay());

    const speed = $('speed');
    const applySpeed = (): void => {
      const [value, label] = SPEEDS[this.speed]!;
      speed.textContent = label;
      actions.setSpeed(value);
    };
    speed.addEventListener('click', () => {
      this.speed = (this.speed + 1) % SPEEDS.length;
      applySpeed();
    });
    applySpeed();

    this.layersToggle.addEventListener('click', () => {
      const open = this.layers.hidden !== false;
      if (open) actions.closeCard(); // the two panels share the same space
      this.showLayers(open);
    });

    const lines = $<HTMLInputElement>('lines'), opacity = $<HTMLInputElement>('line-opacity');
    const applyLines = (): void => {
      opacity.disabled = !lines.checked;
      actions.setLines(lines.checked ? opacity.valueAsNumber : 0);
    };
    lines.addEventListener('change', applyLines);
    opacity.addEventListener('input', applyLines);
    applyLines();

    const names = $<HTMLInputElement>('names');
    names.addEventListener('change', () => actions.setNames(names.checked));

    let mask = ALL_CLASSES;
    CLASSES.forEach(([letter, color], bit) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = letter;
      b.style.setProperty('--c', color);
      b.setAttribute('aria-pressed', 'true');
      b.setAttribute('aria-label', `Class ${letter}`);
      b.addEventListener('click', () => {
        mask ^= 1 << bit;
        b.setAttribute('aria-pressed', String((mask & (1 << bit)) !== 0));
        actions.setClassMask(mask);
      });
      $('classes').append(b);
    });

    $('source').textContent = catalog.source === 'synthetic'
      ? 'Offline build: only the named stars are real, the rest are simulated.'
      : `Data: ${catalog.source}, ${integer.format(catalog.count)} stars with a measured distance.`;

    for (const b of this.stories) b.addEventListener('click', () => actions.story(b.dataset['story'] as StoryId));
    $('card-close').addEventListener('click', () => actions.closeCard());
    $('card-fly').addEventListener('click', () => this.item && actions.fly(this.item));

    window.addEventListener('keydown', (e) => {
      const on = e.target instanceof HTMLElement ? e.target.tagName : '';
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ' && on !== 'BUTTON' && on !== 'INPUT') {
        e.preventDefault();
        actions.togglePlay();
      } else if (e.key === 'c' || e.key === 'C') {
        lines.checked = !lines.checked;
        applyLines();
      } else if (e.key === 'f' || e.key === 'F') {
        actions.story('cinema');
      }
    });
  }

  setPlaying(playing: boolean): void {
    this.play.classList.toggle('playing', playing);
    this.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  /** A caption without a story button, for the opening. */
  setCaption(text: string): void {
    this.setStory(null, text);
  }

  setStory(id: StoryId | null, caption = ''): void {
    this.storyCaption = caption;
    for (const b of this.stories) {
      const active = b.dataset['story'] === id;
      b.classList.toggle('active', active);
      if (active) b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    }
    this.shownEpoch = ''; // force the caption to refresh
  }

  /** Called every frame, but only touches the DOM when the text changes. */
  showTime(t: number, isScrubbing: boolean): void {
    if (!isScrubbing) this.time.value = String(myrToSlider(t));
    const text = formatEpoch(t);
    if (text === this.shownEpoch) return;
    this.shownEpoch = text;
    this.epoch.textContent = text;
    this.time.setAttribute('aria-valuetext', text);
    const caption =
      this.storyCaption !== '' ? this.storyCaption
      : Math.abs(t) > 5 ? 'Straight-line extrapolation. Over tens of millions of years, real orbits around the Galaxy curve.'
      : t === 0 ? 'Drag through time. Every star follows its measured motion.'
      : '';
    if (this.caption.textContent !== caption) this.caption.textContent = caption;
  }

  showStats(fps: number, stars: number): void {
    this.fps.textContent = String(Math.round(fps));
    this.count.textContent = integer.format(stars);
  }

  get scrubbing(): boolean {
    return this.time.matches(':active');
  }

  openCard(item: SkyObject | Constellation, floats: Float32Array, time: number): void {
    this.showLayers(false);
    this.item = item;
    $('card-title').textContent = item.name;
    this.rows.replaceChildren();
    const fly = $('card-fly');
    if ('lines' in item) {
      $('card-type').textContent = 'Constellation';
      const r = memberRange(item, floats);
      this.addRow('Nearest star', formatDistance(r.near));
      this.addRow('Farthest star', formatDistance(r.far));
      $('card-note').textContent =
        `These stars only line up from here. The farthest is ${Math.round(r.far / r.near)} times as far away as the nearest.`;
      fly.textContent = 'View from the Sun';
    } else {
      $('card-type').textContent = item.kind === 'probe' ? 'Space probe' : `Spectral type ${item.spectralType}`;
      if (item.id !== 'sun') {
        this.addRow('Distance', '');
        this.addRow('Speed', `${item.speedKms.toFixed(1)} km/s`);
      }
      if (item.temperature) this.addRow('Temperature', `${integer.format(item.temperature)} K`);
      $('card-note').textContent = item.note;
      fly.textContent = `Fly to ${item.name}`;
    }
    this.card.hidden = false;
    this.refreshCard(time);
  }

  /** The distance changes with time; called a few times per second. */
  refreshCard(time: number): void {
    const o = this.item;
    if (!o || 'lines' in o || o.id === 'sun') return;
    positionAt(this.scratch, o.position, o.velocity, time);
    const text = formatDistance(Math.hypot(this.scratch[0]!, this.scratch[1]!, this.scratch[2]!) * LY_PER_PC);
    const dd = this.rows.children[1]!;
    if (dd.textContent !== text) dd.textContent = text;
  }

  closeCard(): void {
    this.item = null;
    this.card.hidden = true;
  }

  setCinema(on: boolean): void {
    document.body.classList.toggle('cinema', on);
    if (on) (document.activeElement as HTMLElement | null)?.blur();
  }

  showHint(text: string, ms: number): void {
    clearTimeout(this.hintTimer);
    this.hint.textContent = text;
    this.hint.classList.toggle('shown', ms > 0);
    this.hintTimer = window.setTimeout(() => this.hint.classList.remove('shown'), ms);
  }

  private showLayers(open: boolean): void {
    this.layers.hidden = !open;
    this.layersToggle.setAttribute('aria-expanded', String(open));
  }

  private addRow(term: string, value: string): void {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = term;
    dd.textContent = value;
    this.rows.append(dt, dd);
  }
}

function memberRange(c: Constellation, floats: Float32Array): { near: number; far: number } {
  let near = Infinity, far = 0;
  for (const i of c.stars) {
    const at = i * FLOATS_PER_STAR;
    const ly = Math.hypot(floats[at]!, floats[at + 1]!, floats[at + 2]!) * LY_PER_PC;
    near = Math.min(near, ly);
    far = Math.max(far, ly);
  }
  return { near, far };
}
