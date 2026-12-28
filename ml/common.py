"""Settings and audio features shared by every script.

js/detector.js implements the same features. If you change anything here,
retrain, export, and run `node tests/parity.mjs`.
"""
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
EXTERNAL = ROOT / "data" / "external"
BUILD = ROOT / "data" / "build"

SR = 16000
WIN = 256  # 16 ms analysis window
HOP = 80  # 5 ms between frames
NFFT = 512
MELS = 40
FMIN, FMAX = 100.0, 7600.0
FPS = SR / HOP
EPS = 1e-9
# Per-band background tracker: follows drops fast and rises slowly
FLOOR_UP, FLOOR_DOWN = 0.003, 0.02
FEATURE_SCALE = 3.0
FEATURE_CLIP = 4.0
MERGE_S = 0.035  # hits closer together than this count as one pop

WINDOW = np.hanning(WIN + 1)[:WIN]
WINDOW = (WINDOW / WINDOW.sum()).astype(np.float32)


def mel_filters() -> np.ndarray:
    """Triangular mel filters, [mel, fft bin]."""
    to_mel = lambda f: 2595 * np.log10(1 + f / 700)
    to_hz = lambda m: 700 * (10 ** (m / 2595) - 1)
    edges = to_hz(np.linspace(to_mel(FMIN), to_mel(FMAX), MELS + 2))
    f = np.arange(NFFT // 2 + 1) * SR / NFFT
    lo, mid, hi = edges[:-2, None], edges[1:-1, None], edges[2:, None]
    return np.maximum(0, np.minimum((f - lo) / (mid - lo), (hi - f) / (hi - mid))).astype(np.float32)


FILTERS = mel_filters()


def log_mel(x: np.ndarray) -> np.ndarray:
    """[..., samples] -> [..., frames, MELS], natural log of band power."""
    frames = np.lib.stride_tricks.sliding_window_view(x, WIN, axis=-1)[..., ::HOP, :]
    spec = np.fft.rfft(frames * WINDOW, NFFT, axis=-1)
    power = (spec.real**2 + spec.imag**2).astype(np.float32)
    return np.log(power @ FILTERS.T + EPS)


def normalise(lm: np.ndarray) -> np.ndarray:
    """Subtract the running background level of each band (causal)."""
    out = np.empty_like(lm)
    floor = lm[..., 0, :].copy()
    for i in range(lm.shape[-2]):
        v = lm[..., i, :]
        warm = 1.0 / (i + 1) if i < 60 else 0.0  # settle quickly at the start
        rate = np.where(v > floor, max(FLOOR_UP, warm), max(FLOOR_DOWN, warm))
        floor = floor + rate * (v - floor)
        out[..., i, :] = v - floor
    return np.clip(out / FEATURE_SCALE, -FEATURE_CLIP, FEATURE_CLIP)


def features(x: np.ndarray) -> np.ndarray:
    return normalise(log_mel(x)).astype(np.float32)


def frame_of(t: float) -> int:
    """Index of the frame centred closest to time t (seconds)."""
    return int(round((t * SR - WIN / 2) / HOP))


def time_of(frame) -> float:
    return (np.asarray(frame) * HOP + WIN / 2) / SR


def to_sr(x: np.ndarray, sr: int) -> np.ndarray:
    if x.dtype.kind == "i":
        x = x.astype(np.float32) / np.iinfo(x.dtype).max
    if x.ndim > 1:
        x = x.mean(1)
    if sr != SR:
        g = np.gcd(sr, SR)
        x = resample_poly(x, SR // g, sr // g)
    return x.astype(np.float32)


def pick_peaks(p: np.ndarray, threshold: float, min_gap: float = MERGE_S) -> np.ndarray:
    """Frames where the score has a local maximum above the threshold."""
    gap = int(round(min_gap * FPS))
    last, out = -(10**9), []
    for i in np.flatnonzero(p >= threshold):
        if p[i] < p[max(0, i - 2) : i + 3].max() or i - last < gap:
            continue
        out.append(i)
        last = i
    return np.array(out, dtype=int)
