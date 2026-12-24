import { defineComponent, onMounted, ref, type PropType } from 'vue'
import { askConfirm } from '../../store'
import { serverUploadLocalToRemote, type ServerSession } from '../../shared/api/server-api'

export default defineComponent({
  name: 'LibraryTransfer',
  props: { session: { type: Object as PropType<ServerSession>, required: true } },
  setup(props) {
    const supported = ref(false)
    const error = ref('')
    // 本机（QBank.Web）→ 中心服务端：只在当前会话就是本机服务时出现。
    const remoteBaseUrl = ref('')
    const remoteIdentifier = ref('')
    const remotePassword = ref('')
    const uploading = ref(false)
    const uploadMessage = ref('')

    onMounted(async () => {
      // 同源的中心服务器也托管 /web/，只有本机客户端提供整库迁移接口。
      try {
        if (new URL(props.session.baseUrl).origin !== window.location.origin) return
        const response = await fetch('/healthz')
        supported.value = response.ok && (await response.json()).mode === 'web-client'
      } catch {
        supported.value = false
      }
    })

    const uploadLocal = async () => {
      const s = props.session
      if (uploading.value) return
      if (!remoteBaseUrl.value.trim() || !remoteIdentifier.value.trim() || !remotePassword.value) {
        error.value = '把目标服务地址、账号、密码都填上'
        return
      }
      const target = remoteBaseUrl.value.trim()
      if (!await askConfirm('确认迁移整库', `将本机快照恢复到 ${target} 会替换目标服务端原有题库。确认已备份目标数据并继续？`, '替换目标题库')) return
      uploading.value = true
      error.value = ''
      uploadMessage.value = ''
      try {
        const result = await serverUploadLocalToRemote(s, {
          baseUrl: target,
          identifier: remoteIdentifier.value.trim(),
          password: remotePassword.value,
        })
        uploadMessage.value = `已上传并恢复，快照 ${result.snapshotId}`
        remotePassword.value = ''
      } catch (e) {
        error.value = e instanceof Error ? e.message : '迁移失败'
      } finally {
        uploading.value = false
      }
    }

    return () => supported.value && (
      <details class="srv-transfer">
        <summary>整库迁移（将替换目标服务端题库）</summary>
        <div class="spec-section">
          <span class="mini-hint">仅用于将本机快照恢复到另一台服务器。修改试卷下载权限无需迁移。</span>
          <label class="spec-field">
            <span>目标服务地址</span>
            <input
              class="field"
              value={remoteBaseUrl.value}
              placeholder="如 https://qbank.example.com"
              onInput={(e) => { remoteBaseUrl.value = (e.target as HTMLInputElement).value }}
            />
          </label>
          <div class="spec-grid-row">
            <label class="spec-field">
              <span>账号</span>
              <input
                class="field"
                value={remoteIdentifier.value}
                onInput={(e) => { remoteIdentifier.value = (e.target as HTMLInputElement).value }}
              />
            </label>
            <label class="spec-field">
              <span>密码</span>
              <input
                class="field"
                type="password"
                value={remotePassword.value}
                onInput={(e) => { remotePassword.value = (e.target as HTMLInputElement).value }}
              />
            </label>
          </div>
          <div class="srv-actions">
            <button class="primary sm" disabled={uploading.value} onClick={() => void uploadLocal()}>
              {uploading.value ? '迁移中…' : '迁移并替换目标题库'}
            </button>
            {uploadMessage.value ? <span class="mini-hint">{uploadMessage.value}</span> : null}
          </div>
        </div>
        {error.value && <div class="lesson-notice error" role="alert">{error.value}</div>}
      </details>
    )
  },
})
