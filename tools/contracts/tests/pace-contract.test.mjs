import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'

const load = name => JSON.parse(readFileSync(new URL('../' + name, import.meta.url), 'utf8'))
const ajv = new Ajv2020({ strict: true, strictRequired: false, allowUnionTypes: true })
const validate = ajv.compile(load('study-pace-v1.schema.json'))
// JSON Schema handles shape. The server's pure semantic validation also checks
// position coverage, lesson ownership, frozen source identity and exact timing sums.
for (const v of load('study-pace-contract-vectors.json').cases) {
  test('M4 wire shape: ' + v.id, () => {
    assert.equal(validate({ entity: v.entity, gid: v.gid, payload: v.payload }), v.shapeValid, JSON.stringify(validate.errors))
  })
}
