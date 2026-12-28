"""Write a test scene and the Python network's scores for tests/parity.mjs."""
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ml"))
from common import BUILD, features
from model import PopNet
from synth import Bank, scene

name = sys.argv[1] if len(sys.argv) > 1 else "final"
bank = Bank("test")
x = np.concatenate([scene(bank, np.random.default_rng(s))[0] for s in range(6)])
net = PopNet()
net.load_state_dict(torch.load(BUILD / f"{name}.pt", weights_only=True)["state"])
net.eval()
with torch.no_grad():
    p = torch.sigmoid(net(torch.from_numpy(features(x))[None]))[0].numpy()
x.tofile(BUILD / "parity-audio.f32")
p.astype(np.float32).tofile(BUILD / "parity-scores.f32")
