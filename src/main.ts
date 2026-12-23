import { Sound } from './audio.ts';
import { Camera, SKY_DISTANCE } from './camera.ts';
import { loadCatalog } from './data.ts';
import type { Catalog, Constellation, SkyObject } from './data.ts';
import { T, translatePage } from './i18n.ts';
import { Labels } from './labels.ts';
import { MAX_MYR, clamp, length3, lerp, myrToSlider, sliderToMyr, smootherstep, smoothstep, vec3 } from './math.ts';
import { PerfMonitor } from './perfMonitor.ts';
import { FLOATS_PER_STAR, Renderer } from './renderer.ts';
import type { FrameState } from './renderer.ts';
import { ALL_CLASSES, Ui } from './ui.ts';
import type { StoryId } from './ui.ts';

const DEG = Math.PI / 180;
/** Just outside the Solar System: the Sun is in the picture and the constellations look as from Earth. */
const HOME_DISTANCE = 0.02;
/** The gap between Orion and Taurus, so that the Sun covers neither. */
const HOME_YAW = 77 * DEG;
const HOME_PITCH = 11 * DEG;
/** Aim this far above a constellation, because the Sun sits in the centre of the view. */
const FIGURE_OFFSET = 10 * DEG;
const DOCK_LIFT = 0.18;
const CINEMA_DISTANCE = 320;
/** How much motion the trails show, in seconds of screen time. */
const TRAIL_SECONDS = 0.4;
const WARP_SECONDS = 0.12;
const CINEMA_DRIFT = 0.035;

const isTouch = matchMedia('(pointer: coarse)').matches;
const MAX_PIXEL_RATIO = isTouch ? 1.5 : 2;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Scripted camera flights become quick cuts for people who asked for less motion. */
const seconds = (s: number): number => (reducedMotion ? 0.01 : s);

