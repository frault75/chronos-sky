import { angleDelta, clamp, length3, lerp, positionAt, smootherstep, vec3, viewProjection } from './math.ts';
import type { Vec3 } from './math.ts';

/** Something with a linear motion that the camera can follow. */
export interface Mover {
  readonly position: ArrayLike<number>;
  readonly velocity: ArrayLike<number>;
}

/** Standing at the Sun: 2 au from it. Closer than this makes no visible difference. */
export const SKY_DISTANCE = 1e-5;
const MAX_DISTANCE = 12_000;
const MAX_PITCH = 1.55;
/** Below this distance the background dominates, so a drag should grab the sky. */
const SKY_GRAB_DISTANCE = 2;
/** Field of view along the shorter side of the screen. */
const LANDSCAPE_FOV = (58 * Math.PI) / 180;
const PORTRAIT_FOV = (46 * Math.PI) / 180;
const ORBIT_DAMPING = 5;
const ZOOM_DAMPING = 8;
/** Pixels of movement up to which a press still counts as a tap. */
const TAP_SLOP = 6;
const KEYS = 'wasdqe';

/**
 * Orbit camera with inertia, logarithmic zoom and scripted flights.
 *
 * The view always looks at `target` from `distance` parsecs away along (yaw, pitch). At
 * SKY_DISTANCE from the Sun this becomes a planetarium: orbiting is looking around.
 */
export class Camera {
  readonly eye: Vec3 = vec3();
  readonly matrix = new Float32Array(16);
  yaw = 0;
  pitch = 0;
  distance = SKY_DISTANCE;
  tanHalfFov = 0.5;
  width = 1;
  height = 1;
  /** Raises the picture to make room for the controls; the actual value eases towards it. */
  lift = 0;
  liftNow = 0;
  /** Radians per second of automatic orbit (cinema mode). */
  drift = 0;
  /** Called when the user takes over, so that scripted sequences can stop. */
  onUserInput: (() => void) | null = null;
  /** Called for a click or tap that did not move. */
  onTap: (() => void) | null = null;

  private readonly target: Vec3 = vec3();
  private follow: Mover;
  private yawSpeed = 0;
  private pitchSpeed = 0;
  private zoomSpeed = 0;
  private driftNow = 0;

  // Flight state. The start point is frozen; the end point follows the moving goal.
  private readonly fromTarget: Vec3 = vec3();
  private readonly goal: Vec3 = vec3();
  /** What is left of an interrupted flight. */
  private readonly offset: Vec3 = vec3();
  private flightTime = 0;
  private flightLength = 0;
  private fromYaw = 0;
  private fromPitch = 0;
  private fromDistance = 0;
  private toYaw = 0;
  private toPitch = 0;
  private toDistance = 0;

  // Two fixed pointer slots, so that tracking touches allocates nothing.
  private readonly pointerId = Int32Array.of(-1, -1);
  private readonly pointerX = new Float64Array(2);
  private readonly pointerY = new Float64Array(2);
  private pinch = 0;
  private moved = 0;
  private grabSign = 1;
  private lastMove = 0;
  private releaseYaw = 0;
  private releasePitch = 0;
  private readonly keys = new Uint8Array(KEYS.length);

  constructor(home: Mover) {
    this.follow = home;
  }

  /** What the camera is looking at, or flying to. */
  get focus(): Mover {
    return this.follow;
  }

  get flying(): boolean {
    return this.flightTime < this.flightLength;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    // Fixed along the shorter side, so that a constellation still fits on a portrait phone.
    this.tanHalfFov = width >= height
      ? Math.tan(LANDSCAPE_FOV / 2)
      : Math.tan(PORTRAIT_FOV / 2) * (height / width);
  }

  /** Smooth flight. The camera turns first and then travels, arriving with a gentle approach. */
  flyTo(goal: Mover, distance: number, yaw: number, pitch: number, seconds: number): void {
    this.fromTarget.set(this.target);
    this.fromYaw = this.yaw;
    this.fromPitch = this.pitch;
    this.fromDistance = this.distance;
    this.toYaw = this.yaw + angleDelta(this.yaw, yaw);
    this.toPitch = clamp(pitch, -MAX_PITCH, MAX_PITCH);
    this.toDistance = distance;
    this.follow = goal;
    this.flightTime = 0;
    this.flightLength = Math.max(seconds, 0.001);
    this.yawSpeed = this.pitchSpeed = this.zoomSpeed = 0;
    this.offset.fill(0);
  }

