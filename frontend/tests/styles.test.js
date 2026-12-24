import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  .replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) =>
  selectors.split(/,(?![^(]*\))/).map((selector) => ({
    selector: selector.trim(),
    styles: Object.fromEntries(body.split(';').map((line) => line.split(':').map((part) => part.trim()))),
  })))

const names = (selector) => selector.match(/\[[^\]]*\]|[.:]?[\w-]+/g) || []

function matches(part, element) {
  const excluded = [...part.matchAll(/:not\(([^)]*)\)/g)].flatMap(([, inner]) => inner.split(','))
  return names(part.replace(/:not\([^)]*\)/g, '')).every((name) => element.includes(name))
    && !excluded.some((selector) => matches(selector.trim(), element))
}

function specificity(selector) {
  const found = names(selector.replace(/:not\(([^,)]*)[^)]*\)/g, '$1'))
  return found.reduce((total, name) => total + (/^[.:[]/.test(name) ? 100 : 1), 0)
}

/** The colors a button ends up with: the most specific rule wins, and the later one when they tie. */
function colorsOf(button, parents) {
  const found = {}
  rules.filter(({ selector }) => !/[>+~]/.test(selector))
    .filter(({ selector }) => {
      const parts = selector.split(/\s+(?![^(]*\))/)
      return matches(parts.pop(), button) && parts.every((part) => parents.some((parent) => matches(part, parent)))
    })
    .sort((a, b) => specificity(a.selector) - specificity(b.selector))
    .forEach(({ styles }) => Object.assign(found, styles))
  return { text: found.color, background: found.background }
}

function contrast({ text, background }) {
  const [light, dark] = [text, background].map((color) => {
    const digits = color.length === 4 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1)
    const [red, green, blue] = digits.match(/../g).map((pair) => {
      const value = parseInt(pair, 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }).sort((a, b) => b - a)
  return (light + 0.05) / (dark + 0.05)
}

const SELECTED = '[aria-pressed="true"]'
const mapModes = [['.map-bar'], ['.map-modes']]

test('the text of a selected button stays readable under the mouse', () => {
  const groups = { 'Tests / How they connect': [['button'], mapModes], 'Map / List': [['button'], [['.view-switch']]],
    'Pull request link / Two commits': [['button'], [['.mode-switch']]], 'Changed code': [['button', '.target-button'], []] }
  for (const [name, [button, parents]] of Object.entries(groups)) {
    for (const state of [[], [':hover']]) {
      const colors = colorsOf([...button, SELECTED, ...state], parents)
      assert.ok(contrast(colors) >= 4.5, `${name} ${state}: ${colors.text} on ${colors.background}`)
    }
  }
})

test('a map button that is not selected still reacts to the mouse', () => {
  assert.notDeepEqual(colorsOf(['button', ':hover'], mapModes), colorsOf(['button'], mapModes))
})
