import type { Mover } from './camera.ts';
import { T } from './i18n.ts';
import { FLOATS_PER_STAR } from './renderer.ts';
import type { SceneData } from './renderer.ts';

export interface SkyObject extends Mover {
  id: string;
  name: string;
  kind: 'star' | 'probe';
  index: number;
  position: number[];
  velocity: number[];
  distanceLy: number;
  speedKms: number;
  temperature: number | null;
  spectralType: string | null;
  /** Only set for stars younger than the time slider's range. */
  ageMyr: number | null;
  note: string;
}

export interface Constellation {
  name: string;
  abbr: string;
  stars: number[];
  lines: [number, number][];
}

interface Landmarks {
  source: string;
  count: number;
  constellations: Constellation[];
  objects: SkyObject[];
}

export interface Catalog extends Landmarks {
  floats: Float32Array;
  scene: SceneData;
}

/** Stars this bright from Earth survive any reduction of the star count. */
const PINNED_MAGNITUDE = 5;

async function fetchOk(url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (HTTP ${res.status}).`);
  return res;
}

/** Load both files; `onProgress` receives a fraction between 0 and 1. */
export async function loadCatalog(onProgress: (fraction: number) => void): Promise<Catalog> {
  const base = import.meta.env.BASE_URL;
  const [marks, bin] = await Promise.all([
    fetchOk(`${base}landmarks.json`).then((r) => r.json() as Promise<Landmarks>),
    fetchOk(`${base}stars.bin`),
  ]);
  // The expected size comes from the JSON: Content-Length is wrong for compressed transfers.
  const bytes = new Uint8Array(marks.count * FLOATS_PER_STAR * 4);
  const mismatch = 'stars.bin and landmarks.json do not belong together. Run "npm run data" again.';
  let received = 0;
  const reader = bin.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > bytes.length) throw new Error(mismatch);
    bytes.set(value, received);
    received += value.length;
    onProgress(received / bytes.length);
  }
  if (received !== bytes.length) throw new Error(mismatch);

  for (const item of [...marks.constellations, ...marks.objects]) {
    const id = 'lines' in item ? item.abbr : item.id;
    item.name = T.objectNames[id] ?? item.name;
    if ('note' in item) item.note = T.notes[id] ?? item.note;
  }

  const floats = new Float32Array(bytes.buffer);
  return {
    ...marks,
    floats,
    scene: {
      stars: bytes.buffer,
      lineIndices: Uint32Array.from(marks.constellations.flatMap((c) => c.lines.flat())),
      pinned: findPinned(floats, marks),
    },
  };
}

function findPinned(floats: Float32Array, marks: Landmarks): Uint32Array<ArrayBuffer> {
  const keep = new Set<number>();
  for (const c of marks.constellations) for (const i of c.stars) keep.add(i);
  for (const o of marks.objects) if (o.index >= 0) keep.add(o.index);
  for (let i = 0; i < marks.count; i++) {
    const at = i * FLOATS_PER_STAR;
    const d = Math.hypot(floats[at]!, floats[at + 1]!, floats[at + 2]!);
    if (d > 0 && floats[at + 3]! + 5 * Math.log10(d / 10) < PINNED_MAGNITUDE) keep.add(i);
  }
  return Uint32Array.from(keep).sort();
}
