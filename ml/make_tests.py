"""Build one-minute test scenes from sounds that were never used in training.

Writes data/build/tests/*.f32 (48 kHz float) and index.json with the true pop times.
"""
import json
import sys
from multiprocessing import Pool

import numpy as np
from scipy.signal import resample_poly

from common import BUILD, MERGE_S, SR
from synth import Bank, add_pops, db, loop, loud

OUT = BUILD / "tests"
SECONDS = 60
# name: (steady background classes, their level, foreground classes, their level, share of time)
SCENES = {
    "quiet": ([], -70, [], 0, 0),
    "hood and burner": (["stove-fan", "stove-burner"], -38, [], 0, 0),
    "microwave": (["microwave"], -38, [], 0, 0),
    "frying, boiling": (["frying-pan", "boiling-water"], -36, [], 0, 0),
    "talking": (["stove-burner"], -50, ["speech"], -26, 0.9),
    "loud talking": (["stove-burner"], -50, ["speech"], -16, 0.9),
    "water tap": (["fridge"], -55, ["water-flowing"], -28, 0.7),
    "dishes, cutlery": (["stove-burner"], -50, ["cutlery", "plates", "clean-dishes"], -24, 0.6),
    "chopping, drawers": (["stove-burner"], -50, ["chopping", "drawer", "cupboard"], -24, 0.6),
    "everything": (["stove-fan"], -42, ["speech", "speech", "cutlery", "plates", "drawer", "water-flowing"], -24, 0.9),
}


def batch(rng, n):
    """Pop times of a small batch: slow start, busy middle, slow end."""
    t = 27 + rng.standard_normal(n) * np.where(rng.random(n) < 0.45, 7, 11)
    t = np.sort(t[(t > 2) & (t < SECONDS - 2)])
    return t[np.insert(np.diff(t) > MERGE_S, 0, True)]


def build(job):
    name, source, k = job
    rng = np.random.default_rng([sum(map(ord, name + str(source))), k])
    bank = Bank("test", [source] if source else ["pot"])
    bed, bed_db, front, front_db, share = SCENES[name]
    n = SECONDS * SR
    x = rng.standard_normal(n) * db(-75)
    for c in bed:
        y = bank.clip(rng, c)
        x += loop(y / loud(y), n, rng) * db(bed_db)
    at = 0.0
    while front and at < SECONDS:
        y = bank.clip(rng, front[rng.integers(len(front))])
        y = y / loud(y) * db(front_db + rng.normal(0, 3))
        s = int(at * SR)
        x[s : s + len(y)] += y[: n - s]
        at += len(y) / SR
        at += rng.exponential(len(y) / SR * (1 - share) / share)
    pops = []
    if source:
        pops = add_pops(x, bank, rng, batch(rng, 130), -20, 5, vary=False)
    x = np.clip(x, -1, 1)
    file = f"{name.replace(', ', '-').replace(' ', '-')}_{source or 'none'}_{k}.f32"
    resample_poly(x, 3, 1).astype(np.float32).tofile(OUT / file)
    return dict(file=file, scene=name, pops=source, seconds=SECONDS,
                times=[round(t, 4) for t, _ in pops], audible=[bool(a) for _, a in pops])


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    jobs = [(s, p, k) for s in SCENES for p in ("pot", "microwave", None) for k in range(3 if p else 5)]
    with Pool(5) as pool:
        index = pool.map(build, jobs, chunksize=2)
    (OUT / "index.json").write_text(json.dumps(index))
    print(len(index), "scenes,", sum(len(i["times"]) for i in index), "pops")
