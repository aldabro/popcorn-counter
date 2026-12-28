"""Mix pops, kitchen noise and speech into labelled scenes."""
import json

import numpy as np
from scipy.signal import butter, fftconvolve, lfilter, resample_poly, sosfilt

from common import BUILD, FPS, MERGE_S, ROOT, SR, frame_of

STEADY = ["stove-fan", "stove-burner", "microwave", "fridge", "boiling-water", "frying-pan", "water-flowing",
          "dishwasher", "esc_vacuum_cleaner", "esc_washing_machine", "esc_rain", "esc_wind", "esc_engine"]
SHARP = ["cutlery", "plates", "clean-dishes", "chopping", "drawer", "cupboard", "peel", "eat", "book", "sweep",
         "esc_mouse_click", "esc_keyboard_typing", "esc_door_wood_knock", "esc_can_opening", "esc_clapping",
         "esc_glass_breaking", "esc_footsteps", "esc_clock_tick", "esc_water_drops", "esc_pouring_water"]
HP = butter(2, 1000, "hp", fs=SR, output="sos")
db = lambda v: 10.0 ** (v / 20)


class Bank:
    def __init__(self, split, pops=("pot", "microwave")):
        self.audio = np.load(BUILD / f"noise_{split}.npy", mmap_mode="r")
        self.by_class = {}
        for cls, start, n in json.loads((BUILD / f"noise_{split}.json").read_text()):
            self.by_class.setdefault(cls, []).append((start, n))
        self.classes = list(self.by_class)
        self.steady = [c for c in STEADY if c in self.by_class]
        self.sharp = [c for c in SHARP if c in self.by_class]
        d = np.load(ROOT / "data" / "pops.npz")
        ends = np.cumsum(d["length"])
        audio = d["audio"].astype(np.float32) / 32767
        self.real = {n: tuple(np.load(BUILD / f"{n}{k}.npy") for k in ("", "_reference", "_unsure")) for n in pops}
        self.pops = {}
        for e, n, a, s in zip(ends, d["length"], d["attack"], d["source"]):
            if s in pops:
                c = audio[e - n : e]
                self.pops.setdefault(str(s), []).append((c / (np.sqrt((c[a - 64 : a + 192] ** 2).mean()) + 1e-9), int(a)))

    def clip(self, rng, cls):
        start, n = self.by_class[cls][rng.integers(len(self.by_class[cls]))]
        return np.array(self.audio[start : start + n])


def loud(x):
    """Level of the loud parts: 95th percentile of the 16 ms RMS."""
    n = len(x) // 256
    if n == 0:
        return 1e-6
    return float(np.sqrt(np.percentile((x[: n * 256].reshape(n, 256) ** 2).mean(1), 95)) + 1e-6)


