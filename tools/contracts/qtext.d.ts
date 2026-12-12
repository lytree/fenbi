export type QTextProfile = 'block' | 'inline' | 'reference'

export interface QTextDiagnostic {
  code: 'UNCLOSED_FORMULA' | 'FORMULA_LIMIT' | 'TABLE_CELL_COUNT' | 'UNSUPPORTED_SYNTAX' |
    'REMOTE_IMAGE' | 'MISSING_IMAGE' | 'FORMULA_RENDER_ERROR' | string
  message: string
}

export type QInlineNode =
  | { type: 'text'; value: string }
  | { type: 'break' }
  | { type: 'formula'; tex: string; display: boolean }
  | { type: 'code'; value: string }
  | { type: 'image'; src: string; alt: string; size?: 'full' | 'natural' }
  | { type: 'strong'; children: QInlineNode[] }
  | { type: 'strike'; children: QInlineNode[] }

export type QTextBlock =
  | { type: 'paragraph'; children: QInlineNode[] }
  | { type: 'heading'; level: number; children: QInlineNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: QInlineNode[][] }
  | { type: 'quote'; children: QInlineNode[] }
  | { type: 'table'; align: Array<'left' | 'center' | 'right'>; rows: QInlineNode[][][] }
  | { type: 'image'; src: string; alt: string; size?: 'full' | 'natural' }
  | { type: 'code'; language: string; value: string }
  | { type: 'divider' }

export interface QTextDocument {
  contract: 'qtext-v1'
  profile: QTextProfile
  blocks: QTextBlock[]
  diagnostics: QTextDiagnostic[]
}

export function parseQText(input: unknown, options?: { profile?: QTextProfile }): QTextDocument
export function parseQInline(input: unknown, options?: { diagnostics?: QTextDiagnostic[] }): QInlineNode[]
export function qtextPlainText(documentOrNodes: QTextDocument | QTextBlock[] | QInlineNode[], maxLength?: number): string
