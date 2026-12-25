"""Make the film's music and sound effects from scratch, timed to build/cues.json.

python video/soundtrack.py OUTPUT.wav         makes every sound, then mixes
python video/soundtrack.py OUTPUT.wav --mix   mixes the saved sounds again
"""
import json
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, lfilter, sosfilt, sosfiltfilt

RATE = 48000
CUE = json.loads((Path(__file__).parent / "build" / "cues.json").read_text(encoding="utf-8"))
S, LENGTH = CUE["SCENES"], CUE["SCENES"]["length"]
RNG = np.random.default_rng(11)
SIZE = int(RATE * (LENGTH + 1))
MUSIC = 0.45      # how loud the music is next to the effects
BUS = {name: np.zeros((SIZE, 2)) for name in ("drums", "bass", "music", "fx", "room", "hall", "echo")}


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def span(length):
    return np.arange(int(length * RATE)) / RATE


def band(sound, low=None, high=None, order=2):
    if low and high:
        return sosfilt(butter(order, [low, high], "band", fs=RATE, output="sos"), sound)
    return sosfilt(butter(order, low or high, "high" if low else "low", fs=RATE, output="sos"), sound)


def noise(length):
    return RNG.normal(size=int(length * RATE))


def put(bus, sound, start, level=1.0, pan=0.0, room=0.0, hall=0.0, echo=0.0):
    """Place a mono or stereo sound; pan runs from -1 to 1 and can change over time."""
    begin = int(round(start * RATE))
    if begin < 0:
        sound, begin = sound[-begin:], 0
    sound = sound[: max(0, SIZE - begin)]
    if sound.ndim == 1:
        pan = pan[: len(sound)] if isinstance(pan, np.ndarray) else pan
        angle = (np.asarray(pan) + 1) * np.pi / 4
        sound = np.stack([sound * np.cos(angle), sound * np.sin(angle)], axis=1) * 1.2
    sound = sound * level * (MUSIC if bus in ("drums", "bass", "music") else 1)
    for name, amount in ((bus, 1), ("room", room), ("hall", hall), ("echo", echo)):
        if amount:
            BUS[name][begin: begin + len(sound)] += sound * amount


# --- instruments -------------------------------------------------------------

def kick(start, level=1.0):
    t = span(0.42)
    phase = 2 * np.pi * (47 * t + (170 - 47) / 34 * (1 - np.exp(-t * 34)))
    body = np.sin(phase) * np.exp(-t * 9.5) * np.clip(t / 0.0015, 0, 1)
    put("drums", np.tanh(body * 1.7) + band(noise(0.42), 1800) * np.exp(-t * 420) * 0.22, start, 0.62 * level, 0, room=0.03)
    KICKS.append((start, level))


def clap(start, level=1.0):
    t = span(0.34)
    shape = sum(np.where(t >= d, np.exp(-np.maximum(t - d, 0) * f), 0) * a for d, f, a in ((0, 210, .6), (0.011, 210, .7), (0.023, 26, 1)))
    for pan in (-0.35, 0.35):
        put("drums", band(noise(0.34), 900, 5200) * shape, start, 0.17 * level, pan, room=0.35, hall=0.12)


def hat(start, level=1.0, long=False, pan=0.25):
    t = span(0.22 if long else 0.06)
    put("drums", band(noise(len(t) / RATE), 7600) * np.exp(-t * (18 if long else 75)), start, 0.12 * level, pan, room=0.08)


def tick(start, note, level=1.0, pan=0.0):
    t = span(0.09)
    put("fx", np.sin(2 * np.pi * hz(note) * t) * np.exp(-t * 70), start, 0.175 * level, pan, room=0.25)


def bass(note, start, length, level=1.0):
    t = span(length + 0.05)
    f = hz(note)
    gate = np.clip(t / 0.006, 0, 1) * np.clip((length + 0.05 - t) / 0.05, 0, 1)
    bright = 0.35 + 0.65 * np.exp(-t * 9)
    tone = np.sin(2 * np.pi * f * t) * 1.05
    for k in range(2, 14):
        tone += np.sin(2 * np.pi * f * k * t + 0.3 * k) / k * bright ** (k * 0.55)
    put("bass", np.tanh(tone * 0.9) * gate, start, 0.25 * level)


