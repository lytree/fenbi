import { loadServerSession } from '../../shared/api/server-api'
import type { EditorPaper, Filter, TypeFilter, DifficultyFilter, SubjectFilter, EditorView, PaperSetInfo, Question, Sheet } from '../../types'
import { paperCatalogTree } from './paper-catalog-tree'

/** Navigation hints only, never a cached paper or authorization grant. Per browser tab and account. */
export function editorNavigationOwner(): string {
  const session = loadServerSession()
  return JSON.stringify(session ? [session.baseUrl, session.identifier] : ['local', window.location.origin])
}
const key = (owner: string, name: string) => 'fenbi.editor-navigation.v1.' + encodeURIComponent(owner) + '.' + name
export function readNavigation<T>(owner: string, name: string): T | null {
  if (editorNavigationOwner() !== owner) return null
  try { return JSON.parse(sessionStorage.getItem(key(owner, name)) || 'null') as T | null } catch { return null }
}
export function writeNavigation(owner: string, name: string, value: unknown) {
  if (editorNavigationOwner() !== owner) return
  try { sessionStorage.setItem(key(owner, name), JSON.stringify(value)) } catch { /* preferences are optional */ }
}

interface Identity { gid?: string; id?: number }
export function stableIdentity(value: { serverGid?: string; id?: number } | null | undefined): Identity | null {
  if (value?.serverGid) return { gid: value.serverGid }
  if (Number.isSafeInteger(value?.id) && value!.id! > 0) return { id: value!.id }
  return null
}
export function matchIdentity(value: { serverGid?: string; id?: number }, identity: Identity | null | undefined): boolean {
  return !!identity && (typeof identity.gid === 'string' && !!identity.gid
    ? value.serverGid === identity.gid
    : !value.serverGid && Number.isSafeInteger(identity.id) && identity.id! > 0 && value.id === identity.id)
}
export function navigableSet(sets: PaperSetInfo[], identity: Identity | null | undefined): PaperSetInfo | undefined {
  return paperCatalogTree(sets, false, '', new Set()).rows.find(row =>
    !row.inheritedArchive && !row.set.archived && row.set.editable && matchIdentity(row.set, identity))?.set
}
export function paperIdentity(paper: EditorPaper | null, sets: PaperSetInfo[]): Identity | null {
  if (!paper || paper.id <= 0) return null
  return stableIdentity({ id: paper.id, serverGid: paper.publishBase?.gid || sets.find(s => s.id === paper.id)?.serverGid })
}
export interface PaperNavigation {
  home: boolean
  set: Identity | null
  sheet: Identity | null
  question: Identity | null
  query: string
  filter: Filter
  typeFilter: TypeFilter
  subjectFilter: SubjectFilter
  subTopicFilter: SubjectFilter
  visibilityFilter: 'all' | 'shown' | 'hidden'
  difficultyFilter: DifficultyFilter
  view: EditorView
  table: boolean
  continuous: boolean
  scope: 'paper' | 'set' | 'all'
  searchType: string
  searchMissing: string
  searchDisabled: boolean
}
export function selectedSheetIndex(paper: EditorPaper, hint: PaperNavigation): number {
  return hint.sheet ? paper.sheets.findIndex(s => matchIdentity(s, hint.sheet)) : -1
}
export function selectedQuestion(sheet: Sheet | null, hint: PaperNavigation): Question | undefined {
  return sheet?.questions.find(q => matchIdentity(q, hint.question))
}
export function isPaperNavigation(value: PaperNavigation | null): value is PaperNavigation {
  return !!value && typeof value.home === 'boolean' && typeof value.query === 'string'
    && ['all','issue','noanswer','noanalysis','noknowledge','image','group'].includes(value.filter)
    && ['all','shown','hidden'].includes(value.visibilityFilter)
    && ['all','1','2','3','none'].includes(value.difficultyFilter)
    && ['list','material','board'].includes(value.view)
    && ['paper','set','all'].includes(value.scope)
    && typeof value.typeFilter === 'string' && typeof value.subjectFilter === 'string' && typeof value.subTopicFilter === 'string'
    && typeof value.searchType === 'string' && typeof value.searchMissing === 'string'
}
export interface CatalogNavigation { query: string; filter: 'all' | 'archived' | 'drafts'; collapsed: number[] }
export function catalogNavigation(owner: string): CatalogNavigation {
  const saved = readNavigation<CatalogNavigation>(owner, 'catalog')
  return {
    query: typeof saved?.query === 'string' ? saved.query : '',
    filter: saved && ['all','archived','drafts'].includes(saved.filter) ? saved.filter : 'all',
    collapsed: Array.isArray(saved?.collapsed) ? saved.collapsed.filter(id => Number.isSafeInteger(id) && id > 0) : [],
  }
}