def loop(x, n, rng):
    """Extend a clip to n samples with crossfades."""
    f = min(1600, len(x) // 4)
    ramp = np.sin(np.linspace(0, np.pi / 2, f)) ** 2
    out = np.zeros(n + len(x))
    pos = -int(rng.integers(0, max(1, len(x) - f)))
    while pos < n:
        y = x.copy()
        y[:f] *= ramp
        y[-f:] *= ramp[::-1]
        a = max(0, -pos)
        out[pos + a : pos + len(y)] += y[a:]
        pos += len(y) - f
    return out[:n]


def equalise(x, rng, amount=6.0):
    """Random tilt plus a resonance: another microphone, pot or room."""
    c = 0.9 ** rng.uniform(1, 8)
    low = lfilter([1 - c], [1, -c], x)
    y = low * db(rng.uniform(-amount, amount)) + (x - low) * db(rng.uniform(-amount, amount))
    f, q, g = np.exp(rng.uniform(np.log(300), np.log(6000))), rng.uniform(0.7, 3), db(rng.uniform(-amount, amount))
    w = 2 * np.pi * f / SR
    a = np.sin(w) / (2 * q)
    b0, b1, b2, a0, a2 = 1 + a * g, -2 * np.cos(w), 1 - a * g, 1 + a / g, 1 - a / g
    return lfilter([b0 / a0, b1 / a0, b2 / a0], [1, b1 / a0, a2 / a0], y)


def recolour(x, rng, amount=12.0):
    """Random smooth frequency response: a very different pot, bag or phone."""
    f = np.fft.rfftfreq(len(x), 1 / SR)
    points = np.log(np.geomspace(100, SR / 2, 7))
    gains = rng.uniform(-amount, amount, 7)
    return np.fft.irfft(np.fft.rfft(x) * db(np.interp(np.log(np.maximum(f, 1)), points, gains)), len(x))


def smear(rng):
    """Short diffuse impulse response that softens the attack."""
    n = int(SR * rng.uniform(0.001, 0.012))
    h = rng.standard_normal(n) * np.exp(-3 * np.arange(n) / n)
    return h / (np.sqrt((h**2).sum()) + 1e-9)


def synthetic_style(rng):
    """Parameters shared by the synthetic pops of one batch."""
    return dict(attack=np.exp(rng.uniform(np.log(0.0003), np.log(0.008))), decay=np.exp(rng.uniform(np.log(0.005), np.log(0.03))),
                tail=np.exp(rng.uniform(np.log(0.03), np.log(0.12))), tail_db=rng.uniform(-32, -10), early=rng.uniform(0, 0.4))


def synthetic_pop(rng, style):
    """A noise burst with a sharp attack and a two-stage decay."""
    v = lambda x: x * np.exp(rng.normal(0, 0.25))
    a, n = int(0.03 * SR), int(0.33 * SR)
    t = (np.arange(n) - a) / SR
    env = np.exp(-np.maximum(t, 0) / v(style["decay"])) + db(style["tail_db"]) * np.exp(-np.maximum(t, 0) / v(style["tail"]))
    env *= np.clip(1 + t / v(style["attack"]), 0, 1)
    if rng.random() < style["early"]:  # weaker first crack just before the main one
        t2 = t + rng.uniform(0.008, 0.022)
        env += db(rng.uniform(-18, -6)) * np.exp(-np.maximum(t2, 0) / 0.006) * (t2 > 0)
    return rng.standard_normal(n) * env, a


def room(rng):
    n = int(SR * rng.uniform(0.05, 0.4))
    h = rng.standard_normal(n) * np.exp(-6.9 * np.arange(n) / n) * db(rng.uniform(-32, -16))
    h[0] = 1
    return h


def coloured(n, rng):
    f = np.fft.rfftfreq(n, 1 / SR)
    spec = np.fft.rfft(rng.standard_normal(n)) / np.maximum(f, 40) ** rng.uniform(0, 1.3)
    x = np.fft.irfft(spec, n)
    return x / (x.std() + 1e-12)


def pop_times(rng, seconds, rate, start=0.3):
    t, out = start, []
    while True:
        t += rng.exponential(1 / rate)
        if t > seconds - 0.4:
            return out
        if not out or t - out[-1] > MERGE_S:
            out.append(t)


def add_pops(mix, bank, rng, times, level, spread=5.0, vary=True, bounces=0.4):
    """Add pops to mix in place. Returns [(time, audible)]."""
    kind = list(bank.pops)[rng.integers(len(bank.pops))]
    bankp = bank.pops[kind]
    h = room(rng) if vary and rng.random() < 0.4 else None
    batch_eq = rng.integers(1 << 31)
    style = synthetic_style(rng) if vary and rng.random() < 0.3 else None
    soft = smear(rng) if vary and style is None and rng.random() < 0.35 else None
    pitch = np.exp(rng.uniform(np.log(0.65), np.log(1.5)))
    background = sosfilt(HP, mix)
    placed = []
    for t in times:
        c, a = bankp[rng.integers(len(bankp))]
        if vary:
            if style is not None:
                c, a = synthetic_pop(rng, style)
            else:
                up = int(100 * pitch * rng.uniform(0.88, 1.14))
                c, a = resample_poly(c, up, 100), a * up // 100
            if soft is not None:
                c = fftconvolve(c, soft)
            c = recolour(c, np.random.default_rng(batch_eq))
            c = equalise(c, rng, 4)
            if rng.random() < 0.3:  # drier or shorter tail
                c = c * np.exp(-np.maximum(0, np.arange(len(c)) - a) / (SR * rng.uniform(0.02, 0.15)))
            c = c / (np.sqrt((c[max(0, a - 64) : a + 192] ** 2).mean()) + 1e-9)
        if h is not None:
            c = fftconvolve(c, h)
        g = db(level + np.clip(rng.normal(0, spread), -2.2 * spread, 2.2 * spread))
        s = int(t * SR) - a
        if s < 0:
            continue
        c = c[: len(mix) - s] * g
        mix[s : s + len(c)] += c
        placed.append((t, s, c, a))
        if rng.random() < bounces:
            for _ in range(rng.integers(1, 4)):
                b, ba = bankp[rng.integers(len(bankp))]
                b = b[: int(SR * rng.uniform(0.015, 0.05))] * g * db(rng.uniform(-34, -19))
                b = b * np.linspace(1, 0, len(b))
                q = int((t + rng.uniform(0.06, 0.35)) * SR)
                b = b[: max(0, len(mix) - q)]
                mix[q : q + len(b)] += b
    # A pop is audible if its attack stands out from everything else there
    total = background + sum_hp(placed, len(mix))
    out = []
    for t, s, c, a in placed:
        i, j = s + max(0, a - 48), min(len(mix), s + a + 160)
        own = sosfilt(HP, c)[i - s : j - s]
        rest = total[i:j][: len(own)] - own
        out.append((t, (own**2).mean() > (rest**2).mean() * 1.0))
    return out


def sum_hp(placed, n):
    y = np.zeros(n)
    for _, s, c, _ in placed:
        y[s : s + len(c)] += c
    return sosfilt(HP, y)


def add_real(mix, bank, rng, level):
    """Add an untouched stretch of a real recording. Returns [(time, audible or unsure)]."""
    names = list(bank.real)
    x, sure, unsure = bank.real[names[rng.integers(len(names))]]
    seconds = len(mix) / SR
    start = rng.uniform(sure[0] - 1, sure[-1] - seconds + 0.5)
    s = int(start * SR)
    c = x[s : s + len(mix)]
    c = recolour(c, rng, 8)
    c = equalise(c / loud(c), rng) * db(level)
    noise, own = sosfilt(HP, mix), sosfilt(HP, c)
    mix += c
    out = [(t - start, False) for t in unsure if 0 < t - start < seconds]
    for t in sure - start:
        i = int(t * SR)
        if 0 < t < seconds:
            a, b = max(0, i - 48), i + 160
            out.append((t, (own[a:b] ** 2).mean() > (noise[a:b] ** 2).mean()))
    return out


def scene(bank, rng, seconds=4.0):
    """One random training scene: audio, targets and per-frame loss weights."""
    n = int(seconds * SR)
    # Steady background
    r = rng.random()
    if r < 0.3:
        bed = coloured(n, rng)
    elif r < 0.85:
        bed = loop(bank.clip(rng, bank.steady[rng.integers(len(bank.steady))]), n, rng)
    else:
        bed = loop(bank.clip(rng, bank.classes[rng.integers(len(bank.classes))]), n, rng)
    bed_db = rng.uniform(-75, -28)
    mix = equalise(bed / loud(bed), rng) * db(bed_db)
    mix += rng.standard_normal(n) * db(rng.uniform(-95, -70))
    # Things happening in the kitchen
    top = bed_db
    if rng.random() < 0.7:
        for _ in range(rng.integers(1, 4)):
            u = rng.random()
            if u < 0.35:
                cls = "speech"
            elif u < 0.8:
                cls = bank.sharp[rng.integers(len(bank.sharp))]
            else:
                cls = bank.classes[rng.integers(len(bank.classes))]
            c = bank.clip(rng, cls)
            if len(c) > n:
                k = rng.integers(0, len(c) - n)
                c = c[k : k + n]
            c = equalise(c / loud(c), rng)
            if rng.random() < 0.3:
                c = fftconvolve(c, room(rng))[: len(c)]
            lv = rng.uniform(-50, -10)
            top = max(top, lv)
            s = int(rng.integers(-len(c) // 2, n - len(c) // 2))
            a, b = max(0, s), min(n, s + len(c))
            mix[a:b] += c[a - s : b - s] * db(lv)
    pops = []
    if rng.random() < 0.6:
        rate = np.exp(rng.uniform(np.log(0.3), np.log(14)))
        level = np.clip(bed_db + rng.uniform(8, 50), -50, -4)
        if rng.random() < 0.5:
            level = np.clip(top + rng.uniform(-6, 25), -50, -4)
        if rng.random() < 0.35:
            pops = add_real(mix, bank, rng, level + 3)
        else:
            pops = add_pops(mix, bank, rng, pop_times(rng, seconds, rate, 0.1), level, rng.uniform(2, 7))
    # Phone microphone: low-pass, gain, clipping
    if rng.random() < 0.15:
        mix = sosfilt(butter(4, rng.uniform(3500, 7500), "lp", fs=SR, output="sos"), mix)
    mix = mix * db(rng.uniform(-25, 10))
    if rng.random() < 0.3:
        mix = np.tanh(mix)
    return np.clip(mix, -1, 1).astype(np.float32), pops


def targets(pops, frames):
    y = np.zeros(frames, np.float32)
    w = np.ones(frames, np.float32)
    for t, audible in pops:
        f = frame_of(t)
        if not audible:
            w[max(0, f - 5) : f + 6] = 0
    for t, audible in pops:
        f = frame_of(t)
        if audible and 0 <= f < frames:
            w[max(0, f - 3) : f + 4] = 0
            for k in (-1, 0, 1):
                if 0 <= f + k < frames:
                    y[f + k], w[f + k] = 1, 1
    w[: int(0.15 * FPS)] = 0
    return y, w
