#!/usr/bin/env python3
"""Build the star data used by the renderer. Standard library only.

    python3 scripts/prepare_data.py             download HYG and build
    python3 scripts/prepare_data.py --offline   build the synthetic fallback
    python3 scripts/prepare_data.py --verify    only check the existing files

public/stars.bin: little-endian float32, 32 bytes per star, sorted by ascending
absolute magnitude (most luminous first), so any prefix is a valid LOD:

    aPosMag  = x, y, z      [pc]      absolute magnitude
    aVelTemp = vx, vy, vz   [pc/Myr]  temperature [K]

Axes are equatorial J2000 with the Sun at the origin: +X points to RA 0h,
+Y to RA 6h and +Z to the north celestial pole.

public/landmarks.json: constellation figures and iconic objects, which refer to
stars by their index in stars.bin.
"""

import argparse
import csv
import gzip
import io
import json
import math
import random
import re
import struct
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache"
ANCHORS = ROOT / "scripts" / "anchor_stars.csv"
BIN = ROOT / "public" / "stars.bin"
JSON = ROOT / "public" / "landmarks.json"

SOURCES = [
    ("HYG v4.1", "https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv"),
    ("HYG v3.8", "https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/v3/hyg_v38.csv.gz"),
]

KMS_TO_PC_MYR = 1.0227121650537077  # 1 km/s in pc/Myr
AU_YR_KMS = 4.740470463533349       # 1 au/yr in km/s, i.e. 1 arcsec/yr at 1 pc
LY_PER_PC = 3.261563777
AU_PER_PC = 206264.806

UNKNOWN_DISTANCE = 100_000          # HYG's placeholder for "no usable parallax"
MAX_SPEED_KMS = 550                 # about the local Galactic escape speed
SYNTHETIC_COUNT = 109_400           # same size as the cleaned catalogue

# ---------------------------------------------------------------- temperature

# Main-sequence B-V -> Teff, after Pecaut & Mamajek (2013). Single-formula fits
# such as Ballesteros (2012) top out below 20 000 K and would leave no O stars.
BV_TEFF = [
    (-0.33, 42000), (-0.318, 34000), (-0.307, 31400), (-0.278, 26000),
    (-0.21, 20600), (-0.178, 17000), (-0.156, 15700), (-0.109, 12500),
    (-0.07, 10700), (0.0, 9700), (0.074, 8840), (0.16, 8080), (0.294, 7220),
    (0.374, 6820), (0.438, 6550), (0.53, 6180), (0.588, 5930), (0.65, 5770),
    (0.68, 5660), (0.737, 5480), (0.816, 5270), (0.893, 5100), (0.99, 4830),
    (1.15, 4440), (1.33, 4050), (1.42, 3850), (1.5, 3560), (1.661, 3210),
    (1.83, 3000), (2.0, 2800), (2.5, 2500),
]
# The class limits are repeated in src/shaders.ts (spectral filter).
CLASS_RANGE = {
    "O": (30000, 45000), "B": (10000, 29990), "A": (7300, 9990), "F": (5950, 7290),
    "G": (5250, 5940), "K": (3850, 5240), "M": (2300, 3840),
}
CLASS_TYPICAL = {"O": 34000, "B": 15000, "A": 8500, "F": 6600, "G": 5600, "K": 4500, "M": 3300}


def spectral_class(spect):
    """'sdM4' -> 'M', 'k' -> 'K'; '' for white dwarfs, carbon stars and unknowns."""
    m = re.match(r"(?:sd|esd|d(?=[OBAFGKM])|g(?=[OBAFGKM]))?([OBAFGKMobafgkm])", spect.strip())
    return m.group(1).upper() if m else ""


def temperature(bv, spect):
    cls = spectral_class(spect)
    if bv is None:
        return CLASS_TYPICAL.get(cls, 5800)
    if bv <= BV_TEFF[0][0]:
        t = BV_TEFF[0][1]
    elif bv >= BV_TEFF[-1][0]:
        t = BV_TEFF[-1][1]
    else:
        for (b0, t0), (b1, t1) in zip(BV_TEFF, BV_TEFF[1:]):
            if bv <= b1:
                k = (bv - b0) / (b1 - b0)
                t = math.exp(math.log(t0) * (1 - k) + math.log(t1) * k)
                break
    # Interstellar dust reddens distant hot stars: keep the colour temperature
    # inside the observed spectral class when there is one.
    if cls:
        lo, hi = CLASS_RANGE[cls]
        t = min(max(t, lo), hi)
    return t