  /** Flight that ends looking at `goal` along the line of sight from the current position. */
  flyTowards(goal: Mover, distance: number, seconds: number, time: number): void {
    positionAt(this.goal, goal.position, goal.velocity, time);
    const x = this.goal[0]! - this.eye[0]!, y = this.goal[1]! - this.eye[1]!, z = this.goal[2]! - this.eye[2]!;
    const flat = Math.hypot(x, y);
    const range = Math.hypot(flat, z);
    // Already there: the direction would be noise, so keep the current one.
    if (range <= distance * 1.5) this.flyTo(goal, distance, this.yaw, this.pitch, seconds);
    else this.flyTo(goal, distance, Math.atan2(y, x), Math.atan2(z, flat), seconds);
  }

  /** Advance by `dt` seconds. `time` is the simulation epoch in Myr. */
  update(dt: number, time: number): void {
    positionAt(this.goal, this.follow.position, this.follow.velocity, time);
    if (this.flying) {
      this.flightTime = Math.min(this.flightTime + dt, this.flightLength);
      const s = this.flightTime / this.flightLength;
      const turn = smootherstep(s / 0.6);
      const go = smootherstep((s - 0.1) / 0.9);
      this.yaw = lerp(this.fromYaw, this.toYaw, turn);
      this.pitch = lerp(this.fromPitch, this.toPitch, turn);
      this.distance = Math.exp(lerp(Math.log(this.fromDistance), Math.log(this.toDistance), go));

      // Close the gap exponentially, so that the last stretch is not over in a single frame.
      const gap = length3(
        this.goal[0]! - this.fromTarget[0]!, this.goal[1]! - this.fromTarget[1]!, this.goal[2]! - this.fromTarget[2]!,
      );
      const k = gap > 0 ? clamp(this.toDistance / gap, 0.02, 0.5) : 0.5;
      const travel = (1 - Math.pow(k, go)) / (1 - k);
      for (let i = 0; i < 3; i++) this.target[i] = lerp(this.fromTarget[i]!, this.goal[i]!, travel);
    } else {
      const settle = Math.exp(-2.5 * dt);
      for (let i = 0; i < 3; i++) {
        this.offset[i] = this.offset[i]! * settle;
        this.target[i] = this.goal[i]! + this.offset[i]!;
      }
      this.applyKeys(dt);
      this.driftNow += (this.drift - this.driftNow) * Math.min(dt * 1.2, 1); // fade in and out
      this.yaw += (this.yawSpeed + this.driftNow) * dt;
      this.pitch = clamp(this.pitch + this.pitchSpeed * dt, -MAX_PITCH, MAX_PITCH);
      this.distance = clamp(this.distance * Math.exp(this.zoomSpeed * this.zoomGain() * dt), SKY_DISTANCE, MAX_DISTANCE);
      const damp = Math.exp(-ORBIT_DAMPING * dt);
      this.yawSpeed *= damp;
      this.pitchSpeed *= damp;
      this.zoomSpeed *= Math.exp(-ZOOM_DAMPING * dt);
    }

    this.liftNow += (this.lift - this.liftNow) * Math.min(dt * 2, 1);
    const cp = Math.cos(this.pitch);
    this.eye[0] = this.target[0]! - this.distance * cp * Math.cos(this.yaw);
    this.eye[1] = this.target[1]! - this.distance * cp * Math.sin(this.yaw);
    this.eye[2] = this.target[2]! - this.distance * Math.sin(this.pitch);
    viewProjection(
      this.matrix, this.yaw, this.pitch, this.tanHalfFov, this.width / this.height, this.distance * 1e-3, this.liftNow,
    );
  }

  /** The first parsec spans five orders of magnitude with little to see, so it goes faster. */
  private zoomGain(): number {
    return lerp(4.5, 1, clamp((Math.log10(this.distance) + 5) / 5, 0, 1));
  }

  private interrupt(): void {
    if (this.flying) {
      // Hand over without a jump: keep the remaining gap and let it close by itself.
      for (let i = 0; i < 3; i++) this.offset[i] = this.target[i]! - this.goal[i]!;
      this.flightTime = this.flightLength;
    }
    this.onUserInput?.();
  }

  private applyKeys(dt: number): void {
    const k = this.keys;
    this.zoomSpeed += (k[2]! - k[0]!) * 18 * dt; // S - W
    this.yawSpeed += (k[1]! - k[3]!) * 5 * dt; // A - D
    this.pitchSpeed += (k[4]! - k[5]!) * 4 * dt; // Q - E
  }

