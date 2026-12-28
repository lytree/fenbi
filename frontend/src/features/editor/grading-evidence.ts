export interface GradePoint { id: string; text: string; maxScore: number; score: number; status: string; quote: string; start: number; end: number; reason: string }
export type GradeReportMode = 'simple' | 'standard' | 'deep'
export const REPORT_MODE_LABEL: Record<GradeReportMode, string> = { simple: '简洁', standard: '标准', deep: '深度' }
export function isGradeReportMode(value: unknown): value is GradeReportMode { return value === 'simple' || value === 'standard' || value === 'deep' }
export interface GradeSuggestion { schemaVersion?: number; kind?: 'holistic'; reportMode?: GradeReportMode; fullScore?: number; overallEvaluation?: string; scoringBasis?: string[]; deductionReasons?: string[]; improvementSuggestions?: string[]; sampleAnswer?: string; evidenceReferences?: unknown[]; score?: number; confidence?: number; reason?: string; rubricHits?: string[]; covered?: string[]; missing?: string[]; model?: string; status?: string; uncertainty?: string; rubricVersion?: string; dimensionScores?: Record<string,number>; evidence?: GradePoint[] }
export function gradeSuggestion(raw: unknown): GradeSuggestion | null {
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { return null } }
  if (!raw || typeof raw !== 'object') return null
  const s = raw as GradeSuggestion & { suggestedScore?: number; schemaVersion?:number; advisoryOnly?:boolean; fullScore?:number }
  const score = s.suggestedScore
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 ||
      typeof s.fullScore !== 'number' || !Number.isFinite(s.fullScore) || s.fullScore <= 0 || score > s.fullScore + 1e-7) return null
  if (s.schemaVersion === 3) {
    if (s.kind !== 'holistic' || s.advisoryOnly !== true || !isGradeReportMode(s.reportMode) || 'dimensionScores' in s || 'points' in s || 'earned' in s || 'finalScore' in s ||
      typeof s.reason !== 'string' || !s.reason.trim()) return null
    const validList = (raw: unknown): raw is string[] => Array.isArray(raw) && raw.every(v => typeof v === 'string' && !!v.trim())
    if (s.reportMode !== 'simple' && (typeof s.overallEvaluation !== 'string' || !s.overallEvaluation.trim() ||
        !validList(s.scoringBasis) || !validList(s.deductionReasons) || !validList(s.improvementSuggestions))) return null
    if (s.reportMode === 'deep' && (typeof s.sampleAnswer !== 'string' || !s.sampleAnswer.trim() || !Array.isArray(s.evidenceReferences))) return null
    // 新报告是整题建议，绝不从旧逐点证据重算分数。
    return { ...s, score, evidence: undefined, dimensionScores: undefined }
  }
  if (s.schemaVersion !== 2 || s.advisoryOnly !== true || !Array.isArray(s.evidence) || !s.evidence.length) return null
  const evidence = Array.isArray(s.evidence) ? s.evidence.filter(p =>
    p && typeof p.id === 'string' && typeof p.text === 'string' && typeof p.quote === 'string' &&
    Number.isFinite(p.score) && Number.isFinite(p.maxScore) && p.score >= 0 && p.score <= p.maxScore) : []
  const strings = (x: unknown) => Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []
  if (evidence.length !== s.evidence.length || evidence.length > 80) return null
  const ids = new Set<string>(), quotes = new Set<string>()
  let total = 0, full = 0
  for (const p of evidence) {
    if (!p.id.trim() || ids.has(p.id) || !p.text.trim() || p.maxScore <= 0 ||
        typeof p.reason !== 'string' || !p.reason.trim() || !Number.isInteger(p.start) || !Number.isInteger(p.end)) return null
    const status = p.score <= 1e-7 ? 'missing' : p.score >= p.maxScore - 1e-7 ? 'covered' : 'partial'
    if (p.status !== status || (p.quote ? p.start < 0 || p.end !== p.start + p.quote.length : p.start !== -1 || p.end !== -1)) return null
    if (p.score > 0 && (!p.quote.trim() || quotes.has(p.quote))) return null
    if (s.dimensionScores && s.dimensionScores[p.id] !== p.score) return null
    if (p.score > 0) quotes.add(p.quote)
    ids.add(p.id); total += p.score; full += p.maxScore
  }
  if (s.dimensionScores && Object.keys(s.dimensionScores).length !== evidence.length) return null
  if (Math.abs(total - score) > 1e-7 || Math.abs(full - s.fullScore) > 1e-7) return null
  return { ...s, score, evidence, covered: strings(s.covered), missing: strings(s.missing) }
}
export function rubricRows(raw: unknown): {id:string;text:string;maxScore:number}[] {
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { return [] } }
  const rows = (raw as {rubric?: unknown})?.rubric
  if (!Array.isArray(rows)) return []
  return rows.filter(r => r && typeof r.id === 'string' && Number.isFinite(r.maxScore) && r.maxScore > 0)
    .map(r => ({id:r.id,text:String(r.text ?? r.label ?? r.id),maxScore:r.maxScore}))
}
