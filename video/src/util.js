export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
export const lerp = (a, b, k) => a + (b - a) * k
export const ramp = (t, a, b) => clamp((t - a) / (b - a))
export const smooth = (t, a, b) => { const k = ramp(t, a, b); return k * k * k * (k * (6 * k - 15) + 10) }
export const out = (t, a, b) => 1 - (1 - ramp(t, a, b)) ** 4
export const hash = (n) => { let x = Math.imul(n + 1, 0x9e3779b1); x = Math.imul(x ^ (x >>> 15), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return ((x ^ (x >>> 16)) >>> 0) / 4294967296 }
export const FONT = 'Bahnschrift'
export const COLORS = { blue: '#0a6fd6', yellow: '#f5ae00', green: '#0a9a5c', purple: '#8b45d6', teal: '#00a3ad', pink: '#e84a9a', red: '#e3192f' }
