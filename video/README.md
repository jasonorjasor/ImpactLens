# Demo video

The 50-second video is drawn by code, one frame at a time, and its sound is made from scratch, so
there is nothing to license. The stop names, code lines, and connections come from a saved report on
a real pull request. The app window uses screenshots in `shots/`. The track that falls off the map
is made up, and the video says so.

- `src/cues.js`: when things happen. The picture and the sound both use it.
- `src/`: the scenes. `train.js` draws the 3D city and train, `board.js` the station board, and `flat.js` the code, the app window, and the ending.
- `soundtrack.py`: makes the music and effects.
- `render.mjs`: saves the frames with headless Chrome.
- `loop.py`: makes the short silent loop in the project README.
- `capture.mjs`: retakes the app screenshots after the app changes. Run `npm run build` in `frontend/` first.

You need Node.js 22, Chrome, FFmpeg, Python with NumPy, SciPy, and Pillow, and the Bahnschrift font that
comes with Windows. From the project folder:

```powershell
npm --prefix video ci
npm --prefix video run build
node video/render.mjs frames --workers 5
python video/soundtrack.py film.wav
ffmpeg -framerate 60 -i frames/%05d.jpg -i film.wav -af "volume=-6.1dB,alimiter=limit=0.84:level=false" -c:v libx264 -preset slow -crf 25 -pix_fmt yuv420p -vf "scale=in_range=pc:out_range=tv:out_color_matrix=bt709" -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:a aac -b:a 192k -ar 48000 -movflags +faststart -shortest frontend/demo/public/impactlens-demo.mp4
python video/loop.py frames docs/demo/impactlens-loop.webp
```

To check a few moments without drawing the whole video, name them in seconds:
`node video/render.mjs frames --at 4.2,19,33`.