# ----------------------------------------------------------------- kinematics

def unit_vectors(ra, dec):
    """Radial, east and north unit vectors; ra and dec in radians."""
    sa, ca, sd, cd = math.sin(ra), math.cos(ra), math.sin(dec), math.cos(dec)
    return (cd * ca, cd * sa, sd), (-sa, ca, 0.0), (-sd * ca, -sd * sa, cd)


def state_vector(ra, dec, dist, pmra, pmdec, rv):
    """Angles in rad, dist in pc, proper motion in mas/yr (pmra includes cos dec),
    rv in km/s. Returns position [pc] and velocity [pc/Myr]."""
    r, e, n = unit_vectors(ra, dec)
    k = AU_YR_KMS * dist / 1000
    ve, vn = k * pmra, k * pmdec
    pos = tuple(dist * c for c in r)
    vel = tuple((rv * r[i] + ve * e[i] + vn * n[i]) * KMS_TO_PC_MYR for i in range(3))
    return pos, vel


# ---------------------------------------------------------------- star loading

# Alpha Centauri A, B and Proxima are gravitationally bound, but HYG lists
# separate velocities (RV -26 and -16 km/s) that would tear the system apart
# within 1 Myr. All three get the barycentre's motion. Distances are from the
# Gaia DR3 (Proxima) and Akeson et al. 2021 (AB) parallaxes.
ALPHA_CEN_MOTION = {"pmra": -3639.95, "pmdec": 700.40, "rv": -22.39}
OVERRIDES = {
    "70890": {"dist": 1.30197},
    "71683": {"dist": 1.33188},
    "71681": {"dist": 1.33188},
}
# HYG clips proper motions at 9999.99 mas/yr, which only affects the star that is
# famous for having the largest one. Gaia DR3 values.
BARNARD = {"hip": "87937", "dist": 1.82817, "pmra": -801.55, "pmdec": 10362.39, "rv": -110.5}


def number(text):
    try:
        return float(text)
    except (TypeError, ValueError):
        return None


def make_star(row, stats):
    dist = number(row["dist"])
    absmag = number(row["absmag"])
    if dist is None or absmag is None or dist >= UNKNOWN_DISTANCE:
        stats["droppedNoDistance"] += 1
        return None
    hip = row["hip"]
    pmra, pmdec = number(row["pmra"]) or 0.0, number(row["pmdec"]) or 0.0
    rv = number(row["rv"]) or 0.0
    ra, dec = math.radians(float(row["ra"]) * 15), math.radians(float(row["dec"]))
    is_sun = row["proper"] == "Sol"
    if hip == BARNARD["hip"]:
        dist, pmra, pmdec, rv = (BARNARD[k] for k in ("dist", "pmra", "pmdec", "rv"))
    if hip in OVERRIDES:
        dist = OVERRIDES[hip]["dist"]
        absmag = float(row["mag"]) - 5 * math.log10(dist / 10)
        # Give B and Proxima exactly A's space velocity, not merely its proper motion.
        _, vel = state_vector(math.radians(219.902), math.radians(-60.834), 1.33188,
                              *ALPHA_CEN_MOTION.values())
        pos, _ = state_vector(ra, dec, dist, 0, 0, 0)
    else:
        # Not HYG's own vx,vy,vz: they disagree with its proper motions for a few
        # stars (Pleione is a factor of 100 too slow).
        pos, vel = state_vector(ra, dec, dist, pmra, pmdec, rv)
        if rv == 0 and not is_sun:
            stats["noRadialVelocity"] += 1
    if is_sun:
        pos, vel = (0.0, 0.0, 0.0), (0.0, 0.0, 0.0)
    speed = math.hypot(*vel) / KMS_TO_PC_MYR
    if speed > MAX_SPEED_KMS:
        # Unbound speeds here come from bad parallaxes, not from real motion.
        vel = tuple(v * MAX_SPEED_KMS / speed for v in vel)
        stats["speedCapped"] += 1
    return {
        "pos": pos, "vel": vel, "absmag": absmag, "hip": hip, "proper": row["proper"],
        "temp": 5772.0 if is_sun else temperature(number(row["ci"]), row["spect"]),
        "spect": row["spect"], "bayer": row["bayer"], "con": row["con"],
        "mag": number(row["mag"]), "row": row,
    }