def pad(notes, start, length, level=1.0, bright=0.5, rise=0.5, fall=0.9):
    t = span(length + fall)
    shape = np.clip(t / rise, 0, 1) ** 1.3 * np.clip((length + fall - t) / fall, 0, 1) ** 1.6
    open_ = bright * (0.85 + 0.15 * np.sin(2 * np.pi * 0.13 * t + start))
    out = np.zeros((len(t), 2))
    for note in notes:
        for voice, cents in enumerate((-11, -4, 5, 12)):
            f, tone = hz(note + cents / 100), 0
            start_phase = RNG.uniform(0, 6.28)
            for k in range(1, min(22, int(9000 / f)) + 1):
                tone = tone + np.sin(k * (2 * np.pi * f * t + start_phase)) / k * open_ ** ((k - 1) * 0.42)
            angle = ((voice / 1.5 - 1) * 0.8 + 1) * np.pi / 4
            out += np.stack([tone * np.cos(angle), tone * np.sin(angle)], axis=1)
    put("music", out * shape[:, None], start, 0.05 * level / len(notes) ** 0.6, hall=0.45)


def mallet(note, start, level=1.0, pan=0.0, echo=0.25):
    t = span(1.1)
    f = hz(note)
    tone = np.sin(2 * np.pi * f * t + 0.9 * np.exp(-t * 26) * np.sin(2 * np.pi * f * 4 * t)) * np.exp(-t * 6.5)
    tone += 0.18 * np.sin(2 * np.pi * f * 3.93 * t) * np.exp(-t * 26)
    put("music", tone * np.clip(t / 0.002, 0, 1), start, 0.17 * level, pan, room=0.2, hall=0.12, echo=echo)


def string(note, start, level=1.0, pan=0.0, echo=0.3, ring=0.994):
    t = span(1.6)
    size = int(round(RATE / hz(note) - 0.5))
    burst = np.zeros(len(t))
    burst[:size] = band(RNG.uniform(-1, 1, size), high=5200)
    feed = np.zeros(size + 2)
    feed[0], feed[size], feed[size + 1] = 1, -0.5 * ring, -0.5 * ring
    tone = lfilter([1], feed, burst)
    put("music", tone * np.clip((1.6 - t) / 0.3, 0, 1), start, 0.34 * level, pan, room=0.22, hall=0.15, echo=echo)


def bell(note, start, level=1.0, pan=0.0, bus="fx", length=2.6):
    t = span(length)
    f = hz(note)
    tone = sum(np.sin(2 * np.pi * f * r * t) * np.exp(-t * d) * a for r, d, a in ((1, 2.1, 1), (2.0, 3.2, .42), (2.99, 5, .22), (4.2,
        9, .12), (6.8, 16, .06)))
    put(bus, tone * np.clip(t / 0.002, 0, 1), start, 0.17 * level, pan, hall=0.5, echo=0.12)


def lead(note, start, length, level=1.0):
    t = span(length + 0.25)
    f = hz(note) * (1 + 0.004 * np.clip((t - 0.15) / 0.2, 0, 1) * np.sin(2 * np.pi * 5.4 * t))
    phase = 2 * np.pi * np.cumsum(f) / RATE
    tone = sum(np.sin(k * phase * d) / k * 0.62 ** (k - 1) for k in range(1, 9) for d in (0.997, 1.003))
    put("music", tone * np.clip(t / 0.012, 0, 1) * np.clip((length + 0.25 - t) / 0.25, 0, 1) ** 1.5, start, 0.05 * level, 0,
        room=0.15, hall=0.3, echo=0.35)


# --- effects -----------------------------------------------------------------

def boom(start, level=1.0):
    t = span(3.4)
    low = np.sin(2 * np.pi * (31 * t + 62 / 7 * (1 - np.exp(-t * 7)))) * np.exp(-t * 1.6)
    put("fx", np.tanh(low * 1.5), start, 0.46 * level)
    put("fx", band(noise(3.4), 60, 1500) * np.exp(-t * 6), start, 0.3 * level, 0, hall=0.8)


