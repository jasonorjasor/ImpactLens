// Every moment that the picture and the sound share. 120 beats per minute: a beat is 0.5 s, a bar is 2 s.
export const SCENES = { line: 0, city: 4, app: 8, find: 14, board: 18, check: 26, ride: 32, end: 44, length: 50 }
export const LINE = { select: 0.5, remove: 1, type: 1.05, key: 0.05, light: 2, stretch: 3 }
export const APP = { focus: 1, paste: 1.5, click: 2.5, result: 3, dive: 5.15 }
export const FIND = { land: 1, rings: [1, 1.5, 2] }
export const ROW_STARTS = [1, 2, 2.25, 2.5, 2.75, 3]
export const FLIP = 0.0625, COLUMN = 0.034
export const CHECKS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25]
export const FAKE = { grow: 3.4, cross: 4, fall: 4.5 }
export const RIDE = { stop: 5.3, rise: 5, wave: 7, waveEnd: 8.75, say: 9 }
export const END = { heal: 0, iris: 1, logo: 2, name: 2.25, tag: 3, link: 3.5 }
