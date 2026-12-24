import { defineComponent, ref } from 'vue'
import { clearServerSession } from '../../shared/api/server-api'
import { errorMessage, portalLogin, type AuthResponse } from './portal-api'
import { Icon } from './portal-ui'

export default defineComponent({
  name: 'PortalLogin',
  props: {
    notice: { type: String, default: '' },
    reloadOnSuccess: { type: Boolean, default: false },
  },
  emits: ['success'],
  setup(props, { emit }) {
    const hosted = window.location.pathname.startsWith('/web')
    const initialBase = hosted
      ? window.location.origin
      : (() => {
          try { return localStorage.getItem('qbank-portal-base') || 'http://127.0.0.1:8787' } catch { return 'http://127.0.0.1:8787' }
        })()
    const baseUrl = ref(initialBase)
    const identifier = ref('')
    const password = ref('')
    const busy = ref(false)
    const error = ref('')
    const notice = ref(props.notice)

    const submit = async () => {
      if (busy.value) return
      if (!baseUrl.value.trim() || !identifier.value.trim() || !password.value) {
        error.value = '请填写服务地址、账号与密码'
        return
      }
      busy.value = true
      error.value = ''
      notice.value = ''
      try {
        const auth = await portalLogin(baseUrl.value, identifier.value, password.value)
        if (auth.role === 'student') {
          clearServerSession()
          error.value = '学生账号请使用 Android 学生端登录；Web 工作台仅面向教师与管理员。'
          return
        }
        try { localStorage.setItem('qbank-portal-base', baseUrl.value.trim()) } catch { /* 忽略 */ }
        if (props.reloadOnSuccess || window.location.hash.startsWith('#/editor')) {
          window.location.reload()
          return
        }
        emit('success', auth satisfies AuthResponse)
      } catch (e) {
        error.value = errorMessage(e)
      } finally {
        busy.value = false
      }
    }

    return () => (
      <div class="portal-root portal-login-root">
        <main class="portal-login-shell">
          <section class="portal-login-story" aria-label="QBank 教学工作台">
            <div class="portal-login-brand">
              <span class="portal-brand-mark">Q</span>
              <span>QBank <small>教学工作台</small></span>
            </div>
            <div class="portal-login-story-main">
              <div class="portal-eyebrow">TEACHING · REVIEW · GROWTH</div>
              <h1>让每一次作答，<br />都有清晰的回响。</h1>
              <p>集中查看学生与班级、批阅主观题、管理共享题库。教学事务在一处完成。</p>
              <div class="portal-login-points">
                <span><b>01</b> 作答记录与逐题批改</span>
                <span><b>02</b> 学生、班级与负责教师</span>
                <span><b>03</b> 题库解析与高级编辑发布</span>
              </div>
            </div>
            <div class="portal-login-foot">教师 / 管理员入口 · 学生请使用 Android 学生端</div>
          </section>

          <section class="portal-login-panel">
            <div class="portal-login-card">
              <div class="portal-login-mobile-brand">
                <span class="portal-brand-mark">Q</span>
                <b>QBank 教学工作台</b>
              </div>
              <div class="portal-eyebrow">WELCOME BACK</div>
              <h2>登录工作台</h2>
              <p class="portal-login-subtitle">使用学校分配的教师或管理员账号</p>

              <form class="portal-form" onSubmit={(event) => {
                event.preventDefault()
                void submit()
              }}>
                <label class="portal-field">
                  <span class="portal-field-label">服务地址</span>
                  <input class="portal-input portal-touch" value={baseUrl.value} spellcheck={false}
                    autocomplete="url" inputmode="url" placeholder="http://192.168.1.10:8787"
                    onInput={(event) => { baseUrl.value = (event.target as HTMLInputElement).value }} />
                </label>
                <label class="portal-field">
                  <span class="portal-field-label">账号</span>
                  <input class="portal-input portal-touch" value={identifier.value} spellcheck={false}
                    autocomplete="username" placeholder="教师账号 / 管理员账号"
                    onInput={(event) => { identifier.value = (event.target as HTMLInputElement).value }} />
                </label>
                <label class="portal-field">
                  <span class="portal-field-label">密码</span>
                  <input class="portal-input portal-touch" type="password" value={password.value}
                    autocomplete="current-password" placeholder="登录密码"
                    onInput={(event) => { password.value = (event.target as HTMLInputElement).value }} />
                </label>

                {notice.value ? <div class="portal-notice is-info" role="status">{notice.value}</div> : null}
                {error.value ? (
                  <div class="portal-notice is-error" role="alert">
                    <span class="portal-notice-icon">!</span>
                    <div class="portal-notice-body">{error.value}</div>
                  </div>
                ) : null}

                <button type="submit" class="portal-btn portal-btn-primary portal-login-submit" disabled={busy.value}>
                  {busy.value ? <><span class="portal-spinner" />正在登录…</> : <>进入工作台<Icon name="arrow" size={18} /></>}
                </button>
              </form>
              <p class="portal-login-help">登录状态保存在本机浏览器；过期或被停用后需重新登录。</p>
            </div>
          </section>
        </main>
      </div>
    )
  },
})