def riser(start, length, level=1.0, low=500, high=9000):
    """Noise that climbs, built from bands that hand over to each other."""
    t = span(length) / length
    raw, out = noise(length), 0
    edges = np.geomspace(low, high, 9)
    for i in range(8):
        out = out + band(raw, edges[i], edges[i + 1]) * np.exp(-((t * 7 - i) / 1.15) ** 2) * (1 + i * 0.1)
    put("fx", out * t ** 1.8 * np.clip((1 - t) / 0.02, 0, 1), start, 0.5 * level, np.sin(t * 9) * 0.35 * t, hall=0.25)


def swish(start, length=0.6, level=1.0, left=-0.7, right=0.7, low=350, high=4200):
    t = span(length) / length
    hump = np.sin(np.pi * t ** 0.8) ** 2.2
    tone = band(noise(length), low, high) * hump + band(noise(length), high=low) * hump * 1.4
    put("fx", tone, start, 0.2 * level, left + (right - left) * t, room=0.1, hall=0.2)


def key(start, level=1.0):
    t = span(0.075)
    pitch = RNG.uniform(0.86, 1.16)
    tone = band(noise(0.075), 1500 * pitch, 6200 * pitch) * np.exp(-t * 130) + np.sin(2 * np.pi * 185 * pitch * t) * np.exp(-t * 75) * 0.8
    put("fx", tone, start, 0.16 * level, RNG.uniform(-0.25, 0.25), room=0.22)


def mouse(start):
    for wait, pitch, level in ((0, 1, 1), (0.085, 1.25, 0.6)):
        t = span(0.03)
        put("fx", band(noise(0.03), 2200 * pitch, 7500) * np.exp(-t * 260), start + wait, 0.42 * level, 0.05, room=0.15)


def flap(start, pan, level):
    t, tone = FLAPS[RNG.integers(len(FLAPS))]
    put("fx", tone, start + RNG.uniform(-0.004, 0.004), level * RNG.uniform(0.6, 1.15), pan, room=0.16)


def make_flap():
    t = span(0.05)
    pitch = RNG.uniform(0.8, 1.25)
    tone = band(noise(0.05), 1300 * pitch, 4300 * pitch) * np.exp(-t * 170)
    tone += band(noise(0.05), 260 * pitch, 720 * pitch) * np.exp(-t * 95) * 0.9
    return t, tone


KICKS, FLAPS = [], [make_flap() for _ in range(24)]

SAVED = Path(__file__).parent / "build" / "buses.npz"
if "--mix" in sys.argv:
    saved = np.load(SAVED)
    BUS, KICKS = {name: saved[name].astype(float) for name in BUS}, saved["kicks"].tolist()
