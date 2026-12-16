export interface OfflineResource {
  kind: 'image' | 'audio' | 'video' | 'file' | 'formula'
  url: string
  sha256: string
  sizeBytes: number
  [key: string]: unknown
}

export interface OfflineManifest {
  schemaVersion: 1
  contractVersion: 1
  scope: 'paper' | 'recite'
  gid: string
  subject?: string
  contentRev: number
  rev: number
  updatedAt: number | string
  contentHash: string
  questionCount: number
  installedAt: number
  sizeBytes?: number
  resources: OfflineResource[]
  [key: string]: unknown
}

export interface ContentVersion {
  contentRev?: number
  rev?: number
  updatedAt?: number | string
  contentHash?: string
}

export const OFFLINE_SCHEMA_VERSION: 1
export const OFFLINE_CONTRACT_VERSION: 1
export const OFFLINE_RESOURCE_KINDS: string[]
export const OFFLINE_STATES: string[]
export const OFFLINE_ERRORS: string[]
export const PACKAGE_DELETION_RULES: {
  removeByDefault: string[]
  retainByDefault: string[]
  explicitRecordDeletionRequiresConfirmation: boolean
  warnWhenPendingOutboxOrDraft: boolean
}
export function assertOfflineManifest(value: unknown): OfflineManifest
export function compareContentVersions(remote: ContentVersion, local: ContentVersion): number
export function hasContentUpdate(remote: ContentVersion, local?: ContentVersion | null): boolean
export function canonicalizeJson(value: unknown): string
export function sha256Hex(text: string): string
export function fingerprintContent(content: unknown): string
