# Demo video

The 46-second video is drawn by code, one frame at a time. It uses the app's own map layout
(`frontend/src/mapScene.js`) and a real saved report, so the boxes, ranks, and code lines
match what the app showed when it was made. The app window uses screenshots in `shots/`.

The map has changed since: it now opens on the code that uses a change. To rebuild this video,
check out commit `898ac65` first.

- `cues.json`: when each scene starts. The picture and the sound both read it.
- `film.html` and `film.js`: the scenes. Every frame depends only on its time.
- `render.mjs`: saves the frames with headless Chrome.
- `soundtrack.py`: makes the music and effects from scratch, so there is nothing to license.
- `loop.py`: makes the short silent loop in the project README.

You need Node.js 22, Chrome, FFmpeg, and Python with NumPy, SciPy, and Pillow. From the project folder:

```powershell
node video/render.mjs frames --workers 8
python video/soundtrack.py film.wav
ffmpeg -framerate 60 -i frames/%05d.jpg -i film.wav -c:v libx264 -preset slow -crf 24 -pix_fmt yuv420p -vf "scale=in_range=pc:out_range=tv:out_color_matrix=bt709" -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a aac -b:a 192k -movflags +faststart -shortest frontend/demo/public/impactlens-demo.mp4
python video/loop.py frames docs/demo/impactlens-loop.webp
```

To check a few moments without drawing the whole video, name them in seconds:
`node video/render.mjs frames --at 4.2,19,33`.
