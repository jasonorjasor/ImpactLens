"""Make the README's silent loop from saved frames.

python video/loop.py FRAMES_FOLDER OUTPUT.webp
"""
import sys
from pathlib import Path

from PIL import Image

START, STOP, STEP = 1926, 2610, 4
paths = [Path(sys.argv[1]) / f"{number:05d}.jpg" for number in range(START, STOP, STEP)]
frames = [Image.open(path).convert("RGB").resize((960, 540), Image.LANCZOS) for path in paths]
# kmax=1 stores whole frames. Partial frames leave blocky marks in the dark areas.
options = {"duration": round(1000 * STEP / 60), "loop": 0, "quality": 62, "method": 4, "kmin": 0, "kmax": 1}
frames[0].save(sys.argv[2], save_all=True, append_images=frames[1:], **options)
print(f"Saved {len(frames)} frames to {sys.argv[2]}")