def download():
    CACHE.mkdir(exist_ok=True)
    for name, url in SOURCES:
        path = CACHE / url.rsplit("/", 1)[1]
        try:
            if not path.exists():
                print(f"Downloading {name} ...")
                with urllib.request.urlopen(url, timeout=120) as res:
                    blob = res.read()
                tmp = path.with_suffix(".part")
                tmp.write_bytes(blob)
                tmp.replace(path)
            blob = path.read_bytes()
            text = (gzip.decompress(blob) if path.suffix == ".gz" else blob).decode("utf-8")
            rows = list(csv.DictReader(io.StringIO(text)))
            if len(rows) < 100_000:
                raise ValueError(f"only {len(rows)} rows")
            return name, rows
        except Exception as err:  # any failure means "try the next source"
            print(f"  {name} unavailable: {err}", file=sys.stderr)
            path.unlink(missing_ok=True)
    return None, None


# ------------------------------------------------------------ offline fallback

# class: (weight in a Hipparcos-like sample, mean M, sigma M, mean B-V, sigma B-V,
#         velocity dispersion [km/s], which grows with stellar age)
POPULATION = {
    "O": (0.002, -4.8, 0.8, -0.28, 0.03, 10),
    "B": (0.09, -0.6, 1.3, -0.10, 0.06, 12),
    "A": (0.18, 1.3, 0.9, 0.12, 0.09, 17),
    "F": (0.25, 3.0, 0.8, 0.45, 0.07, 27),
    "G": (0.13, 4.5, 0.8, 0.66, 0.05, 34),
    "G3": (0.08, 0.9, 0.7, 0.95, 0.06, 32),
    "K": (0.05, 6.4, 0.8, 1.00, 0.15, 36),
    "K3": (0.17, 0.7, 0.9, 1.20, 0.15, 33),
    "M": (0.008, 10.5, 1.8, 1.55, 0.12, 38),
    "M3": (0.04, -0.4, 0.9, 1.60, 0.08, 34),
}
# Unit vectors towards the Galactic centre, rotation and north pole (J2000).
GAL = (
    (-0.0548755604, -0.8734370902, -0.4838350155),
    (0.4941094279, -0.4448296300, 0.7469822445),
    (-0.8676661490, -0.1980763734, 0.4559837762),
)
SOLAR_MOTION = (11.1, 12.24, 7.25)  # Schoenrich, Binney & Dehnen (2010) [km/s]


def synthetic(count, seed=1991):
    """A magnitude-limited disc population around the Sun."""
    rng = random.Random(seed)
    kinds = list(POPULATION)
    weights = [POPULATION[k][0] for k in kinds]
    out = []
    while len(out) < count:
        kind = rng.choices(kinds, weights)[0]
        _, m0, sm, bv0, sbv, disp = POPULATION[kind]
        absmag, bv = rng.gauss(m0, sm), rng.gauss(bv0, sbv)
        # Distance limit from a Hipparcos-like apparent magnitude limit; uniform
        # density inside it, thinned by an exponential disc.
        limit = min(1000.0, 10 ** ((rng.gauss(8.6, 0.9) - absmag + 5) / 5))
        dist = limit * rng.random() ** (1 / 3)
        z = rng.uniform(-1, 1)
        phi, s = rng.uniform(0, 2 * math.pi), math.sqrt(1 - z * z)
        g = (dist * s * math.cos(phi), dist * s * math.sin(phi), dist * z)
        height = 60 if kind[0] in "OB" else 120 if kind[0] == "A" else 250
        if rng.random() > math.exp(-abs(g[2]) / height):
            continue
        # Older populations lag behind circular rotation (asymmetric drift).
        w = (rng.gauss(0, disp) - SOLAR_MOTION[0],
             rng.gauss(0, disp * 0.65) - SOLAR_MOTION[1] - disp * disp / 80,
             rng.gauss(0, disp * 0.5) - SOLAR_MOTION[2])
        out.append({
            "pos": tuple(sum(g[j] * GAL[j][i] for j in range(3)) for i in range(3)),
            "vel": tuple(sum(w[j] * GAL[j][i] for j in range(3)) * KMS_TO_PC_MYR for i in range(3)),
            "absmag": absmag, "temp": temperature(bv, kind[0]), "hip": "", "proper": "",
            "spect": kind[0], "bayer": "", "con": "", "mag": absmag + 5 * math.log10(dist / 10),
        })
    return out


# ------------------------------------------------------------- cultural content

