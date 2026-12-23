import type { Camera } from './camera.ts';
import type { Catalog, Constellation, SkyObject } from './data.ts';
import { length3, positionAt, project, vec3 } from './math.ts';
import { T } from './i18n.ts';
import { FLOATS_PER_STAR } from './renderer.ts';

const LABEL_HEIGHT = 24;
/** The probes are inside the Solar System: naming them from light-years away would mislead. */
const PROBE_RANGE = 0.02;
/** Fainter than this, a star is barely visible and its label gets a marker of its own. */
const FAINT_MAGNITUDE = 5.5;
const VOYAGER_LAUNCH = -0.00005; // [Myr]

interface Label {
  el: HTMLButtonElement;
  object: SkyObject | null;
  figure: Constellation | null;
  width: number;
  x: number;
  y: number;
  shown: boolean;
  unborn: boolean;
  faint: boolean;
}

/**
 * HTML labels that follow projected 3D positions. Overlapping labels are hidden in priority
 * order. The DOM is only touched when something visibly changed.
 */
export class Labels {
  private readonly labels: Label[] = [];
  private readonly floats: Float32Array;
  private readonly placed: Float64Array; // x, y, width of the labels already accepted
  private readonly p = vec3();
  private readonly out = vec3();
  /** Area of the title [left, top, right, bottom] and top of the dock, in CSS pixels. */
  private readonly title = new Float64Array(4);
  private floor = Infinity;
  private selected: SkyObject | Constellation | null = null;

  constructor(root: HTMLElement, catalog: Catalog, onPick: (item: SkyObject | Constellation) => void) {
    this.floats = catalog.floats;
    const add = (item: SkyObject | Constellation, className: string): void => {
      const el = document.createElement('button');
      el.textContent = item.name;
      el.className = className;
      el.dataset['unborn'] = T.unborn;
      el.addEventListener('click', () => onPick(item));
      root.append(el);
      const isFigure = 'lines' in item;
      this.labels.push({
        el, object: isFigure ? null : item, figure: isFigure ? item : null,
        width: 0, x: NaN, y: NaN, shown: false, unborn: false, faint: false,
      });
    };
    // Priority order: the Sun, constellations, then the other objects.
    add(catalog.objects[0]!, 'star');
    for (const c of catalog.constellations) add(c, 'figure');
    for (const o of catalog.objects.slice(1)) add(o, o.kind);
    for (const l of this.labels) l.width = l.el.offsetWidth;
    this.placed = new Float64Array(this.labels.length * 3);
  }

  /** Labels stay clear of the title and of everything below `floor`. */
  setLayout(title: DOMRect, floor: number): void {
    this.title[0] = title.left;
    this.title[1] = title.top;
    this.title[2] = title.right;
    this.title[3] = title.bottom;
    this.floor = floor;
  }

  select(item: SkyObject | Constellation | null): void {
    this.selected = item;
    for (const l of this.labels) l.el.classList.toggle('selected', item !== null && (l.object ?? l.figure) === item);
  }

  update(cam: Camera, time: number, exposure: number, objects: boolean, figures: boolean): void {
    const { p, out, placed, title } = this;
    let count = 0;
    // The selected label is placed first, so that nothing can hide it.
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < this.labels.length; i++) {
        const l = this.labels[i]!;
        const isSelected = this.selected !== null && (l.object ?? l.figure) === this.selected;
        if (isSelected !== (pass === 0)) continue;

        let visible = l.object ? objects && this.locateObject(l, l.object, cam, time, exposure, isSelected)
          : figures && this.locateFigure(l.figure!, cam, time);
        let x = 0, y = 0;
        if (visible) {
          project(out, cam.matrix, p[0]!, p[1]!, p[2]!, cam.width, cam.height);
          x = l.figure ? out[0]! - l.width / 2 : out[0]!;
          y = out[1]!;
          visible = out[2]! > 0 && x > -l.width && x < cam.width && y > 0 && y < this.floor - LABEL_HEIGHT / 2
            && !(x < title[2]! && x + l.width > title[0]! && y > title[1]! - 12 && y < title[3]! + 12);
          for (let k = 0; visible && k < count; k++) {
            const px = placed[k * 3]!, py = placed[k * 3 + 1]!, pw = placed[k * 3 + 2]!;
            if (Math.abs(y - py) < LABEL_HEIGHT && x < px + pw && px < x + l.width) visible = false;
          }
        }
        if (visible) {
          placed[count * 3] = x;
          placed[count * 3 + 1] = y;
          placed[count * 3 + 2] = l.width;
          count++;
          // The transform string is the one unavoidable allocation, so skip invisible moves.
          if (!(Math.abs(x - l.x) < 0.2 && Math.abs(y - l.y) < 0.2)) {
            l.x = x;
            l.y = y;
            l.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
          }
        }
        if (visible !== l.shown) {
          l.shown = visible;
          l.el.classList.toggle('shown', visible);
        }
      }
    }
  }

  /** Writes the eye-relative position to `p`. */
  private locateObject(l: Label, o: SkyObject, cam: Camera, time: number, exposure: number, isSelected: boolean): boolean {
    const p = this.p;
    positionAt(p, o.position, o.velocity, time);
    for (let i = 0; i < 3; i++) p[i] = p[i]! - cam.eye[i]!;
    const d = length3(p[0]!, p[1]!, p[2]!);
    if (o.kind === 'probe') return time >= VOYAGER_LAUNCH && (isSelected || d < PROBE_RANGE);
    const unborn = o.ageMyr !== null && time < -o.ageMyr;
    if (unborn !== l.unborn) {
      l.unborn = unborn;
      l.el.classList.toggle('unborn', unborn);
      l.width = l.el.offsetWidth;
    }
    // Same formula as in the star vertex shader.
    const magnitude = this.floats[o.index * FLOATS_PER_STAR + 3]! + 5 * Math.log10(d / 10) - exposure;
    const faint = magnitude > FAINT_MAGNITUDE;
    if (faint !== l.faint) {
      l.faint = faint;
      l.el.classList.toggle('faint', faint);
    }
    return d > 1e-4;
  }

  /** Mean direction to the member stars, so that near and far members count equally. */
  private locateFigure(c: Constellation, cam: Camera, time: number): boolean {
    const f = this.floats, p = this.p;
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < c.stars.length; i++) {
      const at = c.stars[i]! * FLOATS_PER_STAR;
      const dx = f[at]! + f[at + 4]! * time - cam.eye[0]!;
      const dy = f[at + 1]! + f[at + 5]! * time - cam.eye[1]!;
      const dz = f[at + 2]! + f[at + 6]! * time - cam.eye[2]!;
      const k = 1 / Math.max(length3(dx, dy, dz), 1e-9);
      x += dx * k;
      y += dy * k;
      z += dz * k;
    }
    p[0] = x;
    p[1] = y;
    p[2] = z;
    return true;
  }
}
