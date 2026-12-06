/**
 * Web 开考策略：与 Android `engine/SessionPolicy.kt`、`tools/contracts/enums.json` 同一口径。
 *
 * 模板决定默认模式；考试永远不能在交卷前看答案，背题永远不写记录/成绩/复习。
 */
export type SessionMode = 'exam' | 'practice' | 'recite' | 'review'
export type SessionSourceType =
  | 'paper' | 'scope' | 'record_wrong' | 'favorite' | 'review_due' | 'manual'
export type SessionPreset =
  | 'paper_exam' | 'paper_practice' | 'recite'
  | 'wrong_redo' | 'favorite_redo' | 'review_due' | 'custom_scope'

export interface SessionOverrides {
  timingEnabled?: boolean
  durationMin?: number
  order?: 'paper' | 'random'
  feedback?: 'immediate' | 'after_confirm' | 'after_submit' | 'none'
  showAnalysis?: 'immediate' | 'after_confirm' | 'after_submit' | 'none'
  calculator?: boolean
  materialLayout?: string
}

export interface SessionSettings {
  preset: SessionPreset
  mode: SessionMode
  sourceType: SessionSourceType
  timingEnabled: boolean
  durationMin: number
  order: 'paper' | 'random'
  feedback: 'immediate' | 'after_confirm' | 'after_submit' | 'none'
  showAnalysis: 'immediate' | 'after_confirm' | 'after_submit' | 'none'
  calculator: boolean
  materialLayout: string
  createsRecord: boolean
  writesScore: boolean
  writesReview: boolean
  confirmEachQuestion: boolean
  canRevealBeforeSubmit: boolean
  canRevealAfterConfirm: boolean
}

export const PRESET_LABEL: Record<SessionPreset, string> = {
  paper_exam: '整卷考试',
  paper_practice: '即时练习',
  recite: '背题',
  wrong_redo: '错题重练',
  favorite_redo: '收藏重练',
  review_due: '到期复习',
  custom_scope: '自选范围',
}

export const PRESET_DEFAULT_MODE: Record<SessionPreset, SessionMode> = {
  paper_exam: 'exam',
  paper_practice: 'practice',
  recite: 'recite',
  wrong_redo: 'practice',
  favorite_redo: 'practice',
  review_due: 'review',
  custom_scope: 'practice',
}

export const PRESET_DEFAULT_SOURCE: Record<SessionPreset, SessionSourceType> = {
  paper_exam: 'paper',
  paper_practice: 'paper',
  recite: 'scope',
  wrong_redo: 'record_wrong',
  favorite_redo: 'favorite',
  review_due: 'review_due',
  custom_scope: 'manual',
}

const builtIn = (preset: SessionPreset): SessionSettings => {
  const mode = PRESET_DEFAULT_MODE[preset]
  const base: SessionSettings = {
    preset,
    mode,
    sourceType: PRESET_DEFAULT_SOURCE[preset],
    timingEnabled: mode !== 'recite',
    durationMin: 0,
    order: 'paper',
    feedback: 'after_confirm',
    showAnalysis: 'after_confirm',
    calculator: false,
    materialLayout: 'auto',
    createsRecord: mode !== 'recite',
    writesScore: mode !== 'recite',
    writesReview: mode !== 'recite',
    confirmEachQuestion: mode === 'practice' || mode === 'review',
    canRevealBeforeSubmit: mode === 'recite',
    canRevealAfterConfirm: mode !== 'exam',
  }
  if (mode === 'exam') {
    return {
      ...base,
      feedback: 'after_submit',
      showAnalysis: 'after_submit',
      confirmEachQuestion: false,
      canRevealAfterConfirm: false,
    }
  }
  if (mode === 'recite') {
    return {
      ...base,
      timingEnabled: false,
      feedback: 'immediate',
      showAnalysis: 'immediate',
      createsRecord: false,
      writesScore: false,
      writesReview: false,
      confirmEachQuestion: false,
      canRevealBeforeSubmit: true,
      canRevealAfterConfirm: true,
    }
  }
  return base
}

export function resolveSession(preset: SessionPreset, overrides: SessionOverrides = {}): SessionSettings {
  const base = builtIn(preset)
  const timingEnabled = overrides.timingEnabled ?? base.timingEnabled
  const durationMin = base.mode === 'recite'
    ? 0
    : timingEnabled ? Math.max(0, overrides.durationMin ?? base.durationMin) : 0
  const order = overrides.order ?? base.order
  const feedback = base.mode === 'exam'
    ? 'after_submit'
    : base.mode === 'recite' ? 'immediate' : overrides.feedback ?? base.feedback
  const showAnalysis = base.mode === 'exam'
    ? 'after_submit'
    : base.mode === 'recite' ? 'immediate' : overrides.showAnalysis ?? base.showAnalysis
  // 即时反馈与即时解析是一组开关：单选 / 判断选择后就判题、看答案，不再要求
  // 再点一次「确认本题」。考试在上面已强制 after_submit，绝不能走到这里。
  const immediateReveal = base.mode !== 'exam' && base.mode !== 'recite'
    && feedback === 'immediate' && showAnalysis === 'immediate'
  return {
    ...base,
    timingEnabled: base.mode === 'recite' ? false : timingEnabled,
    durationMin,
    order,
    feedback,
    showAnalysis,
    confirmEachQuestion: base.mode === 'exam' || base.mode === 'recite'
      ? base.confirmEachQuestion
      : !immediateReveal,
    canRevealBeforeSubmit: base.canRevealBeforeSubmit || immediateReveal,
    calculator: overrides.calculator ?? base.calculator,
    materialLayout: overrides.materialLayout ?? base.materialLayout,
  }
}

/** 当前题是否可展示答案/解析。 */
export function canReveal(settings: SessionSettings, confirmed: boolean): boolean {
  if (settings.mode === 'recite') return true
  if (settings.mode === 'exam') return false
  return confirmed ? settings.canRevealAfterConfirm : settings.canRevealBeforeSubmit
}