CONSTELLATIONS = [
    ("Orion", "Ori", """Lam-Alp Lam-Gam Alp-Gam Alp-Zet Gam-Del Del-Eps Eps-Zet Zet-Kap Del-Bet Kap-Bet
        Gam-Pi3 Pi1-Pi2 Pi2-Pi3 Pi3-Pi4 Pi4-Pi5 Pi5-Pi6 Alp-Mu Mu-Xi Xi-Nu"""),
    ("Ursa Major", "UMa", "Alp-Bet Bet-Gam Gam-Del Del-Alp Del-Eps Eps-Zet Zet-Eta"),
    ("Cassiopeia", "Cas", "Bet-Alp Alp-Gam Gam-Del Del-Eps"),
    ("Crux", "Cru", "Alp1-Gam Bet-Del"),
    ("Scorpius", "Sco", """Bet1-Del Del-Pi Del-Sig Sig-Alp Alp-Tau Tau-Eps Eps-Mu1 Mu1-Zet2 Zet2-Eta
        Eta-The The-Iot1 Iot1-Kap Kap-Lam Lam-Ups"""),
    ("Taurus", "Tau", "Alp-The2 The2-Gam Gam-Del1 Del1-Eps Alp-Zet Eps-Bet Gam-Lam"),
]

# id, HIP, name, spectral type, Teff [K], age [Myr] (only where it is younger
# than the time slider's range), note. Distance and speed come from the data.
STARS = [
    ("sun", None, "Sun", "G2 V", 5772, None,
     "The origin of this map. It circles the Galaxy at about 230 km/s, so the dinosaurs died a quarter of a lap ago."),
    ("proxima", "70890", "Proxima Centauri", "M5.5 Ve", 2990, None,
     "The nearest star to the Sun, a red dwarf far too faint for the naked eye. It hosts at least one planet, in the temperate zone."),
    ("alpha-cen-a", "71683", "Alpha Centauri A", "G2 V", 5790, None,
     "A near twin of the Sun, in a triple system with Alpha Centauri B and Proxima. It is heading towards us."),
    ("sirius", "32349", "Sirius", "A1 V", 9940, None,
     "The brightest star in the night sky, mostly because it is close. A white dwarf the size of Earth orbits it."),
    ("vega", "91262", "Vega", "A0 V", 9600, None,
     "Once the zero point of the magnitude scale. Earth's wobbling axis will make it the pole star again in about 12,000 years."),
    ("betelgeuse", "27989", "Betelgeuse", "M1-2 Ia-ab", 3600, 10,
     "In the Sun's place, this supergiant would swallow Mars. It should explode long before this slider reaches +2 million years."),
    ("rigel", "24436", "Rigel", "B8 Ia", 12100, 8,
     "Orion's brightest star shines with tens of thousands of Suns. It is only about 8 million years old: no dinosaur ever saw it."),
    ("arcturus", "69673", "Arcturus", "K1.5 III", 4290, None,
     "An old giant slicing through the Galactic disc. It is almost at its closest to us and will fade from view as it leaves."),
    ("aldebaran", "21421", "Aldebaran", "K5 III", 3900, None,
     "It only looks like a member of the Hyades: the cluster lies more than twice as far away."),
    ("antares", "80763", "Antares", "M1.5 Iab", 3660, 15,
     "The heart of Scorpius, a dying supergiant hundreds of times wider than the Sun. Its name means 'rival of Mars'."),
    ("polaris", "11767", "Polaris", "F7 Ib", 6015, None,
     "The pole star, for now. It is also the nearest Cepheid, a pulsating star of the kind used to measure the Universe."),
    ("altair", "97649", "Altair", "A7 V", 7600, None,
     "It spins in about 9 hours, so fast that it bulges at the equator. The Sun takes about 25 days."),
    ("deneb", "102098", "Deneb", "A2 Ia", 8525, 10,
     "One of the most distant bright stars. Its distance is poorly known: estimates run from 1,400 to 2,600 light-years."),
    ("barnard", "87937", "Barnard's Star", "M4 V", 3195, None,
     "The fastest star in our sky crosses a Moon's width every 180 years. It will pass 3.8 light-years from us around AD 11,800."),
]

# id, name, RA [deg], dec [deg], distance [au] on 2026-01-01, speed [km/s], note.
# Treated as leaving the Sun radially, which is accurate enough this far out.
PROBES = [
    ("voyager-1", "Voyager 1", 258.0, 12.3, 169.4, 16.9,
     "The most distant human-made object, launched in 1977. At this speed it would need over 70,000 years to cover the distance to Proxima."),
    ("voyager-2", "Voyager 2", 301.5, -59.3, 141.8, 15.3,
     "Launched in 1977, it is the only spacecraft to have visited Uranus and Neptune. It left the heliosphere in 2018."),
]