else:
    # --- music -------------------------------------------------------------------
    # Each entry: start, end, bass note, chord, pad level, brightness.
    D, A, Bm, G = (38, [57, 62, 66, 69]), (33, [57, 61, 64, 69]), (35, [54, 59, 62, 66]), (31, [55, 59, 62, 66])
    CHORDS = [
        (0, 4, 38, [50, 57, 64], 0.55, 0.22), (4, 8, 35, [54, 59, 61, 66], 0.95, 0.42),
        (8, 10, *G, 0.75, 0.5), (10, 12, *D, 0.75, 0.52), (12, 14, *A, 0.8, 0.56),
        (14, 16, 28, [55, 59, 62, 66], 0.85, 0.38), (16, 18, 33, [57, 62, 64, 69], 0.9, 0.48),
        (18, 20, *Bm, 0.7, 0.42), (20, 22, *G, 0.75, 0.46), (22, 24, *D, 0.8, 0.52), (24, 26, *A, 0.85, 0.58),
        (26, 28, *G, 0.75, 0.5), (28, 30, *A, 0.8, 0.54), (31, 32, 33, [57, 61, 64, 67], 0.7, 0.5),
        (32, 34, *D, 1.05, 0.66), (34, 36, *A, 1.05, 0.66), (36, 37.5, *Bm, 1.0, 0.62), (37.5, 39, *G, 0.9, 0.5),
        (39, 42, 31, [55, 58, 62, 65], 1.05, 0.44), (42, 44, 33, [57, 62, 64, 67], 0.95, 0.46),
        (44, 46, 31, [55, 59, 62, 69], 0.95, 0.56), (46, 50, 38, [57, 62, 66, 69, 73, 76], 1.25, 0.62),
    ]
    for begin, finish, _, notes, level, bright in CHORDS:
        pad(notes, max(0, begin - 0.04), finish - begin, level, bright, rise=1.4 if begin in (0, 4) else 0.14,
            fall=2.2 if finish == 50 else 0.55)


    def chord_at(time):
        return next((c for c in reversed(CHORDS) if c[0] <= time + 0.01 < c[1] + 0.02), CHORDS[0])


    def groove(begin, finish, drums, low, arp, tone=mallet, shape=(0, 2, 1, 3, 2, 4, 3, 5)):
        """Sixteenth-note grid. drums: 1 is light, 2 adds a kick on every beat, 3 is everything."""
        for step in range(int(round((finish - begin) / 0.125))):
            time = begin + step * 0.125
            _, _, root, notes, *_ = chord_at(time)
            if drums >= 1 and step % 4 == 2:
                hat(time, 0.8 if drums > 1 else 0.5, long=drums == 3)
            if drums >= 2 and step % 2 == 1:
                hat(time, 0.28, pan=-0.3)
            if drums >= 2 and step % 4 == 0:
                kick(time, 1.0 if drums == 3 else 0.8)
            if drums == 3 and step % 8 == 4:
                clap(time)
            if low and step % 8 in ((0, 3, 6) if low == 1 else (0, 2, 3, 5, 6, 7)):
                bass(root + (12 if low == 2 and step % 8 in (3, 7) else 0) + (0 if root > 30 else 12), time, 0.2 if low == 2 else 0.3, 0.95)
            if arp and step % 2 == 0:
                scale = notes + [note + 12 for note in notes]
                accent = 1.0 if step % 8 == 0 else 0.62
                tone(scale[shape[step // 2 % 8]] + 12, time, arp * accent, 0.55 * np.sin(step * 0.8))


    for beat in range(3):                       # a heartbeat under the typing
        kick(beat, 0.4)
        kick(beat + 0.18, 0.2)
    for time, note in ((4.75, 78), (5.25, 73), (5.75, 74), (6.75, 78), (7.25, 81), (7.75, 73)):
        string(note, time, 0.55, RNG.uniform(-0.6, 0.6), echo=0.7)
    groove(8, 14, 2, 1, 0.75)
    for time in (12.5, 13.5):
        clap(time, 0.6)
    for time, note in ((16.5, 69), (16.75, 74), (17, 76), (17.25, 78), (17.5, 81), (17.75, 85)):
        string(note, time, 0.6, 0.3, echo=0.5)
    groove(20, 22, 1, 1, 0)
    groove(22, 26, 2, 1, 0.55, string)
    groove(26, 30, 2, 1, 0)
    groove(32, 37.5, 3, 2, 0.72, string, (0, 3, 1, 4, 2, 5, 3, 6))
    hook = [(32, 78, .7), (32.75, 81, .2), (33, 86, .45), (33.5, 85, .45), (34, 81, .7), (34.75, 76, .2), (35, 78, .45), (35.5, 76,
        .45), (36, 74, .7), (36.75, 78, .2), (37, 81, .9)]
    for time, note, length in hook:
        lead(note, time, length)
    for beat in range(5):                       # the warning: a slow, low pulse
        kick(39 + beat, 0.9 if beat < 2 else 0.55)
        if beat:
            kick(39.2 + beat, 0.3)
    for step in range(12):
        note = [62, 65, 70, 74][step % 4] + (12 if step >= 8 else 0)
        string(note, 39 + step * 0.166, 0.5, 0.6 * np.sin(step), echo=0.4)
    for step in range(15):
        string([55, 59, 62, 66, 69, 71, 74, 78, 81, 83, 86, 90, 93, 95, 98][step], 44.1 + step * 0.125, 0.3 + step * 0.03,
            step / 10 - 0.7, echo=0.35)
    for step, note in enumerate((74, 78, 81, 85, 86, 90)):
        mallet(note, 46.5 + step * 0.25, 0.65 - step * 0.05, 0.5 * (-1) ** step, echo=0.6)
    bass(38, 46, 2.6, 1.1)
    kick(46, 1.2)

    # --- effects on the picture's cues ------------------------------------------
    L, P, F, K, X, R, E = CUE["LINE"], CUE["APP"], CUE["FIND"], CUE["CHECKS"], CUE["FAKE"], CUE["RIDE"], CUE["END"]
    key(L["select"], 0.6)
    key(L["remove"], 1.3)
    for letter in range(17):
        key(L["type"] + letter * L["key"], 0.8 if letter % 3 else 1.05)
    swish(L["light"] - 0.06, 0.5, 0.7)
    bell(81, L["light"], 0.75)
    riser(2.6, 1.4, 0.75)
    boom(S["city"], 1.0)
    swish(S["city"], 2.2, 0.55, 0.6, -0.6, 160, 1500)
    swish(S["app"] - 0.2, 0.7, 1.0, -0.2, 0.2)
    mouse(S["app"] + P["focus"])
    for wait, note in ((0, 86), (0.07, 93)):
        tick(S["app"] + P["paste"] + wait, note, 1.2)
    mouse(S["app"] + P["click"])
    swish(S["app"] + P["result"] - 0.1, 1.3, 0.75, -0.8, 0.8)
    for index, note in enumerate((74, 78, 81, 86)):
        bell(note, S["app"] + P["result"] + 0.25 * index, 0.42, index * 0.4 - 0.6)
    riser(S["app"] + P["dive"] - 0.25, 1.1, 0.7, 250, 5000)
    t = span(1.0)                               # the station falls: a falling note, then the landing
    put("fx", np.sin(2 * np.pi * np.cumsum(1300 * np.exp(-t * 1.9)) / RATE) * t ** 1.5, S["find"], 0.07, 0.0, hall=0.3)
    boom(S["find"] + F["land"], 0.95)
    kick(S["find"] + F["land"], 1.0)
    for time, note in zip(F["rings"], (69, 74, 78)):
        bell(note, S["find"] + time, 0.8)
    tick(S["find"] + 1.75, 93)
    swish(S["board"] - 0.12, 0.6, 1.0, 0, 0, 90, 900)
    for wait in (0.34, 0.42):                   # the board's chains
        put("fx", band(noise(0.25), 2600, 7000) * np.exp(-span(0.25) * 22), S["board"] + wait, 0.09, 0.4, room=0.3)
    for time, side, level in CUE["flips"]:
        flap(S["board"] + time, side * 1.3 - 0.65, 0.105 * level)
    for row in CUE["ROW_STARTS"]:
        bell([74, 78, 81, 83, 86, 90][CUE["ROW_STARTS"].index(row)], S["board"] + row + 1.25, 0.42, 0.2)
    bell(86, S["board"] + 5.05, 0.5)
    swish(S["check"] - 0.42, 0.7, 0.9, 0, 0, 200, 2600)
    riser(S["check"], 0.8, 0.3)
    for time, note in zip(K, (67, 69, 71, 74, 76, 78, 79, 81, 83, 86, 90)):
        bell(note, S["check"] + time, 0.62, 0.7 * np.sin(time * 5), length=1.4)
        mouse(S["check"] + time)
    for index in range(7):
        tick(S["check"] + X["grow"] + index * 0.08, 58 + index, 0.8, index / 10)
    cross = S["check"] + X["cross"]
    for wait in (0, 0.16):                      # two short, low buzzes
        t = span(0.13)
        put("fx", np.tanh(3 * (np.sin(2 * np.pi * 110 * t) + np.sin(2 * np.pi * 116.5 * t))) * np.clip((0.13 - t) / 0.03, 0, 1),
            cross + wait, 0.15, room=0.2)
    fall = S["check"] + X["fall"]
    t = span(1.0)
    put("fx", np.sin(2 * np.pi * np.cumsum(620 * np.exp(-t * 2.4)) / RATE) * np.exp(-t * 2.2), fall, 0.13, 0.1, hall=0.35)
    for index in range(11):
        t = span(0.16)
        f = RNG.uniform(180, 420)
        put("fx", np.sin(2 * np.pi * f * t) * np.exp(-t * 34) + band(noise(0.16), 700, 3000) * np.exp(-t * 60) * 0.5,
            fall + 0.42 + index * 0.045 + RNG.uniform(0, 0.02), 0.13, RNG.uniform(-0.6, 0.6), room=0.35)
    riser(S["ride"] - 1.0, 1.0, 1.0)

    ride = S["ride"]
    boom(ride, 0.7)
    t = span(5.6)                               # wheels and wind, fading as the train stops
    speed = np.where(t < 3.7, 1, np.clip((5.3 - t) / 1.6, 0, 1))
    rumble = band(noise(5.6), 45, 210) * 1.5 + band(noise(5.6), 300, 1100) * 0.35 * (1 + 0.4 * np.sin(2 * np.pi * 8 * t))
    put("fx", rumble * speed ** 0.7 * np.clip(t / 0.15, 0, 1), ride, 0.085, 0.1 * np.sin(t))
    time = 0.25
    while time < 5.0:                           # the two-beat clack of wheels over a joint
        slow = 1 if time < 3.7 else max(0.35, (5.3 - time) / 1.6)
        for wait, level in ((0, 1), (0.075 / slow, 0.7)):
            c = span(0.09)
            put("fx", band(noise(0.09), 500, 2600) * np.exp(-c * 85) + np.sin(2 * np.pi * 135 * c) * np.exp(-c * 50),
                ride + time + wait, 0.13 * level * slow, 0.25, room=0.25)
        time += 0.5 / slow
    t = span(0.95)                              # a soft two-note horn, in the key of the music
    horn = sum(np.sin(2 * np.pi * hz(n) * k * t) / k ** 1.5 for n in (62, 66, 69) for k in range(1, 7)) * np.clip(t / 0.05, 0,
        1) * np.clip((0.95 - t) / 0.35, 0, 1)
    put("fx", horn, ride + 0.05, 0.045, -0.4 + t, hall=0.7)
    swish(ride + 0.35, 1.3, 1.5, 0.8, -0.8, 200, 3200)
    for time in (2.0, 3.52, 4.7):               # passing under each sign
        swish(ride + time - 0.24, 0.42, 1.0, -0.1, 0.1, 260, 3000)
    for time in (0.56, 2.09, 3.17, R["stop"]):  # the station chime
        bell(81, ride + time, 0.6, 0.15)
        bell(78, ride + time + 0.18, 0.6, 0.15)
    t = span(0.9)
    put("fx", band(noise(0.9), 2400, 8000) * np.exp(-t * 4.5) * np.clip(t / 0.02, 0, 1), ride + R["stop"] + 0.05, 0.06, 0.2, room=0.3)
    swish(ride + R["rise"], 1.9, 0.75, 0.3, -0.3, 140, 1700)
    wave = ride + R["wave"]
    riser(wave - 0.7, 0.7, 0.6, 200, 3000)
    boom(wave, 1.15)
    t = span(1.75)
    sweep = np.cumsum(90 + 330 * (t / 1.75) ** 1.6) / RATE
    put("fx",
        np.tanh(2.2 * (np.sin(2 * np.pi * sweep) + 0.6 * np.sin(2 * np.pi * sweep * 1.5))) * (t / 1.75) ** 1.2 *
        np.clip((1.75 - t) / 0.06, 0, 1), wave, 0.075, t / 1.75 * 1.2 - 0.6, hall=0.4)
    boom(ride + R["say"], 0.8)
    bell(74, ride + R["say"] + 0.5, 0.7)
    bell(81, ride + R["say"] + 0.62, 0.6)
    swish(S["end"], 1.0, 0.7, 0.8, -0.8)
    riser(S["end"] + 0.7, 1.3, 0.8)
    boom(S["end"] + E["logo"], 0.85)
    for wait, note in ((0, 74), (0.09, 81), (0.18, 86), (0.27, 90)):
        bell(note, S["end"] + E["logo"] + wait, 0.85, wait * 2 - 0.3, length=3.4)
    swish(S["end"] + E["name"], 0.6, 0.5)
    tick(S["end"] + E["tag"], 86, 0.6)
    tick(S["end"] + E["link"], 93, 0.6)

    np.savez(SAVED, kicks=np.array(KICKS), **{name: value.astype(np.float32) for name, value in BUS.items()})

# --- mix ---------------------------------------------------------------------
clock = np.arange(SIZE) / RATE
duck = np.ones(SIZE)                        # the music dips for a moment on every kick
for start, level in KICKS:
    begin, count = int(start * RATE), int(0.3 * RATE)
    dip = 1 - 0.5 * min(1, level) * np.exp(-np.arange(count) / RATE * 11)
    part = duck[begin: begin + count]
    duck[begin: begin + count] = np.minimum(part, dip[: len(part)])


def tail(length, decay, low, high, wait):
    t = span(length)
    sides = []
    for _ in range(2):
        dark = band(noise(length), low, high * 0.35) * np.exp(-t * decay)
        air = band(noise(length), high * 0.35, high) * np.exp(-t * decay * 2.1) * 0.6
        side = np.concatenate([np.zeros(int(wait * RATE)), (dark + air) * np.clip(t / 0.008, 0, 1)])
        sides.append(side / np.sqrt((side ** 2).sum()))
    return np.stack(sides, axis=1)


def convolve(sound, response):
    return np.stack([fftconvolve(sound[:, s], response[:, s])[:SIZE] for s in (0, 1)], axis=1)


echo = np.zeros_like(BUS["echo"])           # dotted-eighth echoes that bounce left and right
source = BUS["echo"].mean(axis=1)
for bounce in range(1, 7):
    shift = int(0.375 * bounce * RATE)
    source = band(source, high=4200, order=1)
    echo[shift:, bounce % 2] += source[: SIZE - shift] * 0.52 ** bounce * 1.3
BUS["hall"] += echo * 0.25
hall, room = convolve(BUS["hall"], tail(3.2, 2.0, 180, 9000, 0.024)), convolve(BUS["room"], tail(0.6, 9, 200, 10000, 0.006))
music = band(BUS["music"].T, 140).T
grit = np.tanh(band(BUS["bass"].T, 90).T * 9 / MUSIC) * 0.075 * MUSIC      # overtones, so small speakers can still play the bass line
grit = band(band(grit.T, 220).T.T, high=2200).T
mix = BUS["drums"] * 0.8 + (BUS["bass"] * 0.6 + grit + (music + echo) * 1.95) * duck[:, None] + BUS["fx"] * 0.92
mix = mix + hall * (0.35 + 0.65 * duck[:, None]) * 0.95 + room * 0.8
hush = 1 - 0.75 * np.clip((clock - 30.0) / 0.1, 0, 1) * np.clip((31.0 - clock) / 0.1, 0, 1)   # let the made-up track fall in near silence
mix = mix * hush[:, None] + BUS["fx"] * (1 - hush[:, None])
for hit in (S["city"], S["ride"], S["ride"] + CUE["RIDE"]["wave"], S["end"] + CUE["END"]["logo"]):   # a breath before each big hit
    mix *= (1 - 0.9 * np.clip((clock - hit + 0.11) / 0.02, 0, 1) * (clock < hit - 0.002))[:, None]
mix += band(mix.T, 3200, order=1).T * 0.75                 # air
mix = sosfilt(butter(2, 27, "high", fs=RATE, output="sos"), mix, axis=0)
low = sosfiltfilt(butter(2, 110, "low", fs=RATE, output="sos"), mix, axis=0)
mix += low.mean(axis=1, keepdims=True) - low   # keep the low end in the center
power = np.sqrt(lfilter([1 - np.exp(-1 / (0.12 * RATE))], [1, -np.exp(-1 / (0.12 * RATE))], (mix ** 2).mean(axis=1)) + 1e-9)
target = np.percentile(power, 70)
mix *= np.minimum(1, (target / power) ** 0.33)[:, None]
mix *= (np.clip(clock / 0.02, 0, 1) * np.clip((LENGTH - clock) / 1.6, 0, 1) ** 1.3)[:, None]
mix /= np.percentile(np.abs(mix), 99.8)
mix = np.where(np.abs(mix) < 0.7, mix, np.sign(mix) * (0.7 + 0.3 * np.tanh((np.abs(mix) - 0.7) / 0.3)))
mix = mix[: LENGTH * RATE] * 0.84
wavfile.write(sys.argv[1], RATE, mix.astype(np.float32))
