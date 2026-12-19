import { defineComponent } from 'vue'
import { api, serverMode } from '../api'
import {
  addReciteCategory, addWordRow, askConfirm, askText, loadWords, recite,
  renameReciteCategory, toast, ui, updateWordRow,
} from '../store'

export default defineComponent({
  props: { words: Boolean },
  setup(props, { slots }) {
    const select = (id: string) => {
      if (!props.words) { recite.catFilter = id; return }
      recite.wordTag = id
      recite.wordPage = 1
      void loadWords()
    }
    const editTag = async (old?: string) => {
      if (recite.wordExpanded.length || recite.words.some(w => !w.id)) {
        toast('请先保存或收起正在编辑的词条', 'err')
        return
      }
      const name = (await askText({ title: old ? '重命名标签' : '新增标签并创建词条',
        label: old ? '标签名称' : '保存首个词条后，标签会出现在目录中', value: old, rows: 1 }))?.trim()
      if (!name || name === old) return
      if (['all', '全部标签', '未标注标签'].includes(name) || /[·,，、;；|/]/.test(name) ||
        recite.wordsTags.some(t => t.name === name)) {
        toast('请输入单个不重复的标签名', 'err')
        return
      }
      if (!old) {
        addWordRow()
        updateWordRow(0, { tag: name })
        return
      }
      if (!await askConfirm('重命名标签', `将词库中所有「${old}」改为「${name}」，立即保存。其他标签保持不变。`, '确认改名')) return
      ui.busy = true
      try {
        await api.renameWordTag(old, name)
        if (recite.wordTag === old) recite.wordTag = name
        if (recite.subject === 'words') await loadWords()
      } catch (e) {
        toast(e instanceof Error ? e.message : '改名失败', 'err')
      } finally { ui.busy = false }
    }
    return () => {
      const words = props.words
      const active = words ? recite.wordTag : recite.catFilter
      const cat = recite.catalog
      const entries = words
        ? recite.wordsTags.map(t => ({ id: t.name, name: t.name || '未标注标签', count: t.count }))
        : (cat?.categories ?? []).map(c => ({ id: c.id, name: c.name, count: cat!.cards.filter(x => x.cat === c.id).length }))
      const all = { id: 'all', name: words ? '全部标签' : '全部分类', count: words ? recite.wordsTotal : cat?.cards.length ?? 0 }
      return <div class="lib-pane recite-directory">
        <nav class="lib-topics" aria-label={words ? '标签目录' : '分类目录'}>
          <div class="lib-topic-title">{words ? '标签目录' : '分类目录'}
            <button class="ghost sm" disabled={ui.busy || recite.loading}
              onClick={() => words ? editTag() : addReciteCategory()}>＋ 新增</button>
          </div>
          {[all, ...entries].map(t => <div class="lib-topic-row" key={t.id}>
            <button class="lib-topic" aria-pressed={active === t.id} onClick={() => select(t.id)}>
              <span>{t.name}</span><small>{t.count}</small>
            </button>
            {t.id && t.id !== 'all' && (!words || serverMode()) ?
              <button class="lib-rename" disabled={ui.busy || recite.loading} aria-label={'重命名「' + t.name + '」'}
                onClick={() => words ? editTag(t.id) : renameReciteCategory(t.id)}>✎</button> : null}
          </div>)}
        </nav>
        <div class="recite-content">
          {words && <div class="lib-topic-tools">
            <button class="ghost sm" disabled={ui.busy || recite.loading} onClick={() => editTag()}>＋ 标签</button>
            {active && active !== 'all' && serverMode() ?
              <button class="ghost sm" disabled={ui.busy || recite.loading} onClick={() => editTag(active)}>改标签名</button> : null}
          </div>}
          {slots.default?.()}
        </div>
      </div>
    }
  },
})
