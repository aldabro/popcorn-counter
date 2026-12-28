"""Export a trained network to model/pop-model.json for the browser.

Batch norm is folded into the convolutions. Weights are 16-bit integers with
one scale per tensor, base64 encoded.
"""
import base64
import json
import sys

import numpy as np
import torch

import common as c
from model import DILATIONS, LOOKAHEAD, PopNet
from common import BUILD, ROOT


def fold(conv, bn):
    shape = [-1] + [1] * (conv.weight.dim() - 1)
    g = bn.weight / torch.sqrt(bn.running_var + bn.eps)
    bias = conv.bias if conv.bias is not None else 0
    return conv.weight * g.view(shape), (bias - bn.running_mean) * g + bn.bias


def pack(t):
    a = t.detach().numpy().astype(np.float64).ravel()
    scale = float(np.abs(a).max() / 32767) or 1.0
    q = np.round(a / scale).astype("<i2")
    return {"shape": list(t.shape), "scale": scale, "data": base64.b64encode(q.tobytes()).decode()}


# Stricter than the best validation score suggests: a false pop is worse than a missed one
THRESHOLD = 0.85


def export(name, out):
    ck = torch.load(BUILD / f"{name}.pt", weights_only=True)
    net = PopNet()
    net.load_state_dict(ck["state"])
    net.eval()
    layers = {}
    for key in ("c1", "c2", "mix"):
        layers[f"{key}.w"], layers[f"{key}.b"] = fold(*getattr(net, key))
    for i, (depth, point) in enumerate(net.blocks):
        layers[f"d{i}.w"], layers[f"d{i}.b"] = depth.weight, depth.bias
        layers[f"p{i}.w"], layers[f"p{i}.b"] = fold(*point)
    layers["out.w"], layers["out.b"] = net.out.weight, net.out.bias
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        "sampleRate": c.SR, "window": c.WIN, "hop": c.HOP, "fft": c.NFFT, "mels": c.MELS, "fmin": c.FMIN, "fmax": c.FMAX,
        "eps": c.EPS, "floorUp": c.FLOOR_UP, "floorDown": c.FLOOR_DOWN, "scale": c.FEATURE_SCALE, "clip": c.FEATURE_CLIP,
        "minGap": c.MERGE_S, "lookahead": LOOKAHEAD, "dilations": DILATIONS, "threshold": THRESHOLD,
        "layers": {k: pack(v) for k, v in layers.items()},
    }))
    print(out, out.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    name = sys.argv[1] if len(sys.argv) > 1 else "final"
    export(name, ROOT / "model" / "pop-model.json" if name == "final" else BUILD / f"{name}.json")