def find_member(stars, con, code):
    """Brightest star matching a Bayer code: 'Alp', or 'Pi3' for one component."""
    letter, comp = re.fullmatch(r"([A-Z][a-z]+)(\d?)", code).groups()
    want = f"{letter}-{comp}" if comp else letter
    hits = [i for i, s in enumerate(stars) if s["con"] == con
            and (s["bayer"] == want or (not comp and s["bayer"].startswith(letter + "-")))]
    if not hits:
        raise LookupError(f"{code} {con} is not in the data")
    return min(hits, key=lambda i: stars[i]["mag"])


def r6(values):
    return [round(v, 9) for v in values]


def build_landmarks(stars, source, stats):
    figures = []
    for name, con, edges in CONSTELLATIONS:
        pairs = [e.split("-") for e in edges.split()]
        codes = list(dict.fromkeys(c for p in pairs for c in p))
        index = {c: find_member(stars, con, c) for c in codes}
        figures.append({
            "name": name, "abbr": con, "stars": [index[c] for c in codes],
            "lines": [[index[a], index[b]] for a, b in pairs],
        })
    by_hip = {s["hip"]: i for i, s in enumerate(stars) if s["hip"]}
    sun = next(i for i, s in enumerate(stars) if s["proper"] == "Sol")
    objects = []
    for key, hip, name, spect, teff, age, note in STARS:
        i = by_hip[hip] if hip else sun
        s = stars[i]
        s["temp"] = float(teff)  # measured value instead of the B-V estimate
        objects.append({
            "id": key, "name": name, "kind": "star", "index": i,
            "position": r6(s["pos"]), "velocity": r6(s["vel"]),
            "distanceLy": round(math.hypot(*s["pos"]) * LY_PER_PC, 3),
            "speedKms": round(math.hypot(*s["vel"]) / KMS_TO_PC_MYR, 1),
            "temperature": teff, "spectralType": spect, "ageMyr": age, "note": note,
        })
    for key, name, ra, dec, au, speed, note in PROBES:
        pos, vel = state_vector(math.radians(ra), math.radians(dec), au / AU_PER_PC, 0, 0, speed)
        objects.append({
            "id": key, "name": name, "kind": "probe", "index": -1,
            "position": r6(pos), "velocity": r6(vel),
            "distanceLy": round(au / AU_PER_PC * LY_PER_PC, 6), "speedKms": speed,
            "temperature": None, "spectralType": None, "ageMyr": None, "note": note,
        })
    return {"source": source, "count": len(stars), "stats": stats,
            "constellations": figures, "objects": objects}


# --------------------------------------------------------------------- verify

