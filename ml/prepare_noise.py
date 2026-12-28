"""Convert the noise and speech datasets into one 16 kHz file per split.

Reads the archives in data/external directly (nothing is unpacked).
Recordings are split by their original source, so test sounds are never
part of training. Run with `python -I`, since it reads downloaded files.
"""
import csv
import io
import json
import subprocess
import sys
import tarfile
import zipfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np
from scipy.io import wavfile

from common import BUILD, EXTERNAL, SR, to_sr

# Physically the same kind of sound as popcorn, and unlikely in a kitchen
SKIP = {"crackling_fire", "fireworks"}
GERMAN = [
    "Kannst du mir bitte mal das Salz geben?", "Wie lange dauert das Popcorn noch?",
    "Pass auf, dass nichts anbrennt!", "Heute Abend schauen wir zusammen einen Film.",
    "Ich habe die Getränke schon ins Wohnzimmer gebracht.", "Peter packt pausenlos Pakete.",
    "Hast du den Deckel auf den Topf gesetzt?", "Das klingt ja schon richtig gut.",
    "Morgen müssen wir noch einkaufen gehen.", "Katrin kocht Kaffee und Kakao in der Küche.",
    "Mach bitte die Tür zu, es zieht.", "Wer möchte süßes und wer salziges Popcorn?",
]


def trim(x):
    """Drop digital silence at both ends."""
    on = np.flatnonzero(np.abs(x) > 1e-4)
    return x[on[0] : on[-1] + 1] if len(on) > SR // 4 else None


def read_wav(data):
    sr, x = wavfile.read(io.BytesIO(data))
    return trim(to_sr(x, sr))


def zipped(path, wanted):
    """wanted: {file name: (split, class)}"""
    with zipfile.ZipFile(path) as z:
        jobs = [(wanted[Path(n).name], z.read(n)) for n in z.namelist() if Path(n).name in wanted]
    with ThreadPoolExecutor(6) as pool:
        for (key, _), x in zip(jobs, pool.map(lambda j: read_wav(j[1]), jobs)):
            if x is not None:
                yield key, x


def table(path, suffix):
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if n.endswith(suffix))
        return list(csv.DictReader(io.TextIOWrapper(z.open(name), "utf-8")))


def split_of(fold, last):
    return "test" if fold == last else "val" if fold == last - 1 else "train"


def kitchen20():
    path = EXTERNAL / "kitchen20" / "k.zip"
    rows = table(path, "/kitchen20.csv")
    # by uploader, so one person's kitchen is only ever in one split
    users = sorted({r["usr_id"] for r in rows})
    order = np.random.default_rng(1).permutation(len(users))
    split = {users[u]: "test" if k % 5 == 0 else "val" if k % 10 == 1 else "train" for k, u in enumerate(order)}
    yield from zipped(path, {Path(r["path"]).name: (split[r["usr_id"]], r["category"]) for r in rows})


def esc50():
    path = EXTERNAL / "esc50" / "e.zip"
    rows = [r for r in table(path, "/esc50.csv") if r["category"] not in SKIP]
    yield from zipped(path, {r["filename"]: (split_of(int(r["fold"]), 5), "esc_" + r["category"]) for r in rows})


def ffmpeg(data):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", "-", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         input=data, capture_output=True, check=True).stdout
    return trim(np.frombuffer(raw, np.float32))


def english():
    by_speaker = defaultdict(list)
    with tarfile.open(EXTERNAL / "speech" / "s.tar.gz") as t:
        for m in t:
            if m.isfile() and m.name.endswith(".flac"):
                speaker = Path(m.name).name.split("-")[0]
                if len(by_speaker[speaker]) < 14:
                    by_speaker[speaker].append(t.extractfile(m).read())
    speakers = sorted(by_speaker)
    jobs = [(("test" if k % 5 == 0 else "val" if k % 10 == 1 else "train", "speech"), d)
            for k, s in enumerate(speakers) for d in by_speaker[s]]
    with ThreadPoolExecutor(6) as pool:
        for (key, _), x in zip(jobs, pool.map(lambda j: ffmpeg(j[1]), jobs)):
            if x is not None:
                yield key, x


def german():
    """Windows text-to-speech; skipped on other systems."""
    if sys.platform != "win32":
        return
    out = BUILD / "tts"
    out.mkdir(exist_ok=True)
    (out / "text.txt").write_text("\n".join(GERMAN), encoding="utf-8")
    script = (
        "Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;"
        "$v=$s.GetInstalledVoices()|?{$_.VoiceInfo.Culture.Name -eq 'de-DE'}|select -First 1;if(!$v){exit};"
        "$s.SelectVoice($v.VoiceInfo.Name);$i=0;"
        f"Get-Content -Encoding UTF8 '{out / 'text.txt'}'|%{{$s.Rate=($i%5)-2;$s.SetOutputToWaveFile(\"{out}\\$i.wav\");$s.Speak($_);$i++}};$s.Dispose()"
    )
    subprocess.run(["powershell.exe", "-NoProfile", "-Command", script], check=True)
    for i in range(len(GERMAN)):
        f = out / f"{i}.wav"
        if f.exists():
            yield ("test" if i % 4 == 0 else "train", "speech"), read_wav(f.read_bytes())


def main():
    data = defaultdict(list)
    for part in (kitchen20, esc50, english, german):
        n = 0
        for (split, cls), x in part():
            data[split].append((cls, x))
            n += 1
        print(part.__name__, n, "clips", flush=True)
    for split, items in data.items():
        np.save(BUILD / f"noise_{split}.npy", np.concatenate([x for _, x in items]).astype(np.float32))
        index, pos = [], 0
        for cls, x in items:
            index.append([cls, pos, len(x)])
            pos += len(x)
        (BUILD / f"noise_{split}.json").write_text(json.dumps(index))
        print(split, len(items), "clips", round(pos / SR / 60), "min")


if __name__ == "__main__":
    main()