function start(catalog: Catalog): void {
  const canvas = document.getElementById('sky') as HTMLCanvasElement;
  const renderer = new Renderer(canvas, catalog.scene);
  const perf = new PerfMonitor();
  const sound = new Sound();
  const byId = new Map(catalog.objects.map((o) => [o.id, o]));
  const sun = byId.get('sun')!, proxima = byId.get('proxima')!;
  const camera = new Camera(sun);
  const figure = (abbr: string): Constellation => catalog.constellations.find((c) => c.abbr === abbr)!;
  const orion = figure('Ori'), dipper = figure('UMa');

  /** Distance from which an object fills a good part of a star sprite, about magnitude -2.5. */
  const viewDistance = (o: SkyObject): number => {
    if (o.kind === 'probe') return 1e-4;
    if (o === sun) return HOME_DISTANCE;
    return clamp(10 ** (1 + (-2.5 - catalog.floats[o.index * FLOATS_PER_STAR + 3]!) / 5), 0.002, 3);
  };

  let time = 0;
  let playing = false;
  let speed = 0.01;
  let names = true;
  let cinema = false;
  let story: StoryId | null = null;
  let guided = false; // during the introduction, the film and its last screen
  let resizeNeeded = true;

  // Scripted time animation, in slider space so that it starts slowly around today.
  let sweepFrom = 0, sweepTo = 0, sweepClock = 0, sweepLength = 0;
  let sweepEven = false; // in years instead: better for short spans across today
  // The next camera move of a story, if any.
  let cue: (() => void) | null = null;
  let cueIn = 0;

  const frame: FrameState = {
    time: 0, viewProj: camera.matrix, eye: camera.eye, exposure: 0, classMask: ALL_CLASSES,
    activeStars: catalog.count, pixelRatio: 1, lineOpacity: 0,
    yaw: 0, pitch: 0, tanHalfFov: 1, lift: 0, glow: 1, trail: 0, eyeTravel: vec3(),
  };

  const sweep = (to: number, length: number, even = false): void => {
    sweepEven = even;
    sweepFrom = even ? time : myrToSlider(time);
    sweepTo = even ? to : myrToSlider(to);
    sweepClock = 0;
    sweepLength = length;
    setPlaying(false);
  };
  const setPlaying = (on: boolean): void => {
    playing = on;
    ui.setPlaying(on);
  };
  const endStory = (): void => {
    cue = null;
    if (story) ui.setStory((story = null));
  };
  const stopSweep = (): void => {
    sweepLength = 0;
    endStory();
  };
  const after = (delay: number, run: () => void): void => {
    cueIn = delay;
    cue = run;
  };
  const goHome = (length: number): void => {
    camera.flyTo(sun, HOME_DISTANCE, HOME_YAW, HOME_PITCH, seconds(length));
  };

  /** Look from the Sun at where a constellation's stars are at epoch `t`. */
  const lookAtFigure = (
    c: Constellation, t: number, length: number, distance = HOME_DISTANCE, offset = FIGURE_OFFSET,
  ): void => {
    let x = 0, y = 0, z = 0;
    for (const i of c.stars) {
      const f = catalog.floats.subarray(i * FLOATS_PER_STAR, (i + 1) * FLOATS_PER_STAR);
      const px = f[0]! + f[4]! * t, py = f[1]! + f[5]! * t, pz = f[2]! + f[6]! * t;
      const d = Math.hypot(px, py, pz);
      x += px / d;
      y += py / d;
      z += pz / d;
    }
    camera.flyTo(sun, distance, Math.atan2(y, x), Math.atan2(z, Math.hypot(x, y)) + offset, seconds(length));
  };

  const setCinema = (on: boolean): void => {
    if (on === cinema) return;
    cinema = on;
    ui.setCinema(on);
    camera.drift = on ? CINEMA_DRIFT : 0;
    camera.lift = on ? 0 : DOCK_LIFT;
    cue = null;
    ui.showHint(isTouch ? T.exitTouch : T.exitMouse, on ? 2500 : 0);
    // Pull back from the planetarium view: leaving the Sun is what breaks the constellations.
    if (on && camera.distance < 2) {
      // Skip the first, uneventful decades of distance.
      camera.distance = Math.max(camera.distance, 0.4);
      camera.flyTo(camera.focus, CINEMA_DISTANCE, camera.yaw + 0.7, camera.pitch * 0.6 + 0.1, seconds(15));
    }
    // Nothing moves yet: let time run, so that a recording always has something to show.
    if (on && !playing && sweepLength === 0) sweep(time < 3 ? time + 4 : time, 40);
  };

  const setSound = (on: boolean, remember: boolean): void => {
    sound.set(on, remember);
    ui.setSound(on);
  };

  /** The guided opening: one constellation, three moments, one idea. */
  const startFilm = (): void => {
    if (!sound.refused) setSound(true, false);
    ui.setScene('film');
    ui.setCaption(T.tonight);
    camera.lift = 0;
    lookAtFigure(dipper, 0, 2.5, SKY_DISTANCE, 0);
    after(3, () => {
      ui.setCaption(T.neanderthal);
      sweep(-0.1, 4, true);
      after(6.5, () => {
        ui.setCaption(T.future100k);
        sweep(0.1, 5, true);
        after(7.5, () => {
          ui.setCaption(T.gone);
          sweep(1, 5);
          after(5.5, () => {
            sweep(0, 3);
            lookAtFigure(dipper, 0, 3, SKY_DISTANCE, -9 * DEG);
            after(2.6, () => ui.setScene('end'));
          });
        });
      });
    });
  };

  const explore = (): void => {
    guided = false;
    stopSweep();
    ui.setScene(null);
    camera.lift = DOCK_LIFT;
    resizeNeeded = true; // the dock is visible now, so measure it
    runStory('today');
  };

  const runStory = (id: StoryId): void => {
    if (id === 'cinema') {
      setCinema(!cinema); // keeps the current epoch and any running animation
      return;
    }
    endStory();
    closeCard();
    story = id;
    switch (id) {
      case 'today':
        goHome(3);
        sweep(0, 3);
        ui.setStory(id, T.captionToday);
        break;
      case 'neanderthal':
      case 'tomorrow': {
        const past = id === 'neanderthal';
        lookAtFigure(dipper, 0, 2.5, SKY_DISTANCE, 4 * DEG);
        sweep(0, 1.5);
        after(2.5, () => sweep(past ? -0.1 : 0.1, 5, true));
        ui.setStory(id, `${past ? T.neanderthal : T.future100k} ${T.ghost}`);
        break;
      }
      case 'dinosaurs':
        goHome(3);
        sweep(-MAX_MYR, 13);
        ui.setStory(id, T.captionDinosaurs);
        after(6, () => {
          lookAtFigure(orion, -MAX_MYR, 6);
          ui.setStory(id, T.captionDinosaursEnd);
        });
        break;
      case 'future':
        time = 0;
        lookAtFigure(dipper, 0.15, 2.5);
        sweep(2, 20);
        ui.setStory(id, `${T.captionDipper} ${T.ghost}`);
        after(12, () => {
          goHome(6);
          ui.setStory(id, T.captionOrion);
        });
        break;
      case 'proxima':
        sweep(0, 2);
        camera.flyTowards(proxima, viewDistance(proxima), seconds(9), 0);
        ui.setStory(id, T.captionProxima);
        // Then swing round until its two companions, Alpha Centauri A and B, come into view.
        after(seconds(9), () => {
          const a = proxima.position, b = byId.get('alpha-cen-a')!.position;
          const x = b[0]! - a[0]!, y = b[1]! - a[1]!, z = b[2]! - a[2]!;
          camera.flyTo(
            proxima, viewDistance(proxima), Math.atan2(y, x) - 16 * DEG, Math.atan2(z, Math.hypot(x, y)) - 5 * DEG, seconds(7),
          );
          ui.setStory(id, T.captionProximaEnd);
        });
        break;
    }
  };

  const labels = new Labels(document.getElementById('labels')!, catalog, (item) => openCard(item));
  const openCard = (item: SkyObject | Constellation): void => {
    labels.select(item);
    ui.openCard(item, catalog.floats, time);
  };
  const closeCard = (): void => {
    labels.select(null);
    ui.closeCard();
  };

  const ui: Ui = new Ui({
    scrub: (t) => {
      stopSweep();
      setPlaying(false);
      time = t;
    },
    togglePlay: () => {
      stopSweep();
      if (!playing && time >= MAX_MYR) time = 0;
      setPlaying(!playing);
    },
    setSpeed: (v) => { speed = v; },
    setLines: (opacity) => { frame.lineOpacity = opacity; },
    setNames: (on) => { names = on; },
    setClassMask: (mask) => { frame.classMask = mask; },
    story: runStory,
    fly: (item) => {
      endStory();
      if ('lines' in item) lookAtFigure(item, time, 3);
      else camera.flyTowards(item, viewDistance(item), seconds(6), time);
    },
    closeCard,
    startFilm,
    toggleSound: () => setSound(!sound.on, true),
    explore,
  }, catalog);

  camera.attach(canvas);
  camera.onUserInput = () => {
    if (!guided) cue = null; // the user is looking around: time may go on, the view is theirs
  };
  camera.onTap = () => {
    if (cinema) setCinema(false);
    else closeCard();
  };
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (cinema) setCinema(false);
    else if (guided) explore();
    else closeCard();
  });

  window.addEventListener('resize', () => { resizeNeeded = true; });
  // The pixel ratio also changes with browser zoom or a move to another monitor, which resizes too.
  document.addEventListener('visibilitychange', () => {
    perf.reset();
    sound.setVisible(!document.hidden);
  });

  const applySize = (): void => {
    resizeNeeded = false;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const ratio = Math.min(devicePixelRatio || 1, MAX_PIXEL_RATIO) * perf.resolutionScale;
    camera.resize(width, height);
    renderer.resize(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)));
    labels.setLayout(
      document.querySelector('.epoch')!.getBoundingClientRect(), document.getElementById('stories')!.getBoundingClientRect().top,
    );
    frame.pixelRatio = ratio;
    frame.activeStars = Math.round(catalog.count * perf.starFraction);
  };

  // Trails show the last fraction of a second of motion, smoothed so that they fade in and out.
  const lastEye = vec3();
  let lastTime = 0;
  const updateTrails = (dt: number): void => {
    if (dt <= 0) return;
    const blend = 1 - Math.exp(-7 * dt);
    const travel = frame.eyeTravel;
    frame.trail += (((time - lastTime) / dt) * TRAIL_SECONDS - frame.trail) * blend;
    if (Math.abs(frame.trail) < 1e-7) frame.trail = 0;
    lastTime = time;
    for (let i = 0; i < 3; i++) {
      // Only flights leave streaks: while looking around they would just be noise.
      const v = camera.flying ? (camera.eye[i]! - lastEye[i]!) / dt : 0;
      travel[i] = travel[i]! + (v * WARP_SECONDS - travel[i]!) * blend;
      if (Math.abs(travel[i]!) < 1e-7) travel[i] = 0;
      lastEye[i] = camera.eye[i]!;
    }
  };

  let last = performance.now();
  let sinceStats = 1;
  let sinceSound = 0;

  const tick = (now: number): void => {
    requestAnimationFrame(tick);
    const ms = now - last;
    last = now;
    const dt = clamp(ms / 1000, 0, 0.1);
    if (perf.frame(ms) || resizeNeeded) applySize();

    if (sweepLength > 0) {
      sweepClock += dt;
      const at = lerp(sweepFrom, sweepTo, smootherstep(sweepClock / sweepLength));
      time = sweepEven ? at : sliderToMyr(at);
      if (sweepClock >= sweepLength) sweepLength = 0;
    } else if (playing) {
      time = Math.min(time + speed * dt, MAX_MYR);
      if (time >= MAX_MYR) setPlaying(false);
    }
    if (cue && (cueIn -= dt) <= 0) {
      const run = cue;
      cue = null;
      run();
    }

    camera.update(dt, time);
    updateTrails(dt);
    frame.time = time;
    frame.yaw = camera.yaw;
    frame.pitch = camera.pitch;
    frame.tanHalfFov = camera.tanHalfFov;
    frame.lift = camera.liftNow;
    // The glow is what the Galaxy looks like from around here, so it fades with distance.
    frame.glow = 1 - smoothstep(1500, 6000, length3(camera.eye[0]!, camera.eye[1]!, camera.eye[2]!));
    // Long exposure: as the eye backs away or the neighbourhood disperses, the remaining stars
    // are farther off. Raise the magnitude limit so that they stay visible.
    frame.exposure = 4 * Math.log10(1 + length3(camera.distance, 28 * time, 0) / 60);
    renderer.render(frame);

    if (!cinema) labels.update(camera, time, frame.exposure, names && !guided, names && !guided && frame.lineOpacity > 0);
    ui.showTime(time, ui.scrubbing);
    sinceSound += dt;
    if (sinceSound > 0.1) {
      const travel = Math.log10(1 + 100 * length3(frame.eyeTravel[0]!, frame.eyeTravel[1]!, frame.eyeTravel[2]!));
      sound.update(time, Math.min(travel, 1), sinceSound);
      sinceSound = 0;
    }
    sinceStats += dt;
    if (sinceStats > 0.3) {
      sinceStats = 0;
      ui.showStats(perf.fps, frame.activeStars);
      ui.refreshCard(time);
    }
  };

  camera.flyTo(sun, HOME_DISTANCE, HOME_YAW, HOME_PITCH, 0.001);
  camera.lift = camera.liftNow = DOCK_LIFT;
  camera.update(0, 0);
  lastEye.set(camera.eye);

  // Behind the introduction, the Big Dipper stands above the text.
  if (!new URLSearchParams(location.search).has('explore')) {
    lookAtFigure(dipper, 0, 0.001, SKY_DISTANCE, -9 * DEG);
    camera.liftNow = camera.lift = 0;
    guided = true;
    ui.setScene('intro');
  }
  requestAnimationFrame((now) => {
    last = now;
    tick(now);
    document.body.classList.remove('loading');
  });
}

translatePage();
const bar = document.getElementById('loader-bar') as HTMLProgressElement;
loadCatalog((f) => { bar.value = f; }).then(start).catch((err: unknown) => {
  console.error(err);
  bar.hidden = true;
  document.getElementById('loader-text')!.textContent = err instanceof Error ? err.message : String(err);
});