def verify():
    blob = BIN.read_bytes()
    meta = json.loads(JSON.read_text())
    n = meta["count"]
    data = struct.unpack(f"<{len(blob) // 4}f", blob)
    star = lambda i: data[i * 8:i * 8 + 8]
    checks = []

    def check(label, ok, detail=""):
        checks.append(ok)
        print(f"  {'ok  ' if ok else 'FAIL'} {label} {detail}")

    check("32 bytes per star", len(blob) == n * 32, f"({n} stars, {len(blob) / 1e6:.2f} MB)")
    check("all values finite", all(map(math.isfinite, data)))
    mags = data[3::8]
    check("sorted by absolute magnitude", all(a <= b for a, b in zip(mags, mags[1:])),
          f"({mags[0]:.2f} .. {mags[-1]:.2f})")
    check("temperatures plausible", all(2000 <= t <= 50000 for t in data[7::8]))
    top = max(math.hypot(*data[i + 4:i + 7]) for i in range(0, len(data), 8)) / KMS_TO_PC_MYR
    check("no star above the speed cap", top <= MAX_SPEED_KMS + 0.1, f"({top:.0f} km/s)")

    obj = {o["id"]: o for o in meta["objects"]}
    aligned = all(math.dist(star(o["index"])[:3], o["position"]) < 1e-3
                  and math.dist(star(o["index"])[4:7], o["velocity"]) < 1e-3
                  and star(o["index"])[7] == o["temperature"]
                  for o in obj.values() if o["index"] >= 0)
    check("landmark indices point at the right stars", aligned)
    check("Sun at the origin", star(obj["sun"]["index"])[:3] == (0, 0, 0))

    def close(label, value, want, tol):
        check(label, abs(value - want) <= tol, f"({value:.3f}, expected {want})")

    def separation(a, b):
        dot = sum(x * y for x, y in zip(a, b))
        return math.degrees(math.acos(dot / (math.hypot(*a) * math.hypot(*b))))

    close("Proxima distance [ly]", obj["proxima"]["distanceLy"], 4.246, 0.01)
    close("Betelgeuse-Rigel separation [deg]",
          separation(obj["betelgeuse"]["position"], obj["rigel"]["position"]), 18.6, 0.1)
    uma = next(c for c in meta["constellations"] if c["abbr"] == "UMa")
    # Dipper stars are stored as Alp Bet Gam Del Eps Zet Eta.
    close("Dubhe-Alkaid separation [deg]",
          separation(star(uma["stars"][0])[:3], star(uma["stars"][6])[:3]), 25.7, 0.1)
    # An independent test of units and signs: Barnard's Star's closest approach.
    p, v = obj["barnard"]["position"], obj["barnard"]["velocity"]
    t = -sum(a * b for a, b in zip(p, v)) / sum(b * b for b in v)
    close("Barnard closest approach [kyr from now]", t * 1000, 9.8, 0.3)
    close("Barnard closest approach [ly]",
          math.hypot(*(a + b * t for a, b in zip(p, v))) * LY_PER_PC, 3.75, 0.05)
    a, b = obj["proxima"], obj["alpha-cen-a"]
    check("Proxima stays bound to Alpha Centauri", a["velocity"] == b["velocity"],
          f"({math.dist(a['position'], b['position']) * AU_PER_PC:.0f} au apart)")

    for c in meta["constellations"]:
        ids = set(c["stars"])
        ok = all(0 <= i < n for i in ids) and {i for l in c["lines"] for i in l} == ids
        # Naked-eye check: a wrong index would almost surely hit a faint star.
        faintest = max(star(i)[3] + 5 * math.log10(math.hypot(*star(i)[:3]) / 10) for i in ids)
        check(f"{c['name']} figure", ok and faintest < 5.2,
              f"({len(c['lines'])} lines, faintest star mag {faintest:.2f}, deepest index {max(ids)})")
    if not all(checks):
        sys.exit("verification failed")
    print(f"All {len(checks)} checks passed. Source: {meta['source']}")


# ----------------------------------------------------------------------- main

def write_anchors(stars, meta):
    """Keep the catalogue rows that the landmarks need, for offline builds."""
    used = {i for c in meta["constellations"] for i in c["stars"]}
    used |= {o["index"] for o in meta["objects"] if o["index"] >= 0}
    used |= {i for i, s in enumerate(stars) if s["hip"] == "71681"}  # Alpha Centauri B
    cols = "hip proper ra dec dist pmra pmdec rv mag absmag spect ci bayer con".split()
    with ANCHORS.open("w", newline="") as f:
        w = csv.DictWriter(f, cols, extrasaction="ignore", lineterminator="\n")
        w.writeheader()
        w.writerows(stars[i]["row"] for i in sorted(used))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--offline", action="store_true", help="skip the download, use synthetic stars")
    ap.add_argument("--verify", action="store_true", help="only check the existing files")
    args = ap.parse_args()
    if args.verify:
        return verify()

    stats = {"droppedNoDistance": 0, "noRadialVelocity": 0, "speedCapped": 0}
    source, rows = (None, None) if args.offline else download()
    is_real = rows is not None
    if not is_real:
        print("Using the synthetic population plus the real landmark stars.")
        source = "synthetic"
        with ANCHORS.open(newline="") as f:
            rows = list(csv.DictReader(f))
    stars = [s for s in (make_star(r, stats) for r in rows) if s]
    if not is_real:
        stars += synthetic(SYNTHETIC_COUNT - len(stars))
    stars.sort(key=lambda s: s["absmag"])

    meta = build_landmarks(stars, source, stats)
    if is_real:
        write_anchors(stars, meta)
    BIN.parent.mkdir(exist_ok=True)
    BIN.write_bytes(b"".join(
        struct.pack("<8f", *s["pos"], s["absmag"], *s["vel"], s["temp"]) for s in stars))
    JSON.write_text(json.dumps(meta, indent=1, ensure_ascii=False) + "\n")
    print(f"Wrote {len(stars)} stars. {stats}")
    verify()


if __name__ == "__main__":
    main()
