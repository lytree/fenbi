import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assertOfflineManifest, compareContentVersions, hasContentUpdate,
  canonicalizeJson, fingerprintContent, PACKAGE_DELETION_RULES,
  OFFLINE_SCHEMA_VERSION,
} from '../offline.mjs'

const hash = 'a'.repeat(64)
const manifest = (overrides = {}) => ({
  schemaVersion: OFFLINE_SCHEMA_VERSION,
  contractVersion: 1,
  scope: 'paper',
  gid: 'paper-1',
  contentRev: 4,
  rev: 9,
  updatedAt: 1765000000000,
  contentHash: hash,
  questionCount: 20,
  installedAt: 1765000100000,
  sizeBytes: 1024,
  resources: [],
  ...overrides,
})

test('offline manifest accepts a valid package and preserves unknown fields by caller', () => {
  const value = manifest({ futureField: { kept: true } })
  assert.equal(assertOfflineManifest(value), value)
  assert.equal(value.futureField.kept, true)
})

test('offline manifest rejects bad hashes, duplicate resources and unsupported schemas', () => {
  assert.throws(() => assertOfflineManifest(manifest({ contentHash: 'bad' })), /contentHash/)
  assert.throws(() => assertOfflineManifest(manifest({ questionCount: -1 })), /questionCount/)
  const resource = { kind: 'image', url: '/a.png', sha256: hash, sizeBytes: 1 }
  assert.throws(() => assertOfflineManifest(manifest({
    resources: [resource, { ...resource }],
  })), /duplicate resource/)
  assert.throws(() => assertOfflineManifest(manifest({ schemaVersion: 99 })), /unsupported/)
})

test('contentRev takes precedence and unrelated edit rev does not trigger a content update', () => {
  assert.equal(hasContentUpdate({ contentRev: 4, rev: 12 }, { contentRev: 4, rev: 9 }), false)
  assert.equal(hasContentUpdate({ contentRev: 5, rev: 9 }, { contentRev: 4, rev: 9 }), true)
  assert.equal(compareContentVersions({ contentRev: 4 }, { contentRev: 5 }) < 0, true)
})

test('old servers fall back to hash, then updatedAt rather than treating rev zero as fresh', () => {
  assert.equal(hasContentUpdate({ contentRev: 0, contentHash: 'b'.repeat(64) }, { contentRev: 0, contentHash: hash }), true)
  assert.equal(hasContentUpdate({ contentRev: 0, contentHash: hash, updatedAt: 20 }, { contentRev: 0, contentHash: hash, updatedAt: 10 }), false)
  assert.equal(hasContentUpdate({ contentRev: 0, updatedAt: 20 }, { contentRev: 0, updatedAt: 10 }), true)
  assert.equal(hasContentUpdate({ contentRev: 0, updatedAt: 10 }, null), true)
})

test('canonical JSON and SHA-256 fingerprints ignore object key order only', () => {
  assert.equal(canonicalizeJson({ a: 1, b: [{ x: true, y: null }] }), canonicalizeJson({ b: [{ y: null, x: true }], a: 1 }))
  assert.notEqual(fingerprintContent({ a: 'answer' }), fingerprintContent({ a: 'changed' }))
  assert.equal(fingerprintContent({ a: 1 }), fingerprintContent({ a: 1 }))
})

test('package deletion keeps user learning data by default', () => {
  for (const kind of ['records', 'drafts', 'review_events', 'favorites', 'notes', 'inks', 'outbox', 'tombstones', 'recite_progress']) {
    assert.equal(PACKAGE_DELETION_RULES.retainByDefault.includes(kind), true, kind)
  }
  assert.equal(PACKAGE_DELETION_RULES.removeByDefault.includes('unreferenced_media'), true)
})
