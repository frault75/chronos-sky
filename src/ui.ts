import type { Catalog, Constellation, SkyObject } from './data.ts';
import { T, lang, number as integer } from './i18n.ts';
import { myrToSlider, positionAt, sliderToMyr, vec3 } from './math.ts';
import { FLOATS_PER_STAR } from './renderer.ts';

export type StoryId = 'today' | 'neanderthal' | 'tomorrow' | 'dinosaurs' | 'future' | 'proxima' | 'cinema';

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
  startFilm(): void;
  toggleSound(): void;
  /** Leave the opening for the full interface. */
  explore(): void;
}

export const ALL_CLASSES = 0x7f;
const CLASSES: [letter: string, color: string][] = [
  ['O', '#9db4ff'], ['B', '#b3c6ff'], ['A', '#d6e0ff'], ['F', '#f8f7ff'],
  ['G', '#fff0d6'], ['K', '#ffd2a1'], ['M', '#ffb07a'],
];
const SPEEDS = [0.01, 0.1, 1]; // [Myr/s], labels in T.speeds
const LY_PER_PC = 3.261563777;

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

const fixed = (x: number, digits: number): string =>
  x.toLocaleString(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function formatEpoch(t: number): string {
  if (t === 0) return T.today;
  const sign = t < 0 ? '\u2212' : '+';
  const years = Math.abs(t) * 1e6;
  if (years < 1e6) return `${sign}${integer.format(Math.max(Math.round(years / 1000) * 1000, 100))} ${T.year}`;
  return `${sign}${fixed(years / 1e6, years < 1e7 ? 2 : 1)} ${T.million}`;
}

function formatDistance(ly: number): string {
  if (ly < 0.05) return `${integer.format(Math.round(ly * 63241))} au`;
  return `${ly < 100 ? fixed(ly, 2) : integer.format(Math.round(ly))} ${T.lightYears}`;
}

/** What was going on at this epoch: gives the numbers a human scale. */
function era(t: number): string {
  const e = T.eras;
  if (t === 0) return e.now;
  if (Math.abs(t) > 5) return e.deep;
  if (t > 0) return e.soon;
  return t > -0.012 ? e.history : t > -0.04 ? e.caves : t > -0.35 ? e.neanderthal : t > -2 ? e.erectus : e.upright;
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
  private speed = 0;
  private shownEpoch = '';
  private hintTimer = 0;
  private storyCaption = '';

  constructor(actions: UiActions, catalog: Catalog) {
    this.time.addEventListener('input', () => actions.scrub(sliderToMyr(this.time.valueAsNumber)));
    this.play.addEventListener('click', () => actions.togglePlay());

    const speed = $('speed');
    const applySpeed = (): void => {
      speed.textContent = T.speeds[this.speed]!;
      actions.setSpeed(SPEEDS[this.speed]!);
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
      b.setAttribute('aria-label', `${T.classLabel} ${letter}`);
      b.addEventListener('click', () => {
        mask ^= 1 << bit;
        b.setAttribute('aria-pressed', String((mask & (1 << bit)) !== 0));
        actions.setClassMask(mask);
      });
      $('classes').append(b);
    });

    $('source').textContent = catalog.source === 'synthetic'
      ? T.sourceSynthetic
      : T.sourceReal(catalog.source, integer.format(catalog.count));

    for (const b of this.stories) b.addEventListener('click', () => actions.story(b.dataset['story'] as StoryId));
    $('sound').addEventListener('click', () => actions.toggleSound());
    $('intro-start').addEventListener('click', () => actions.startFilm());
    for (const id of ['intro-skip', 'skip', 'end-explore']) $(id).addEventListener('click', () => actions.explore());
    $('end-share').addEventListener('click', () => void this.share());
    const other = lang === 'fr' ? 'en' : 'fr';
    const link = $<HTMLAnchorElement>('lang');
    link.href = `?lang=${other}`;
    link.lang = other;
    link.textContent = other === 'fr' ? 'Français' : 'English';
    $('card-close').addEventListener('click', () => actions.closeCard());
    $('card-fly').addEventListener('click', () => this.item && actions.fly(this.item));

    window.addEventListener('keydown', (e) => {
      const on = e.target instanceof HTMLElement ? e.target.tagName : '';
      if (e.ctrlKey || e.metaKey || e.altKey || document.body.classList.contains('guided')) return;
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

  setSound(on: boolean): void {
    $('sound').setAttribute('aria-pressed', String(on));
  }

  setPlaying(playing: boolean): void {
    this.play.classList.toggle('playing', playing);
    this.play.setAttribute('aria-label', playing ? T.pause : T.playLabel);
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
      : era(t);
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
      $('card-type').textContent = T.constellation;
      const r = memberRange(item, floats);
      this.addRow(T.nearest, formatDistance(r.near));
      this.addRow(T.farthest, formatDistance(r.far));
      $('card-note').textContent =
        T.figureNote(Math.round(r.far / r.near));
      fly.textContent = T.fromSun;
    } else {
      $('card-type').textContent = item.kind === 'probe' ? T.probe : `${T.spectral} ${item.spectralType}`;
      if (item.id !== 'sun') {
        this.addRow(T.distance, '');
        this.addRow(T.speed, `${fixed(item.speedKms, 1)} km/s`);
      }
      if (item.temperature) this.addRow(T.temperature, `${integer.format(item.temperature)} K`);
      $('card-note').textContent = item.note;
      fly.textContent = T.flyTo(item.name);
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

  /** Opening screens: 'intro' and 'end' show a text, 'film' only the sky, null the full interface. */
  setScene(scene: 'intro' | 'film' | 'end' | null): void {
    document.body.classList.toggle('guided', scene !== null);
    document.body.classList.toggle('quiet-title', scene === 'intro' || scene === 'end');
    $('intro').hidden = scene !== 'intro';
    $('end').hidden = scene !== 'end';
    $('skip').hidden = scene !== 'film';
    if (scene === 'end') $('end-explore').focus({ preventScroll: true });
  }

  async share(): Promise<void> {
    const url = location.origin + location.pathname;
    try {
      if (navigator.share) await navigator.share({ title: 'Chronos Sky', text: T.shareText, url });
      else {
        await navigator.clipboard.writeText(`${T.shareText} ${url}`);
        $('end-share').textContent = T.copied;
      }
    } catch {
      // The share sheet was dismissed, or the browser refused: nothing to report.
    }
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
