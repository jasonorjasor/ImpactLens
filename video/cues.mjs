// Saves the picture's timings to build/cues.json, so the sound can follow them.
import { mkdirSync, writeFileSync } from 'node:fs'
import { flips } from './src/board.js'
import * as cues from './src/cues.js'

mkdirSync(new URL('build', import.meta.url), { recursive: true })
writeFileSync(new URL('build/cues.json', import.meta.url), JSON.stringify({ ...cues, flips: flips() }))
