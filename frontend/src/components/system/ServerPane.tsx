import { defineComponent, ref } from 'vue'
import { closeTool } from '../../store'
import LearningTransfer from './LearningTransfer'
import { clearServerSession, loadServerSession, serverLogin } from '../../shared/api/server-api'

/**
 * 服务端连接和整库迁移。下载权限由工作表管理。
 *
 * 由服务端托管（`/web/`）时，这里也是编辑器的登录入口：登录成功后整页刷新，
 * 编辑器进入服务器模式，直接在「题库 / 组 / 卷 / 题」上编辑并发布。
 */
export default defineComponent({
  name: 'ServerPane',
  setup() {
    // 被服务端托管时，地址就是当前页面，省得用户手填
    const hosted = typeof window !== 'undefined' && window.location.pathname.startsWith('/web')
    const session = ref(loadServerSession())
    const baseUrl = ref(session.value?.baseUrl ?? (hosted ? window.location.origin : ''))
    const identifier = ref(session.value?.identifier ?? '')
    const password = ref('')
    const loading = ref(false)
    const error = ref('')

    const fail = (e: unknown) => { error.value = e instanceof Error ? e.message : '请求失败' }

    const login = async () => {
      if (loading.value) return
      if (!baseUrl.value.trim() || !identifier.value.trim() || !password.value) {
        error.value = '把服务地址、账号、密码都填上'
        return
      }
      loading.value = true
      error.value = ''
      try {
        const s = await serverLogin(baseUrl.value, identifier.value, password.value)
        session.value = s
        password.value = ''
        // 由服务器托管（/web）时，登录成功直接重载进入「服务器模式」编辑器
        if (window.location.pathname.startsWith('/web')) window.location.reload()
      } catch (e) {
        fail(e)
      } finally {
        loading.value = false
      }
    }

    const logout = () => {
      clearServerSession()
      session.value = null
      error.value = ''
      if (window.location.pathname.startsWith('/web')) window.location.reload()
    }

    return () => (
      <div class="server-pane" data-server-pane>
        {!session.value
          ? (
            <div class="srv-login">
              <div class="spec-section">
                <div class="spec-section-head">
                  <b>登录中心服务端</b>
                  <span class="mini-hint">登录后可浏览与编辑当前服务端题库</span>
                </div>
                <label class="spec-field">
                  <span>服务地址</span>
                  <input
                    class="field"
                    value={baseUrl.value}
                    placeholder="如 http://192.168.1.10:8787"
                    onInput={(e) => { baseUrl.value = (e.target as HTMLInputElement).value }}
                  />
                </label>
                <div class="spec-grid-row">
                  <label class="spec-field">
                    <span>账号</span>
                    <input
                      class="field"
                      value={identifier.value}
                      onInput={(e) => { identifier.value = (e.target as HTMLInputElement).value }}
                    />
                  </label>
                  <label class="spec-field">
                    <span>密码</span>
                    <input
                      class="field"
                      type="password"
                      value={password.value}
                      onKeydown={(e) => { if ((e as KeyboardEvent).key === 'Enter') void login() }}
                      onInput={(e) => { password.value = (e.target as HTMLInputElement).value }}
                    />
                  </label>
                </div>
                <div class="srv-actions">
                  <button class="primary sm" disabled={loading.value} onClick={() => void login()}>
                    {loading.value ? '登录中…' : '登录'}
                  </button>
                </div>
              </div>
            </div>
          )
          : (
            <>
              <div class="srv-head">
                <b>当前连接</b>
                <span class="mini-hint">{session.value.identifier} @ {session.value.baseUrl}</span>
                <span class="grow"></span>
                <button class="ghost sm" onClick={() => { logout() }}>退出登录</button>
                <button class="ghost sm" onClick={() => closeTool()}>关闭</button>
              </div>

              <LearningTransfer importing />
              <LearningTransfer library />
              <LearningTransfer importing library />
            </>
          )}

        {error.value
          ? <div class="lesson-notice error" role="alert">{error.value}</div>
          : null}

        {loading.value ? <div class="srv-loading">读取中…</div> : null}
      </div>
    )
  },
})
