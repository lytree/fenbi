import { defineComponent, ref } from 'vue'
import { normalizeBaseUrl, serverLogin } from '../server-api'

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
      <div style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg)',
        padding: '24px',
      }}>
        <form
          style={{
            width: '360px',
            maxWidth: '100%',
            background: 'var(--bg-container)',
            borderRadius: '14px',
            boxShadow: 'var(--shadow)',
            padding: '28px 26px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{
              width: '34px',
              height: '34px',
              borderRadius: '9px',
              background: 'var(--primary-solid)',
              color: 'var(--on-primary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
            }}>题</span>
            <div style={{ lineHeight: 1.3 }}>
              <b style={{ fontSize: '16px' }}>{props.productName}</b>
              <div style={{ fontSize: '12px', color: 'var(--text-tertiary)' }}>登录中心服务端</div>
            </div>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
            服务地址
            <input
              value={baseUrl.value}
              spellcheck={false}
              placeholder="http://192.168.1.10:8787"
              onInput={(e) => { baseUrl.value = (e.target as HTMLInputElement).value }}
              style={inputStyle}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
            账号
            <input
              value={identifier.value}
              autocomplete="username"
              placeholder="邮箱 / 用户名"
              onInput={(e) => { identifier.value = (e.target as HTMLInputElement).value }}
              style={inputStyle}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
            密码
            <input
              type="password"
              value={password.value}
              autocomplete="current-password"
              placeholder="登录密码"
              onInput={(e) => { password.value = (e.target as HTMLInputElement).value }}
              style={inputStyle}
            />
          </label>

          {error.value ? (
            <div style={{ fontSize: '12px', color: 'var(--error)', lineHeight: 1.5 }}>{error.value}</div>
          ) : null}

          <button
            type="submit"
            disabled={busy.value}
            style={{
              height: '40px',
              border: 'none',
              borderRadius: '9px',
              background: 'var(--primary-solid)',
              color: 'var(--on-primary)',
              fontSize: '14px',
              fontWeight: 600,
              cursor: busy.value ? 'default' : 'pointer',
              opacity: busy.value ? 0.7 : 1,
            }}
          >
            {busy.value ? '登录中…' : '登录'}
          </button>

          <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', lineHeight: 1.6 }}>
            账号由服务端启动时创建（QBANK_ADMIN_*）。登录后浏览器会记住会话，过期时回到本页。
          </div>
        </form>
      </div>
    )
  },
})

const inputStyle = {
  height: '39px',
  border: '1px solid var(--border)',
  borderRadius: '9px',
  padding: '0 11px',
  fontSize: '13px',
  background: 'var(--bg-sunken)',
  color: 'inherit',
  outline: 'none',
}
