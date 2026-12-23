export interface GradePoint { id: string; text: string; maxScore: number; score: number; status: string; quote: string; start: number; end: number; reason: string }
export interface GradeSuggestion { score?: number; confidence?: number; reason?: string; rubricHits?: string[]; covered?: string[]; missing?: string[]; model?: string; status?: string; uncertainty?: string; rubricVersion?: string; dimensionScores?: Record<string,number>; evidence?: GradePoint[] }
export function gradeSuggestion(raw: unknown): GradeSuggestion | null {
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { return null } }
  if (!raw || typeof raw !== 'object') return null
  const s = raw as GradeSuggestion & { suggestedScore?: number; schemaVersion?:number; advisoryOnly?:boolean }
  if(s.schemaVersion!==2 || s.advisoryOnly!==true || !Array.isArray(s.evidence) || !s.evidence.length) return null
  const score = s.suggestedScore
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0) return null
  const evidence = Array.isArray(s.evidence) ? s.evidence.filter(p =>
    p && typeof p.id === 'string' && typeof p.text === 'string' && typeof p.quote === 'string' &&
    Number.isFinite(p.score) && Number.isFinite(p.maxScore) && p.score >= 0 && p.score <= p.maxScore) : []
  const strings = (x: unknown) => Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []
  if (evidence.length !== s.evidence.length) return null
  return { ...s, score, evidence, covered: strings(s.covered), missing: strings(s.missing) }
}
export function rubricRows(raw: unknown): {id:string;text:string;maxScore:number}[] {
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { return [] } }
  const rows = (raw as {rubric?: unknown})?.rubric
  if (!Array.isArray(rows)) return []
  return rows.filter(r => r && typeof r.id === 'string' && Number.isFinite(r.maxScore) && r.maxScore > 0)
    .map(r => ({id:r.id,text:String(r.text ?? r.label ?? r.id),maxScore:r.maxScore}))
}
