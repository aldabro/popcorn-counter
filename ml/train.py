"""Train the pop detector on freshly mixed scenes.

python ml/train.py --pops pot microwave --out final
"""
import argparse
import time
from multiprocessing import Pool

import numpy as np
import torch

from common import BUILD, MERGE_S, FPS, features, pick_peaks
from model import PopNet
from synth import Bank, scene, targets

_bank = None


def _init(split, pops):
    global _bank
    _bank = Bank(split, pops)


def _make(seeds):
    xs, ps = [], []
    for s in seeds:
        x, p = scene(_bank, np.random.default_rng(s))
        xs.append(x)
        ps.append(p)
    f = features(np.stack(xs))
    yw = [targets(p, f.shape[1]) for p in ps]
    return f.astype(np.float16), np.stack([a for a, _ in yw]), np.stack([b for _, b in yw])


def make_set(pool, first, count, chunk=32):
    parts = pool.map(_make, [range(s, min(s + chunk, first + count)) for s in range(first, first + count, chunk)], chunksize=1)
    return [torch.from_numpy(np.concatenate(p)) for p in zip(*parts)]


def match(pred, truth, tol):
    """One-to-one matches between two sorted lists."""
    i = j = hits = 0
    while i < len(pred) and j < len(truth):
        if abs(pred[i] - truth[j]) <= tol:
            hits, i, j = hits + 1, i + 1, j + 1
        elif pred[i] < truth[j]:
            i += 1
        else:
            j += 1
    return hits


@torch.no_grad()
def validate(net, data):
    net.eval()
    x, y, w = data
    p = torch.cat([torch.sigmoid(net(b.float())) for b in x.split(64)]).numpy()
    best = None
    for th in (0.3, 0.4, 0.5, 0.6, 0.7, 0.8):
        hit = n_pred = n_true = 0
        for q, yy, ww in zip(p, y.numpy(), w.numpy()):
            pred = pick_peaks(q, th)
            pred = pred[ww[pred] > 0] if len(pred) else pred
            on = np.flatnonzero((yy[1:-1] > 0) & (yy[:-2] > 0) & (yy[2:] > 0)) + 1
            hit += match(pred, on, 4)
            n_pred += len(pred)
            n_true += len(on)
        f1 = 2 * hit / max(1, n_pred + n_true)
        if best is None or f1 > best[0]:
            best = (f1, th, hit / max(1, n_true), hit / max(1, n_pred))
    return best


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--pops", nargs="+", default=["pot", "microwave"])
    a.add_argument("--out", default="final")
    a.add_argument("--rounds", type=int, default=8, help="each round trains on newly mixed scenes")
    a.add_argument("--epochs", type=int, default=2, help="passes over each round's scenes")
    a.add_argument("--scenes", type=int, default=6000)
    a.add_argument("--workers", type=int, default=4)
    a.add_argument("--threads", type=int, default=4)
    a.add_argument("--seed", type=int, default=0)
    o = a.parse_args()
    torch.set_num_threads(o.threads)
    torch.manual_seed(o.seed)
    net = PopNet()
    print(sum(p.numel() for p in net.parameters()), "parameters")
    with Pool(o.workers, _init, ("val", o.pops)) as pool:
        val = make_set(pool, 10**9, 1200)
    opt = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=1e-3)
    steps = o.rounds * o.epochs * (o.scenes // 32)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, 4e-3, total_steps=steps + 1, pct_start=0.15)
    best = 0
    with Pool(o.workers, _init, ("train", o.pops)) as pool:
        for r in range(o.rounds):
            t0 = time.time()
            x, y, w = make_set(pool, o.seed * 10**7 + r * o.scenes, o.scenes)
            t1 = time.time()
            net.train()
            total = 0
            for _ in range(o.epochs):
                order = torch.randperm(len(x))
                for i in range(0, len(x) - 31, 32):
                    b = order[i : i + 32]
                    z = net(x[b].float())
                    loss = torch.nn.functional.binary_cross_entropy_with_logits(
                        z, y[b], weight=w[b] * (1 + 3 * y[b]), reduction="sum") / w[b].sum()
                    opt.zero_grad()
                    loss.backward()
                    torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
                    opt.step()
                    sched.step()
                    total += loss.item()
            f1, th, rec, prec = validate(net, val)
            print(f"{o.out} round {r + 1}/{o.rounds}: loss {total / (o.epochs * (len(x) // 32)):.4f}  F1 {f1:.3f} "
                  f"(recall {rec:.3f}, precision {prec:.3f} at {th})  mix {t1 - t0:.0f}s train {time.time() - t1:.0f}s", flush=True)
            if f1 >= best:
                best = f1
                torch.save({"state": net.state_dict(), "threshold": th, "f1": f1, "pops": o.pops}, BUILD / f"{o.out}.pt")


if __name__ == "__main__":
    main()
