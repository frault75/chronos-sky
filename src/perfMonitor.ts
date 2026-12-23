import { clamp, lerp } from './math.ts';

const WINDOW = 30;
const LOW_FPS = 52;
const HIGH_FPS = 58;
const WARMUP_FRAMES = 45;
const STEP_DOWN = 0.2;
const STEP_UP = 0.1;
const MIN_STAR_FRACTION = 0.25;
const MIN_RESOLUTION = 0.75;

/**
 * Adaptive quality controller. A single `quality` value in [0, 1] drives both the number of
 * stars drawn (faintest dropped first) and the internal resolution.
 *
 * Two traps are handled explicitly:
 *  - Oscillation: when an upgrade is soon followed by a downgrade, the wait before the next
 *    upgrade doubles.
 *  - External caps: iOS Low Power Mode and some browsers limit requestAnimationFrame to
 *    30 Hz. Lowering quality cannot help there, so if it does not, quality is restored.
 */
export class PerfMonitor {
  quality = 1;
  fps = 60;

  private readonly samples = new Float32Array(WINDOW);
  private count = 0;
  private sum = 0;
  private warmup = WARMUP_FRAMES;
  private goodWindows = 0;
  private windowsBeforeUpgrade = 4;
  private windowsSinceUpgrade = Infinity;
  private fpsAtFullQuality = 0;
  /** Frame rate imposed from outside, or 0 when none has been detected. */
  private externalCap = 0;

  get starFraction(): number {
    return lerp(MIN_STAR_FRACTION, 1, this.quality);
  }

  /** In steps of 0.05, so that render targets are rarely reallocated. */
  get resolutionScale(): number {
    return Math.round(lerp(MIN_RESOLUTION, 1, this.quality) * 20) / 20;
  }

  /** Forget pending samples, e.g. after the tab was hidden. */
  reset(): void {
    this.count = 0;
    this.sum = 0;
    this.warmup = WARMUP_FRAMES;
  }

  /** Feed one frame time. Returns true when `quality` changed. */
  frame(dtMs: number): boolean {
    if (dtMs > 1000) {
      this.reset();
      return false;
    }
    if (this.warmup > 0) {
      this.warmup--;
      return false;
    }
    this.samples[this.count++] = dtMs;
    this.sum += dtMs;
    if (this.count < WINDOW) return false;

    this.fps = (1000 * WINDOW) / this.sum;
    this.count = 0;
    this.sum = 0;
    this.windowsSinceUpgrade++;
    const before = this.quality;
    this.adapt(this.fps);
    return this.quality !== before;
  }

  private adapt(fps: number): void {
    if (this.externalCap > 0) {
      if (fps > this.externalCap * 0.85 && fps < this.externalCap * 1.15) return;
      this.externalCap = 0; // the cap was lifted, or there is a real slowdown on top of it
    }
    if (fps < LOW_FPS) {
      this.goodWindows = 0;
      if (this.quality === 1) this.fpsAtFullQuality = fps;
      if (this.quality === 0) {
        if (fps < this.fpsAtFullQuality * 1.15) {
          this.externalCap = fps;
          this.quality = 1;
        }
        return;
      }
      if (this.windowsSinceUpgrade <= 3) {
        this.windowsBeforeUpgrade = Math.min(this.windowsBeforeUpgrade * 2, 128);
      }
      this.quality = clamp(this.quality - STEP_DOWN, 0, 1);
      if (this.quality < 1e-6) this.quality = 0;
    } else if (fps > HIGH_FPS && this.quality < 1) {
      if (++this.goodWindows < this.windowsBeforeUpgrade) return;
      this.goodWindows = 0;
      this.windowsSinceUpgrade = 0;
      this.quality = this.quality + STEP_UP > 0.999 ? 1 : this.quality + STEP_UP;
    } else {
      this.goodWindows = 0;
    }
  }
}
