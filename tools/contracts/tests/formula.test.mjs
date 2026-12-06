import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  formulaVectors, extractFormulas, formulaKey, normalizeFormulaTex, sha256Hex,
} from '../index.mjs'

test('synchronous SHA-256 matches Node crypto for UTF-8', () => {
  for (const value of ['', 'abc', '中文 😀', 'x^2\n\\frac{1}{2}']) {
    assert.equal(sha256Hex(value), createHash('sha256').update(value, 'utf8').digest('hex'))
  }
})

test('all shared formula vectors parse and hash deterministically', () => {
  for (const vector of formulaVectors.cases) {
    const found = extractFormulas(vector.input)
    const expectedCount = vector.formulas ?? (vector.secondTex ? 2 : vector.tex ? 1 : 0)
    assert.equal(found.length, expectedCount, vector.id)
    if (!vector.tex) continue
    assert.equal(found[0].tex, vector.tex, vector.id)
    assert.equal(found[0].display, vector.display, vector.id)
    const normalized = vector.normalizedTex ?? vector.tex
    assert.equal(normalizeFormulaTex(found[0].tex), normalized, vector.id)
    assert.equal(formulaKey(normalized, vector.display), vector.key, vector.id)
    assert.equal(formulaKey(normalized, vector.display, 'dark'), vector.darkKey, vector.id)
    if (vector.secondTex) {
      assert.equal(found[1].tex, vector.secondTex, vector.id)
      assert.equal(found[1].display, vector.secondDisplay, vector.id)
      assert.equal(formulaKey(vector.secondTex, vector.secondDisplay), vector.secondKey, vector.id)
    }
  }
})

test('formula cache keys separate content, display, theme and renderer parameters', () => {
  const base = formulaKey('x', false)
  assert.notEqual(base, formulaKey('x', true))
  assert.notEqual(base, formulaKey('y', false))
  assert.notEqual(base, formulaKey('x', false, 'dark'))
  assert.equal(formulaKey('  x\r\n', false), base)
  assert.equal(formulaKey('  x\n', false), base)
  assert.throws(() => formulaKey('x', false, 'sepia'), /theme/)
})
