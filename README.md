# Chronos Sky

**The constellations are temporary.** Chronos Sky puts you among 109,401 real stars and lets you
scrub time from 65 million years ago to 65 million years ahead. See the Big Dipper as Neanderthals
saw it, then watch it bend, stretch and come apart as every star follows its own path.

![Orion today and in 700,000 years](docs/orion.jpg)

Strict TypeScript, native WebGL 2 and Vite. No runtime dependencies: about 12 kB of JavaScript
(gzipped) plus 3.5 MB of star data.

## Run it

Needs Node 22.18 or newer. The star data is already in the repository.

```bash
npm install
```

```bash
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run build` | Type-check and build to `dist/` (works from any sub-path) |
| `npm test` | Unit tests for the quality controller and the projection |
| `npm run data` | Download HYG again and rebuild `public/` (Python 3, no packages needed) |
| `npm run data:verify` | Check the data files against known astronomical values |

**Controls:** drag to look around, pinch or scroll to zoom, W/S zoom, A/D and Q/E turn, Space plays,
C toggles constellations, F starts cinema mode, Esc leaves it.

The interface is in French or English, depending on the browser. Add `?lang=fr` or `?lang=en` to choose,
and `?explore` to skip the introduction.

## Deploy

`.github/workflows/pages.yml` tests and builds every push, and publishes the default branch to
GitHub Pages. To switch publishing on, choose **Settings > Pages > Source: GitHub Actions**, then run
the workflow once from the **Actions** tab.

## How accurate is it?

Positions, brightnesses, colours and motions come from the
[HYG 4.1 catalogue](https://github.com/astronexus/HYG-Database) (mostly Hipparcos). Read the
result with these limits in mind:

- **Motion is a straight line**, `P(t) = P0 + V t`, relative to the Sun. That is good for a few
  million years. Over tens of millions, real orbits around the Galaxy curve, so the
  65-million-year views are an extrapolation and not a reconstruction. The app says so on screen.
- **About 80% of the stars have no radial velocity** in the catalogue. They only move across the
  line of sight. All named stars and constellation stars have one.
- **Stars do not age here.** Betelgeuse and Rigel did not exist 65 million years ago; their labels
  say so, but the stars are still drawn.
- 10,225 catalogue entries without a usable distance are left out. 37 stars with impossible speeds,
  caused by poor distances, are capped at 550 km/s.
- Velocities are recomputed from proper motion, distance and radial velocity, because HYG's own
  velocity columns are wrong for a few stars. Alpha Centauri, Proxima and Barnard's Star use newer
  published values; see the comments in `scripts/prepare_data.py`.
- Brightness follows real apparent magnitudes, with a longer "exposure" when you are far out in
  space or time. Star colours are slightly exaggerated. The Milky Way in the background is a procedural
  model, not data.

## How it works

- `public/stars.bin` holds 32 bytes per star: `x, y, z, absolute magnitude` and
  `vx, vy, vz, temperature`. Motion is computed on the GPU, so time travel costs nothing extra.
- Constellation lines are glowing quads that evolve with the same formula as their stars. They turn
  from blue to red as they stretch away from today's shape, as seen from the Sun.
- Trails show where each star was a fraction of a second earlier. They are computed on the GPU too,
  and also react to the camera's own flight.
- The Milky Way is drawn once into a panorama at startup, so it costs one texture read per pixel.
- Coordinates are relative to the camera, which keeps float precision from 2 au to 12,000 parsecs.
- Stars are sorted by luminosity, so drawing fewer of them drops the faintest first. Stars visible
  to the naked eye from Earth are always drawn.
- Quality adapts to hold 60 fps: below 52 fps it reduces star count and resolution (down to 75%),
  above 58 fps it restores them. It recognises a 30 fps cap, such as iOS Low Power Mode, and keeps
  full quality there.
- The score is synthesised live with the Web Audio API, with no audio files. Its chords follow the
  epoch, strings and wind swell with the speed of time, and a low hit marks the break-up. Sound only
  starts after a click, and the choice is remembered.
- Bloom runs in `RGBA16F` and falls back to `RGBA8` where that is not supported.

## Data credit

HYG Database by David Nash (astronexus), CC BY-SA 4.0. The files in `public/` and
`scripts/anchor_stars.csv` are derived from it and carry the same licence.
