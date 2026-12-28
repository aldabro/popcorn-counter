"""Cut individual pops out of the recordings in data/raw.

Writes data/pops.npz: 16 kHz clips, each with the position of its attack.
"""
import subprocess

import numpy as np
from scipy.ndimage import maximum_filter1d, percentile_filter
from scipy.signal import butter, istft, sosfiltfilt, stft

from common import BUILD, RAW, ROOT, SR

# start/end: part of the recording that contains popping
SOURCES = {
    "pot": dict(match="Popcorn Topf*", start=55.0, end=88.8),
    "microwave": dict(match="WhatsApp Audio*", start=35.0, end=325.0),
}
PRE = int(0.012 * SR)
MS = SR // 1000


def load(match):
    path = next(RAW.glob(match))
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
        capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).copy()


def envelope(x):
    """Level above 1 kHz in dB, one value per millisecond."""
    h = sosfiltfilt(butter(4, 1000, "hp", fs=SR, output="sos"), x)
    return 10 * np.log10(np.convolve(h**2, np.ones(32) / 32, "same")[::MS] + 1e-12)


def background(e):
    f = percentile_filter(e[::20], 15, size=100).repeat(20)
    return np.pad(f, (0, max(0, len(e) - len(f))), "edge")[: len(e)]


def find_pops(x, start, end, snr=11.0):
    """Reference pop times in ms: sharp rises that are not just bounces."""
    e = envelope(x)
    floor = background(e)
    peaks = np.flatnonzero((e == maximum_filter1d(e, 17)) & (e > floor + snr))
    out = []
    for i in peaks:
        if not start * 1000 <= i <= end * 1000:
            continue
        if e[i] - e[max(0, i - 15) : i].min() < 8:
            continue  # not a sharp rise
        if out and i - out[-1] < 35:  # same pop: keep the stronger hit
            if e[i] > e[out[-1]] + 3:
                out[-1] = i
            continue
        recent = [e[j] for j in out if i - j < 300]
        if recent and e[i] < max(recent) - 16:
            continue  # popcorn bouncing off the lid
        out.append(i)
    return np.array(out), e, floor


def find_unsure(e, floor, pops, start, end):
    """Hits that could be a faint pop or a bounce: left out of training."""
    out = []
    for i in np.flatnonzero((e == maximum_filter1d(e, 13)) & (e > floor + 9)):
        if not start * 1000 <= i <= end * 1000 or np.abs(pops - i).min() < 20:
            continue
        near = e[pops[(pops < i) & (pops > i - 300)]]
        if e[i] - e[max(0, i - 15) : i].min() >= 6 and (len(near) == 0 or e[i] > near.max() - 22):
            out.append(i)
    return np.array(out)


def denoise(x, noise):
    """Spectral gate, using a stretch of the recording without pops."""
    kw = dict(fs=SR, nperseg=256, noverlap=192)
    _, _, X = stft(x, **kw)
    _, _, N = stft(noise, **kw)
    n = np.sqrt((np.abs(N) ** 2).mean(1, keepdims=True))
    gain = np.clip(1 - 2.0 * n / (np.abs(X) + 1e-9), 0.03, 1)
    return istft(X * gain, **kw)[1][: len(x)].astype(np.float32)


def main():
    clips, attack, source, times = [], [], [], []
    for name, s in SOURCES.items():
        x = load(s["match"])
        pops, e, floor = find_pops(x, s["start"], s["end"])
        quiet = x[int((s["start"] - 14) * SR) : int((s["start"] - 4) * SR)]
        clean = denoise(x, quiet)
        kept = 0
        for k, i in enumerate(pops):
            nxt = pops[k + 1] if k + 1 < len(pops) else i + 400
            if k and i - pops[k - 1] < 45:
                continue
            if e[i] - floor[i] < 12 or e[i] - e[max(0, i - 25) : max(1, i - 8)].max() < 10:
                continue  # drowned by the tail of the previous pop
            length = min(350, nxt - i - 8)
            if length < 55:
                continue
            a = i * MS - PRE
            c = clean[a : i * MS + length * MS].copy()
            c[: 4 * MS] *= np.linspace(0, 1, 4 * MS)
            fade = min(len(c) // 2, 40 * MS)
            c[-fade:] *= np.cos(np.linspace(0, np.pi / 2, fade)) ** 2
            c /= np.sqrt((c[PRE - 4 * MS : PRE + 12 * MS] ** 2).mean()) + 1e-9
            clips.append(c)
            attack.append(PRE)
            source.append(name)
            times.append(i / 1000)
            kept += 1
        np.save(BUILD / f"{name}.npy", x)
        np.save(BUILD / f"{name}_reference.npy", pops / 1000)
        unsure = find_unsure(e, floor, pops, s["start"], s["end"])
        np.save(BUILD / f"{name}_unsure.npy", unsure / 1000)
        print(f"{name}: {len(pops)} pops found, {len(unsure)} unsure, {kept} clean enough to use as samples")
    joined = np.concatenate(clips)
    np.savez_compressed(ROOT / "data" / "pops.npz", audio=np.round(joined / np.abs(joined).max() * 32767).astype(np.int16),
                        length=[len(c) for c in clips], attack=attack, source=source, time=times)


if __name__ == "__main__":
    BUILD.mkdir(parents=True, exist_ok=True)
    main()
