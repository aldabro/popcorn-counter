"""Pick clean pops for the demo batch: model/demo-pops.wav, one pop per 0.36 s slot."""
import numpy as np
from scipy.io import wavfile

from common import ROOT, SR
from synth import Bank

SLOT = int(0.36 * SR)
pops = [c for c, _ in Bank("test", ["pot"]).pops["pot"] if len(c) > 0.15 * SR]
picks = [pops[i] for i in np.linspace(0, len(pops) - 1, 14).astype(int)]
out = np.zeros((len(picks), SLOT), np.float32)
for row, c in zip(out, picks):
    c = c[:SLOT] / np.abs(c).max() * 0.9
    row[: len(c)] = c
wavfile.write(ROOT / "model" / "demo-pops.wav", SR, (out.ravel() * 32767).astype(np.int16))
print(len(picks), "demo pops")
