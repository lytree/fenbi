/** Shared offline content-package rules for Android, Web and desktop. */
import { sha256Hex } from './formula.mjs'

export { sha256Hex }

export const OFFLINE_SCHEMA_VERSION = 1
export const OFFLINE_CONTRACT_VERSION = 1
export const OFFLINE_RESOURCE_KINDS = ['image', 'audio', 'video', 'file', 'formula']
export const OFFLINE_STATES = [
  'not_downloaded', 'queued', 'downloading', 'verifying', 'installing',
  'downloaded', 'update_available', 'failed', 'paused', 'incomplete',
]
export const OFFLINE_ERRORS = [
  'offline', 'not_downloaded', 'incomplete_package', 'insufficient_space',
  'checksum_mismatch', 'invalid_payload', 'unsupported_schema', 'unauthorized',
  'server_unavailable', 'storage_failure', 'cancelled', 'unknown',
]

const integer = (value, field, minimum = 0) => {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${field} must be an integer >= ${minimum}`)
  }
}

const optionalInteger = (value, field, minimum = 0) => {
  if (value !== undefined && value !== null) integer(value, field, minimum)
}

/**
 * Validate the persisted manifest, not the raw server paper. Unknown fields are
 * preserved by clients; this validator deliberately ignores them for forward compatibility.
 */
export function assertOfflineManifest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('manifest must be an object')
  }
  if (value.schemaVersion !== OFFLINE_SCHEMA_VERSION) {
    const error = new Error('unsupported offline manifest schema')
    error.code = 'unsupported_schema'
    throw error
  }
  if (value.contractVersion !== OFFLINE_CONTRACT_VERSION) {
    const error = new Error('unsupported offline contract version')
    error.code = 'unsupported_schema'
    throw error
  }
  if (!['paper', 'recite'].includes(value.scope)) throw new Error('invalid scope')
  if (typeof value.gid !== 'string' || !value.gid.trim()) throw new Error('gid is required')
  if (typeof value.contentHash !== 'string' || !/^[a-f0-9]{64}$/i.test(value.contentHash)) {
    throw new Error('contentHash must be a SHA-256 hex digest')
  }
  integer(value.contentRev, 'contentRev')
  integer(value.rev, 'rev')
  integer(value.updatedAt, 'updatedAt')
  integer(value.questionCount, 'questionCount')
  integer(value.installedAt, 'installedAt')
  optionalInteger(value.sizeBytes, 'sizeBytes')
  if (value.subject !== undefined && typeof value.subject !== 'string') {
    throw new Error('subject must be a string')
  }
  if (!Array.isArray(value.resources)) throw new Error('resources must be an array')
  const urls = new Set()
  value.resources.forEach((resource, index) => {
    if (!resource || typeof resource !== 'object') throw new Error(`resources[${index}] must be object`)
    if (!OFFLINE_RESOURCE_KINDS.includes(resource.kind)) throw new Error(`resources[${index}].kind is invalid`)
    if (typeof resource.url !== 'string' || !resource.url) throw new Error(`resources[${index}].url is required`)
    if (urls.has(resource.url)) throw new Error(`duplicate resource: ${resource.url}`)
    urls.add(resource.url)
    if (typeof resource.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(resource.sha256)) {
      throw new Error(`resources[${index}].sha256 is invalid`)
    }
    integer(resource.sizeBytes, `resources[${index}].sizeBytes`)
  })
  return value
}

/**
 * Compare remote and local versions. A positive contentRev is authoritative.
 * Zero means an old server: never treat equal zero as proof of freshness; callers
 * should compare hashes and then updatedAt. A changed rev alone is not a content change.
 */
export function compareContentVersions(remote, local) {
  const r = remote || {}
  const l = local || {}
  const rr = Number(r.contentRev || 0)
  const lr = Number(l.contentRev || 0)
  if (rr > 0 || lr > 0) {
    if (rr !== lr) return rr > lr ? 1 : -1
  }
  const rh = String(r.contentHash || '').toLowerCase()
  const lh = String(l.contentHash || '').toLowerCase()
  if (rh && lh && rh !== lh) return rh > lh ? 1 : -1
  const ru = Number(r.updatedAt || 0)
  const lu = Number(l.updatedAt || 0)
  if (ru !== lu) return ru > lu ? 1 : -1
  return 0
}

export function hasContentUpdate(remote, local) {
  if (!local) return true
  if (!remote) return false
  const rr = Number(remote.contentRev || 0)
  const lr = Number(local.contentRev || 0)
  if (rr > 0 && rr !== lr) return rr > lr
  const rh = String(remote.contentHash || '').toLowerCase()
  const lh = String(local.contentHash || '').toLowerCase()
  if (rh && lh) return rh !== lh
  const timestamp = (value) => typeof value === 'string' ? (Date.parse(value) || 0) : Number(value || 0)
  return timestamp(remote.updatedAt) > timestamp(local.updatedAt)
}

/** Stable JSON for content fingerprints: object key order must not affect the hash. */
export function canonicalizeJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalizeJson).join(',')}]`
  return `{${Object.keys(value).sort().map((key) =>
    `${JSON.stringify(key)}:${canonicalizeJson(value[key])}`).join(',')}}`
}

export function fingerprintContent(content) {
  return sha256Hex(canonicalizeJson(content))
}

/** User data is intentionally independent from content-package deletion. */
export const PACKAGE_DELETION_RULES = Object.freeze({
  removeByDefault: ['paper_content', 'question_links', 'unreferenced_media', 'temporary_files'],
  retainByDefault: [
    'records', 'record_answers', 'record_snapshots', 'drafts', 'review_events',
    'favorites', 'notes', 'inks', 'outbox', 'tombstones', 'recite_progress',
  ],
  explicitRecordDeletionRequiresConfirmation: true,
  warnWhenPendingOutboxOrDraft: true,
})
