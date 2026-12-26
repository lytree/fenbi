import { defineComponent, ref } from 'vue'
import { normalizeBaseUrl, serverLogin } from '../../shared/api/server-api'

/**
 * 中心服务端登录页（docs/21 §3）。
 *
 * 编辑器由服务端 `/web/` 托管时，所有内容都走 `/v1`，必须先拿到设备令牌；
 * 登录成功后把会话写到 localStorage 再整页刷新，让后续请求带上 Authorization。
 */
export default defineComponent({
  name: 'ServerLogin',
  props: {
    productName: { type: String, default: '题库编辑器' },
  },
  setup(props) {
    const baseUrl = ref(normalizeBaseUrl(window.location.origin) || window.location.origin)
    const identifier = ref('')
    const password = ref('')
    const busy = ref(false)
    const error = ref('')

    const submit = async () => {
      if (busy.value) return
      const base = normalizeBaseUrl(baseUrl.value)
      if (!base) {
        error.value = '服务地址不对，例：http://192.168.1.10:8787'
        return
      }
      if (!identifier.value.trim() || !password.value) {
        error.value = '请填写账号与密码'
        return
      }
      busy.value = true
      error.value = ''
      try {
        await serverLogin(base, identifier.value.trim(), password.value)
        // 会话已写入 localStorage；刷新后编辑器按服务器模式启动
        window.location.reload()
      } catch (e) {
        error.value = e instanceof Error ? e.message : '登录失败'
      } finally {
        busy.value = false
      }
    }

    return () => (
      <div class="login-shell">
        <form class="login-card"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <div class="login-brand">
            <span class="login-mark">题</span>
            <div>
              <b>{props.productName}</b>
              <span>登录中心服务端</span>
            </div>
          </div>

          <label class="login-field">服务地址
            <input class="field"
              readonly value={baseUrl.value}
              spellcheck={false}
              placeholder="http://192.168.1.10:8787"
              onInput={(e) => { baseUrl.value = (e.target as HTMLInputElement).value }}
            />
          </label>

          <label class="login-field">账号
            <input class="field"
              value={identifier.value}
              autocomplete="username"
              placeholder="邮箱 / 用户名"
              onInput={(e) => { identifier.value = (e.target as HTMLInputElement).value }}
            />
          </label>

          <label class="login-field">密码
            <input class="field"
              type="password"
              value={password.value}
              autocomplete="current-password"
              placeholder="登录密码"
              onInput={(e) => { password.value = (e.target as HTMLInputElement).value }}
            />
          </label>

          {error.value ? <div class="login-error" role="alert">{error.value}</div> : null}

          <button class="primary login-submit" type="submit" disabled={busy.value}>
            {busy.value ? '登录中…' : '登录'}
          </button>

          <div class="login-hint">
            账号由服务端启动时创建（QBANK_ADMIN_*）。登录后浏览器会记住会话，过期时回到本页。
          </div>
        </form>
      </div>
    )
  },
})
