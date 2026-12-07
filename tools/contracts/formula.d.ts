export interface FormulaSpan {
  tex: string
  display: boolean
  raw: string
}

export function normalizeFormulaTex(tex: unknown): string
export function formulaCanonical(tex: unknown, display: boolean, theme?: 'light' | 'dark'): string
export function sha256Hex(input: string): string
export function formulaKey(tex: unknown, display: boolean, theme?: 'light' | 'dark'): string
export function extractFormulas(text: string): FormulaSpan[]