  /** Attach mouse, touch, wheel and keyboard controls. */
  attach(el: HTMLElement): void {
    el.addEventListener('pointerdown', (e) => {
      const slot = this.pointerId[0] === -1 ? 0 : this.pointerId[1] === -1 ? 1 : -1;
      if (slot < 0 || (e.pointerType === 'mouse' && e.button !== 0)) return;
      el.setPointerCapture(e.pointerId);
      this.pointerId[slot] = e.pointerId;
      this.pointerX[slot] = e.clientX;
      this.pointerY[slot] = e.clientY;
      if (slot === 0) this.moved = 0;
      this.pinch = this.pinchLength();
      this.grabSign = this.distance < SKY_GRAB_DISTANCE ? 1 : -1;
      this.lastMove = performance.now();
      if (!this.flying) this.yawSpeed = this.pitchSpeed = 0;
    });

    el.addEventListener('pointermove', (e) => {
      const slot = this.pointerId[0] === e.pointerId ? 0 : this.pointerId[1] === e.pointerId ? 1 : -1;
      if (slot < 0) return;
      const dx = e.clientX - this.pointerX[slot]!, dy = e.clientY - this.pointerY[slot]!;
      this.pointerX[slot] = e.clientX;
      this.pointerY[slot] = e.clientY;
      const wasTap = this.moved < TAP_SLOP;
      this.moved += Math.abs(dx) + Math.abs(dy);
      if (this.moved < TAP_SLOP) return;
      if (wasTap) this.interrupt();

      const now = performance.now();
      const dt = clamp((now - this.lastMove) / 1000, 0.004, 0.05);
      this.lastMove = now;
      if (this.pointerId[0] !== -1 && this.pointerId[1] !== -1) {
        const length = this.pinchLength();
        const zoom = Math.log(this.pinch / length) * 1.6;
        this.pinch = length;
        this.nudgeZoom(zoom);
        return;
      }
      // Sky: the grabbed star stays under the finger. Orbit: half a turn per screen height.
      const scale = this.grabSign > 0
        ? (2 * Math.atan(this.tanHalfFov)) / this.height
        : -Math.PI / this.height;
      const yaw = (dx * scale) / (this.grabSign > 0 ? Math.max(Math.cos(this.pitch), 0.25) : 1);
      const pitch = dy * scale;
      this.yaw += yaw;
      this.pitch = clamp(this.pitch + pitch, -MAX_PITCH, MAX_PITCH);
      // Remember the speed for the glide after release; the drag itself moves the view directly.
      this.releaseYaw = lerp(this.releaseYaw, yaw / dt, 0.4);
      this.releasePitch = lerp(this.releasePitch, pitch / dt, 0.4);
    });

    const end = (e: PointerEvent): void => {
      const slot = this.pointerId[0] === e.pointerId ? 0 : this.pointerId[1] === e.pointerId ? 1 : -1;
      if (slot < 0) return;
      const wasPinch = this.pointerId[0] !== -1 && this.pointerId[1] !== -1;
      if (slot === 0) {
        // Promote the remaining finger, so that lifting either one continues as an orbit.
        this.pointerId[0] = this.pointerId[1]!;
        this.pointerX[0] = this.pointerX[1]!;
        this.pointerY[0] = this.pointerY[1]!;
      }
      this.pointerId[1] = -1;
      if (wasPinch) {
        this.moved = TAP_SLOP; // the end of a pinch is never a tap
      } else {
        if (this.moved < TAP_SLOP && e.type === 'pointerup') this.onTap?.();
        else if (performance.now() - this.lastMove < 60) {
          this.yawSpeed = clamp(this.releaseYaw, -4, 4);
          this.pitchSpeed = clamp(this.releasePitch, -4, 4);
        }
      }
      this.releaseYaw = this.releasePitch = 0;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);

    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.interrupt();
      const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1);
      // Trackpad pinches arrive as ctrl+wheel with small deltas.
      this.nudgeZoom(clamp(pixels, -240, 240) * (e.ctrlKey ? 0.012 : 0.0022));
    }, { passive: false });

    // Safari's own page pinch, which touch-action does not always prevent.
    el.addEventListener('gesturestart', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => {
      const key = KEYS.indexOf(e.key.toLowerCase());
      if (key < 0 || e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!this.keys[key]) this.interrupt();
      this.keys[key] = 1;
    });
    window.addEventListener('keyup', (e) => {
      const key = KEYS.indexOf(e.key.toLowerCase());
      if (key >= 0 && e.key.length === 1) this.keys[key] = 0;
    });
    window.addEventListener('blur', () => this.keys.fill(0));
  }

  /** Add an impulse whose total effect, once damped out, is `amount` in log(distance). */
  private nudgeZoom(amount: number): void {
    this.zoomSpeed += amount * ZOOM_DAMPING;
  }

  private pinchLength(): number {
    return Math.max(Math.hypot(this.pointerX[0]! - this.pointerX[1]!, this.pointerY[0]! - this.pointerY[1]!), 20);
  }
}
