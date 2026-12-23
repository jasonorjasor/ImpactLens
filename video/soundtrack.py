"""Make the film's music and sound effects from scratch, timed to cues.json.

python video/soundtrack.py OUTPUT.wav
"""
import json
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

RATE = 48000
CUE = json.loads((Path(__file__).parent / "cues.json").read_text(encoding="utf-8"))
RANDOM = np.random.default_rng(7)
dry = np.zeros((int(RATE * CUE["length"]), 2))
wet = np.zeros_like(dry)


def pitch(note):
    return 440 * 2 ** ((note - 69) / 12)


def seconds(length):
    return np.arange(int(length * RATE)) / RATE


def add(sound, start, level=1.0, pan=0.0, space=0.3):
    begin = int(start * RATE)
    sound = sound[: max(0, len(dry) - begin)]
    stereo = np.stack([sound * np.sqrt((1 - pan) / 2), sound * np.sqrt((1 + pan) / 2)], axis=1) * level
    dry[begin: begin + len(sound)] += stereo * (1 - space)
    wet[begin: begin + len(sound)] += stereo * space


def filtered(sound, kind, frequency):
    return sosfilt(butter(2, frequency, kind, fs=RATE, output="sos"), sound)


def envelope(length, attack, release):
    t = seconds(length)
    return np.clip(t / attack, 0, 1) ** 1.5 * np.clip((length - t) / release, 0, 1) ** 1.5


def pad(notes, start, length, level, brightness):
    t = seconds(length)
    for index, note in enumerate(notes):
        for side in (-1, 1):
            base = pitch(note) * (1 + side * 0.0018)
            tone = sum(np.sin(2 * np.pi * base * k * t + index + side * k) / k ** brightness for k in range(1, 9))
            tone *= envelope(length, 1.2, 1.6) * (1 + 0.12 * np.sin(2 * np.pi * 0.21 * t + index))
            add(tone, start, level / len(notes), side * 0.65, 0.5)


def pluck(note, start, level, pan=0.0):
    t = seconds(1.4)
    tone = sum(np.sin(2 * np.pi * pitch(note) * k * t) * np.exp(-t * (3.4 + 2.4 * k)) / k for k in range(1, 7))
    add(tone * np.clip(t / 0.004, 0, 1), start, level, pan, 0.45)


def kick(start, level):
    t = seconds(0.5)
    add(np.sin(2 * np.pi * (46 * t + 9 * (1 - np.exp(-t * 28)) / 2)) * np.exp(-t * 8), start, level, 0, 0.05)


def boom(start, level):
    t = seconds(3.2)
    add(np.sin(2 * np.pi * (34 * t + 3 * (1 - np.exp(-t * 9)))) * np.exp(-t * 1.7), start, level, 0, 0.25)
    add(filtered(RANDOM.normal(size=len(t)), "low", 900) * np.exp(-t * 5), start, level * 0.5, 0, 0.6)


def whoosh(start, length, level, rising=True):
    t = seconds(length) / length
    shape = t ** 2.4 * np.clip((1 - t) / 0.06, 0, 1) if rising else np.sin(np.pi * np.sqrt(t)) ** 2
    noise = RANDOM.normal(size=len(t))
    low, high = filtered(noise, "low", 700), filtered(filtered(noise, "low", 5200), "high", 900)
    add((low * (1 - t) * 1.6 + high * t) * shape, start, level, -0.2, 0.45)


def click(start, level):
    t = seconds(0.03)
    add(filtered(RANDOM.normal(size=len(t)), "high", 1800) * np.exp(-t * 190), start, level, RANDOM.uniform(-0.2, 0.2), 0.12)


def bell(note, start, level):
    t = seconds(2.6)
    tone = sum(np.sin(2 * np.pi * pitch(note) * ratio * t) * np.exp(-t * fall) * size
               for ratio, fall, size in ((1, 1.8, 1), (2, 2.6, 0.45), (3.01, 4, 0.2), (5.4, 7, 0.09)))
    add(tone * np.clip(t / 0.003, 0, 1), start, level, 0.1, 0.55)


