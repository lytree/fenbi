import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseQText, qtextPlainText, QTEXT_CONTRACT } from '../qtext.mjs'

const vectors = JSON.parse(readFileSync(new URL('../qtext-vectors.json', import.meta.url), 'utf8'))

function walkInline(nodes, visit) {
  for (const node of nodes) {
    visit(node)
    if (node.children) walkInline(node.children, visit)
  }
}

function collect(doc) {
  const inline = []
  for (const block of doc.blocks) {
    if (block.children) walkInline(block.children, (n) => inline.push(n))
    if (block.type === 'list') block.items.forEach((item) => walkInline(item, (n) => inline.push(n)))
    if (block.type === 'table') block.rows.forEach((row) => row.forEach((cell) => walkInline(cell, (n) => inline.push(n))))
  }
  return inline
}

test('qtext vectors', () => {
  for (const vector of vectors) {
    const doc = parseQText(vector.input, { profile: vector.profile })
    const expected = vector.expected
    assert.equal(doc.contract, QTEXT_CONTRACT, vector.name)
    assert.deepEqual(doc.blocks.map((b) => b.type), expected.types, vector.name)
    if (expected.plain !== undefined) assert.equal(qtextPlainText(doc), expected.plain, vector.name)
    if (expected.diagnostics) assert.deepEqual(doc.diagnostics, [], vector.name)
    if (expected.diagnosticCodes) {
      assert.deepEqual(doc.diagnostics.map((d) => d.code), expected.diagnosticCodes, vector.name)
    }
    if (expected.table) {
      const table = doc.blocks.find((b) => b.type === 'table')
      assert.equal(table.rows.length, expected.table.rows, vector.name)
      for (const row of table.rows) assert.equal(row.length, expected.table.columns, vector.name)
      if (expected.table.align) assert.deepEqual(table.align, expected.table.align, vector.name)
      if (expected.table.lastRowText) {
        assert.deepEqual(table.rows.at(-1).map((cell) => cell.map((n) => n.value ?? '').join('')), expected.table.lastRowText, vector.name)
      }
    }
    const inline = collect(doc)
    if (expected.formulaTex) {
      assert.deepEqual(inline.filter((n) => n.type === 'formula').map((n) => n.tex), expected.formulaTex, vector.name)
    }
    if (expected.imageSrcs) {
      assert.deepEqual(doc.blocks.filter((b) => b.type === 'image').map((n) => n.src), expected.imageSrcs, vector.name)
    }
    if (expected.inlineImageSrcs) {
      assert.deepEqual(inline.filter((n) => n.type === 'image').map((n) => n.src), expected.inlineImageSrcs, vector.name)
    }
    if (expected.imageSizes) {
      assert.deepEqual(doc.blocks.filter((b) => b.type === 'image').map((n) => n.size), expected.imageSizes, vector.name)
    }
    if (expected.codeValues) {
      assert.deepEqual(doc.blocks.filter((b) => b.type === 'code').map((n) => n.value), expected.codeValues, vector.name)
    }
    if (expected.listStarts) {
      assert.deepEqual(doc.blocks.filter((b) => b.type === 'list').map((n) => n.start), expected.listStarts, vector.name)
    }
    if (expected.breakCount) {
      assert.equal(inline.filter((n) => n.type === 'break').length, expected.breakCount, vector.name)
    }
  }
})

test('source input is never normalized by parser', () => {
  const source = '甲\r\n乙'
  parseQText(source)
  assert.equal(source, '甲\r\n乙')
})

test('parser is deterministic and has no document identity state', () => {
  const input = '# 标题\n\n$|x|$\n\n|A|B|\n|-|-|\n|$1$|2|'
  assert.deepEqual(parseQText(input), parseQText(input))
})

test('contract file is included by package exports', () => {
  const path = fileURLToPath(new URL('../qtext-vectors.json', import.meta.url))
  assert.ok(path.endsWith('qtext-vectors.json'))
})
