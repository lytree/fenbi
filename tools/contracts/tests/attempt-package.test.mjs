import test from 'node:test'
import assert from 'node:assert/strict'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { attemptPackageVectors, readContract } from '../index.mjs'

const ajv = new Ajv2020({ allErrors: true, strict: false })
addFormats(ajv)
const validate = ajv.compile(readContract('attempt-package.schema.json'))

test('attempt package vectors satisfy or violate the versioned JSON schema', () => {
  assert.ok(attemptPackageVectors.packages.length >= 8)
  const ids = new Set()
  for (const vector of attemptPackageVectors.packages) {
    assert.ok(!ids.has(vector.id), `duplicate vector ${vector.id}`)
    ids.add(vector.id)
    const actual = validate(vector.package)
    assert.equal(actual, vector.valid, `${vector.id}: ${JSON.stringify(validate.errors)}`)
    if (!vector.valid) {
      const text = JSON.stringify(validate.errors)
      for (const fragment of vector.errors ?? []) {
        assert.ok(text.includes(fragment), `${vector.id}: expected error containing ${fragment}; got ${text}`)
      }
    }
  }
})

test('grading and annotation vectors retain explicit server-side safety invariants', () => {
  assert.ok(attemptPackageVectors.gradingRevisions.some((x) => x.source === 'ai_suggestion' && x.after.pendingReview))
  assert.ok(attemptPackageVectors.gradingRevisions.some((x) => x.errors?.includes('rev_conflict')))
  assert.ok(attemptPackageVectors.gradingRevisions.some((x) => x.errors?.includes('earned')))
  assert.ok(attemptPackageVectors.annotations.some((x) => x.errors?.includes('account_scope')))
  assert.ok(attemptPackageVectors.annotations.some((x) => x.errors?.includes('points')))

  const ai = attemptPackageVectors.gradingRevisions.find((x) => x.source === 'ai_suggestion')
  assert.equal(ai.after.pendingReview, true, 'AI suggestion must not finalize a subjective answer')
  const manual = attemptPackageVectors.gradingRevisions.find((x) => x.source === 'human')
  assert.equal(manual.after.reviewStatus, 'confirmed')
  assert.notEqual(manual.before.earned, manual.after.earned)
})

test('package identity and answer positions are deterministic', () => {
  const vector = attemptPackageVectors.packages.find((x) => x.id === 'structured_subjective_with_snapshot')
  const p = vector.package
  assert.equal(new Set(p.answers.map((a) => a.questionGid)).size, p.answers.length)
  assert.deepEqual(p.answers.map((a) => a.position), [0, 1])
  assert.equal(p.questionSnapshots[0].questionGid, p.answers[0].questionGid)
  assert.match(p.submissionId, /^sub-/)
})
