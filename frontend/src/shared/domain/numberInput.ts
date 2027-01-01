/**
 * 数值填空的输入提示与单位规则读取（与 Android `NumberAnswerParser`、Server `AnswerText` 同口径）。
 *
 * 单位只有三种情形：
 * - 题干已给固定单位且允许省略（`unit` 有值、`unitRequired:false`）：输入 12 或 12 cm 都可；
 * - 要求考生填写单位（`unitRequired:true`）：必须写出单位，如 12 cm；
 * - 未声明单位：只判数值。
 * 判分不代填考生未输入的单位，也不会把错误单位（如 kg）当正确。
 */
import { specObject } from './spec'

export interface NumberUnitRules {
  /** 标准单位（原样，未归一化）。 */
  unit: string
  /** 是否必须带单位。 */
  unitRequired: boolean
}

export function numberRulesOf(specRaw: unknown): NumberUnitRules {
  const spec = specObject(specRaw) ?? {}
  const nested = specObject(spec.number)
  const source = nested && Object.keys(nested).length ? nested : spec
  return {
    unit: String(source.unit ?? '').trim(),
    unitRequired: source.unitRequired === true,
  }
}

/** 移动端小数键盘可能无法输入字母，必填单位时需要完整键盘。 */
export function numberInputMode(specRaw: unknown): 'text' | 'decimal' {
  return numberRulesOf(specRaw).unitRequired ? 'text' : 'decimal'
}

/** 按题目单位规则给数值输入框的占位提示，避免一律写「可带单位」。 */
export function numberInputPlaceholder(specRaw: unknown): string {
  const { unit, unitRequired } = numberRulesOf(specRaw)
  if (unitRequired) return '输入数值与单位（单位必填）'
  return unit ? '输入数值（单位可省略）' : '输入数值'
}
