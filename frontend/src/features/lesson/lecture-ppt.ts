import { effectiveSlide, validateDraft, optionKey, type LectureDraft } from './lecture-model'
import { PPT_MAX_SLIDES } from '../annotation/ppt-export'

// 手动揭示用单独的答案页，确保翻到题目时不会提前投出答案。
export async function lecturePpt(draft: LectureDraft) {
  if (!validateDraft(draft)) throw new Error('课件内容超出限制，请检查页数和文本长度')
  const { default: PptxGenJS } = await import('pptxgenjs')
  const deck = new PptxGenJS()
  const wide = draft.style.ratio === '16:9'
  deck.layout = wide ? 'LAYOUT_WIDE' : 'LAYOUT_4x3'
  deck.title = draft.name
  deck.author = 'Fenbi'
  const width = wide ? 13.33 : 10
  const height = 7.5
  const [bg, ink, accent] = {
    light: ['F7FAFE', '18212B', '005ABF'],
    dark: ['14171D', 'F3F4F6', 'ADC8FB'],
    mist: ['F5F2FA', '23212B', '5B4A83'],
  }[draft.style.theme]
  let count = 0
  for (const s of draft.slides) {
    const style = effectiveSlide(draft, s)
    const material = [s.kind === 'material' ? s.body : s.material, ...s.table.map((row) => row.join('  |  '))]
      .filter(Boolean)
      .join('\n')
    const question = [s.body, ...s.options.map((v, i) => optionKey(s,i) + '. ' + v)].join('\n')
    const hasAnswer = !!s.answer && ['question', 'split'].includes(style.layout)
    for (const reveal of hasAnswer && style.answer === 'manual' ? [false, true] : [style.answer === 'always']) {
      if (++count > PPT_MAX_SLIDES) throw new Error('课件页数过多，请分卷导出')
      const slide = deck.addSlide()
      slide.background = { color: bg }
      const text = (value: string, x: number, y: number, w: number, h: number, size: number, color = ink) => {
        slide.addText(value, {
          x,
          y,
          w,
          h,
          fontFace: 'Microsoft YaHei',
          fontSize: size,
          fit: 'shrink',
          valign: 'top',
          color,
          margin: 0,
        })
      }
      text(s.title, 0.45, 0.32, width - 0.9, 0.65, 26, accent)
      const answer = hasAnswer && reveal
      const split = style.layout === 'split' && !!material
      const half = (width - 1.3) / 2
      if (split) text(material, 0.45, 1.2, half, 5.6, (18 * style.font) / 100)
      text(
        style.layout === 'material' ? material : style.layout === 'board' ? s.body : question,
        split ? half + 0.85 : 0.45,
        1.2,
        split ? half : width - 0.9,
        answer ? 4 : 5.6,
        (20 * style.font) / 100,
      )
      if (answer)
        text('参考答案  ' + s.answer, split ? half + 0.85 : 0.45, 5.4, split ? half : width - 0.9, 1.4, 18, accent)
      if (style.footer) text(draft.name + '   ·   ' + count, 0.45, height - 0.45, width - 0.9, 0.3, 11, accent)
    }
  }
  return (await deck.write({ outputType: 'blob', compression: true })) as Blob
}
