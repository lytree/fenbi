import { defineComponent, onMounted, ref } from 'vue'
import { loadServerSession, request, type ServerQuestion } from '../../shared/api/server-api'
import { mapServerQuestion } from '../../features/editor/server-edit'
import { renderMaterial, renderStem } from '../../shared/render/markdown'
import { answerText, normKeys, optionListHtml } from '../../shared/render/qview'
import { TYPE_LABEL, versionReason } from '../../store'
import { formatTime } from '../../shared/core/util'
import { initTheme } from '../../shared/ui/theme'
import { initScale } from '../../shared/ui/scale'

interface Snapshot {
  savedAt: number
  reason: string
  paper: { name: string; description: string; totalScore: number; durationMin: number }
  questions: ServerQuestion[]
}

export default defineComponent({
  name: 'VersionView',
  props: {
    gid: { type: String, required: true },
    id: { type: String, required: true },
  },
  setup(props) {
    const snapshot = ref<Snapshot>()
    const error = ref('')
    onMounted(async () => {
      initTheme()
      initScale()
      try {
        const session = loadServerSession()
        if (!session || !props.gid || !/^\d+$/.test(props.id)) throw new Error('历史版本链接无效')
        const path = `/v1/papers/${encodeURIComponent(props.gid)}/versions/${props.id}`
        snapshot.value = await request<Snapshot>(session, path)
        document.title = `${snapshot.value.paper.name} · ${formatTime(snapshot.value.savedAt)} · 历史版本`
      } catch (e) {
        error.value = e instanceof Error ? e.message : '读取历史版本失败'
      }
    })

    return () => {
      const data = snapshot.value
      if (!data) return <div class="full-loading">{error.value || '正在读取历史版本…'}</div>
      const paper = data.paper
      return (
        <div class="full-root">
          <header class="fullbar">
            <div class="full-brand-text">
              <b>{paper.name} · 历史版本（只读）</b>
              <span class="full-meta">{formatTime(data.savedAt)} · {versionReason(data.reason)} · {data.questions.length} 题
                {paper.totalScore > 0 ? ` · ${paper.totalScore} 分` : ''}
                {paper.durationMin > 0 ? ` · ${paper.durationMin} 分钟` : ''}
              </span>
            </div>
          </header>
          <main class="fullmain">
            <div class="fullsheet is-answer">
              <div class="ppane paper">
                {paper.description ? <p>{paper.description}</p> : null}
                {!data.questions.length ? <div class="pv-empty">这一版没有题目</div> : null}
                {data.questions.map((raw, index) => {
                  const q = mapServerQuestion(raw)
                  return (
                    <article class="pv-q" key={raw.gid}>
                      {q.material && q.material !== data.questions[index - 1]?.material
                        ? <div class="pv-mat" innerHTML={renderMaterial(q.material)} /> : null}
                      <div class="pv-tagrow">
                        <span class="pv-no">{index + 1}.</span>
                        <span class="pv-tag">{TYPE_LABEL[q.type] || q.type}</span>
                        {q.disabled ? <span class="pv-tag">已停用</span> : null}
                        {q.subject} {q.score ? `${q.score} 分` : ''}
                      </div>
                      <div class="pv-stem" innerHTML={renderStem(q.stem)} />
                      <div innerHTML={optionListHtml(q, { keys: normKeys(q.type, q.answer), userKeys: [] })} />
                      <b>参考答案</b>
                      <div innerHTML={renderStem(answerText(q.type, q.answer) || '待补')} />
                      {q.analysis ? <><b>解析</b><div innerHTML={renderStem(q.analysis)} /></> : null}
                      {q.knowledge ? <p>知识点　{q.knowledge}</p> : null}
                    </article>
                  )
                })}
              </div>
            </div>
          </main>
        </div>
      )
    }
  },
})
