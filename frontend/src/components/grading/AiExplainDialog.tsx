import { defineComponent, nextTick, ref } from 'vue'
import {
  explainQuestion, hasDirectKey, loadAiSettings, saveAiSettings,
  type AIChatMessage, type AiSource,
} from '../../shared/api/ai'
import { toast } from '../../features/editor/paper-store'
import type { Question } from '../../types'

/** 单题 AI 讲解 / 追问；服务端与自定义直连共用一个入口。 */
export default defineComponent({
  name: 'AiExplainDialog',
  props: {
    settingsOnly: Boolean,
    question: { type: Object as () => Question, required: true },
    onClose: { type: Function as unknown as () => () => void, required: true },
  },
  setup(props) {
    const settings = ref(loadAiSettings())
    const showSettings = ref(props.settingsOnly)
    const apiKey = ref('')
    const messages = ref<AIChatMessage[]>([])
    const output = ref('')
    const followUp = ref('')
    const busy = ref(false)
    const error = ref('')
    const bodyEl = ref<HTMLElement>()

    const run = async (text?: string) => {
      if (busy.value) return
      busy.value = true
      error.value = ''
      try {
        const answer = await explainQuestion(props.question, messages.value, text)
        messages.value = [
          ...messages.value,
          ...(text ? [{ role: 'user' as const, content: text }] : []),
          { role: 'assistant' as const, content: answer },
        ]
        output.value = answer
        followUp.value = ''
        await nextTick()
        bodyEl.value?.scrollTo({ top: bodyEl.value.scrollHeight })
      } catch (e) {
        error.value = e instanceof Error ? e.message : 'AI 请求失败'
      } finally {
        busy.value = false
      }
    }

    const saveSettings = () => {
      if (settings.value.source === 'direct' && !settings.value.baseUrl.trim()) {
        error.value = '请填写接口地址'
        return
      }
      if (settings.value.source === 'direct' && !settings.value.model.trim()) {
        error.value = '请填写模型名'
        return
      }
      saveAiSettings(settings.value, apiKey.value)
      // 留空表示保留当前会话 Key；切换到服务端也不应清掉直连配置。
      apiKey.value = ''
      if(props.settingsOnly){props.onClose();return}
      showSettings.value = false
      error.value = ''
      toast('AI 设置已保存', 'ok')
    }

    if(!props.settingsOnly)void nextTick(() => { if (!messages.value.length) void run() })

    return () => (
      <div class="modal-mask" onClick={(e) => { if (e.target === e.currentTarget) props.onClose() }}>
        <section class="modal-card ai-explain-card" role="dialog" aria-modal="true" aria-label={props.settingsOnly?'AI 设置':'AI 解析本题'}>
          <header class="modal-head">
            <div>
              <b>{props.settingsOnly?'AI 设置':'AI 解析本题'}</b>
              <span class="modal-sub">
                {settings.value.source === 'server' ? '中心服务端统一接入' : `自定义模型 · ${settings.value.model}`}
              </span>
            </div>
            <span class="modal-head-actions">
              {!props.settingsOnly&&<button class="link-btn" onClick={() => { showSettings.value = !showSettings.value }}>
                AI 设置
              </button>}
              <button class="icon-btn" aria-label="关闭" onClick={props.onClose}>×</button>
            </span>
          </header>

          {showSettings.value
            ? (
              <div class="ai-settings">
                <div class="seg">
                  {(['server', 'direct'] as AiSource[]).map((source) => (
                    <button class={['seg-btn', settings.value.source === source && 'on']}
                      onClick={() => { settings.value.source = source }}>
                      {source === 'server' ? '服务端 AI' : '自定义直连'}
                    </button>
                  ))}
                </div>
                {settings.value.source === 'server'
                  ? <p class="mini-hint">复用云同步登录令牌；模型与密钥由服务端配置，未同步题发送当前题面。</p>
                  : (
                    <>
                      <label class="field-label">
                        接口地址（OpenAI 兼容 Responses）
                        <input class="field" value={settings.value.baseUrl}
                          onInput={(e) => { settings.value.baseUrl = (e.target as HTMLInputElement).value }}
                          placeholder="https://api.openai.com/v1" />
                      </label>
                      <label class="field-label">
                        模型
                        <input class="field" value={settings.value.model}
                          onInput={(e) => { settings.value.model = (e.target as HTMLInputElement).value }}
                          placeholder="gpt-4.1-mini" />
                      </label>
                      <label class="field-label">
                        本次会话 API Key
                        <input class="field" type="password" autocomplete="off" value={apiKey.value}
                          onInput={(e) => { apiKey.value = (e.target as HTMLInputElement).value }}
                          placeholder={hasDirectKey() ? '已保存；留空保持不变' : '仅保存在当前标签页会话中'} />
                      </label>
                      <p class="mini-hint">题目会直接发送到你填写的端点；请勿在不可信网络使用 HTTP。</p>
                    </>
                  )}
                <button class="primary" onClick={saveSettings}>保存设置</button>
              </div>
            )
            : null}

          {props.settingsOnly ? (error.value && <div role="alert" class="exam-note err">{error.value}</div>) : <>
          <div class="ai-chat-body" ref={bodyEl}>
            {messages.value.length
              ? messages.value.map((message) => (
                <div class={['ai-message', message.role]}>
                  <span class="ai-role">{message.role === 'user' ? '我的追问' : 'AI'}</span>
                  <div class="ai-text">{message.content}</div>
                </div>
              ))
              : <div class="pv-empty">{busy.value ? '正在生成讲解…' : '点击下方按钮生成讲解'}</div>}
            {busy.value && messages.value.length ? <div class="ai-typing">AI 正在思考…</div> : null}
            {error.value ? <div class="exam-note err">{error.value}</div> : null}
          </div>

          <footer class="ai-chat-foot">
            <textarea class="exam-textarea ai-followup" rows={2} value={followUp.value}
              onInput={(e) => { followUp.value = (e.target as HTMLTextAreaElement).value }}
              placeholder="继续追问这道题…"
              onKeydown={(e: KeyboardEvent) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (followUp.value.trim()) void run(followUp.value)
                }
              }}></textarea>
            <div class="ai-chat-actions">
              <button class="ghost" disabled={busy.value} onClick={() => void run()}>重新讲解</button>
              <button class="primary" disabled={busy.value || !followUp.value.trim()}
                onClick={() => void run(followUp.value)}>
                {busy.value ? '请求中…' : '发送追问'}
              </button>
            </div>
          </footer>
          </>}
        </section>
      </div>
    )
  },
})