IMPACT, END = CUE["impact"], CUE["length"]
sections = [
    (0, IMPACT, [38, 50, 57, 60], 0.13, 2.3),
    (IMPACT, CUE["first"], [34, 46, 53, 62, 65], 0.22, 1.7),
    (CUE["first"], CUE["steps"], [41, 53, 57, 60, 69], 0.21, 1.7),
    (CUE["steps"], CUE["steps"] + 4, [36, 48, 55, 64, 67], 0.2, 1.7),
    (CUE["steps"] + 4, CUE["app"], [38, 50, 57, 65, 69], 0.21, 1.7),
    (CUE["app"], CUE["result"], [34, 46, 53, 62, 65], 0.2, 1.8),
    (CUE["result"], CUE["proof"], [36, 48, 55, 64, 67], 0.22, 1.6),
    (CUE["proof"], CUE["end"], [34, 46, 58, 62, 65], 0.22, 1.7),
    (CUE["end"], END, [41, 53, 60, 65, 69, 72], 0.26, 1.7),
]
for begin, finish, notes, level, brightness in sections:
    pad(notes, max(0, begin - 0.35), min(END - begin, finish - begin + 1.4), level, brightness)

BEAT = 60 / 100
step = 0
moment = IMPACT + 2 * BEAT
while moment < CUE["end"] - 0.1:
    notes = next(item[2] for item in reversed(sections) if item[0] <= moment + 0.02)
    upper = [note + 12 for note in notes[1:]]
    pluck(upper[[0, 2, 1, 3, 2, 1, 3, 0][step % 8] % len(upper)], moment, 0.07 if step % 4 else 0.1, 0.5 * np.sin(step * 0.9))
    if moment >= CUE["first"] and step % 2 == 0:
        kick(moment, 0.3 if step % 4 == 0 else 0.16)
    step += 1
    moment += BEAT / 2

for index in range(6):
    click(CUE["edit"] + index * 0.065, 0.12)
for index in range(17):
    click(CUE["edit"] + 0.6 + index * 0.05 + RANDOM.uniform(0, 0.018), 0.14)
bell(74, CUE["edit"] + 1.6, 0.09)
whoosh(CUE["scatter"], 1.5, 0.16, rising=False)
whoosh(IMPACT - 2.2, 2.2, 0.32)
boom(IMPACT, 0.75)
bell(77, CUE["first"] + 0.75, 0.16)
bell(81, CUE["first"] + 0.9, 0.1)
whoosh(CUE["steps"] - 0.1, 1.5, 0.15, rising=False)
bell(72, CUE["steps"] + 3.3, 0.11)
bell(77, CUE["steps"] + 5.8, 0.13)
whoosh(CUE["app"] - 0.2, 1.2, 0.15, rising=False)
for index in range(22):
    click(CUE["app"] + 1.15 + index * 0.05 + RANDOM.uniform(0, 0.018), 0.09)
click(CUE["app"] + 2.75, 0.28)
whoosh(CUE["result"] - 0.3, 1.1, 0.16, rising=False)
bell(79, CUE["result"] + 0.4, 0.11)
for index in range(23):
    pluck(65 + [0, 2, 4, 7, 9][index % 5] + 12 * (index // 10), CUE["proof"] + 1.3 + index * 0.05, 0.045, 0.6 * (index % 5 - 2) / 2)
whoosh(CUE["end"] - 1.3, 1.3, 0.22)
boom(CUE["end"], 0.6)
bell(77, CUE["end"] + 0.15, 0.17)
bell(84, CUE["end"] + 0.7, 0.1)

tail = seconds(2.8)
room = np.stack([filtered(RANDOM.normal(size=len(tail)), "low", 6000) * np.exp(-tail * 2.3) for _ in range(2)], axis=1)
room /= np.sqrt((room ** 2).sum(axis=0))
mixed = dry + np.stack([fftconvolve(wet[:, side], room[:, side])[: len(dry)] for side in (0, 1)], axis=1)
mixed = sosfilt(butter(2, 28, "high", fs=RATE, output="sos"), mixed, axis=0)
mixed *= np.clip((END - np.arange(len(mixed)) / RATE) / 2.2, 0, 1)[:, None]
mixed = np.tanh(mixed / np.abs(mixed).max() * 1.5) / np.tanh(1.5) * 0.76
wavfile.write(sys.argv[1], RATE, (mixed * 32767).astype(np.int16))
print(f"Saved {sys.argv[1]}")
