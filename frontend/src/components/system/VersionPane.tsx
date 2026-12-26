import { defineComponent } from 'vue'
import {
  createPaperVersion, currentSheet, deletePaperVersion, loadVersions, restorePaperVersion,
  state, ui, versionReason,
} from '../../store'
import { formatTime } from '../../shared/core/util'
import { loadServerSession } from '../../shared/api/server-api'

/**
 * 版本面板：列出历史存档。
 *
 * 服务端按「单卷」存快照：覆盖发布会自动存一版，也可以手动存、恢复、删除；
 * 本地模式没有服务端快照，只读展示 /api/versions 的结果。
 */
export default defineComponent({
  name: 'VersionPane',
  setup() {
    return () => {
      const server = !!loadServerSession()
      if (!state.paper) return <div class="pv-empty">还没有打开任何一组</div>
      if (state.paper.id <= 0) {
        return (
          <div class="pv-empty">
            这一组还没发布过，没有历史版本
            <br />
            {server ? '先发布到服务器，之后每次覆盖发布都会自动存一版' : '覆盖发布之后，旧内容会自动存一版'}
          </div>
        )
      }

      const gid = server ? (currentSheet()?.serverGid ?? '') : ''
      if (server && !gid) {
        return (
          <div class="pv-empty">
            这一卷还没同步到服务器
            <br />
            先发布一次，之后就能按卷存版本
          </div>
        )
      }

      return (
        <div class="ppane">
          <div class="ver-tip">
            <span>
              {server
                ? '服务端按卷保存快照：覆盖发布会自动存一版，也可以手动存一版（每卷留最近 20 版）。'
                : '覆盖发布 / 回滚之前，旧内容会先存一版（每组留最近 20 版）。'}
            </span>
            {server
              ? <button class="link-btn" disabled={ui.busy} onClick={() => void createPaperVersion()}>存一版</button>
              : null}
            <button class="link-btn" onClick={() => loadVersions()}>刷新</button>
          </div>

          {state.versionLoading ? <div class="pv-empty">读取中…</div> : null}

          {!state.versionLoading && !state.versions.length
            ? (
              <div class="pv-empty">
                {server ? '这一卷还没有历史版本' : '还没有历史版本'}
                <br />
                {server ? '覆盖发布或点「存一版」时会自动保存' : '下次覆盖发布时会自动存一份'}
              </div>
            )
            : null}

          {state.versions.map((v) => (
            <div key={v.id} class="ver-item">
              <div class="ver-main">
                <div class="ver-time">
                  {formatTime(v.savedAt)}
                  <span class="ver-reason">{versionReason(v.reason)}</span>
                </div>
                <div class="ver-meta">{v.paperCount} 卷 · {v.questionCount} 题</div>
              </div>
              {server
                ? (
                  <div class="ver-actions">
                    <a class="link-btn" target="_blank" rel="noopener noreferrer"
                      href={`?view=version&paper=${encodeURIComponent(gid)}&version=${encodeURIComponent(v.id)}`}>查看</a>
                    <button
                      class="link-btn"
                      disabled={ui.busy}
                      onClick={() => void restorePaperVersion(v.id)}
                    >
                      恢复
                    </button>
                    <button
                      class="link-btn"
                      disabled={ui.busy}
                      onClick={() => void deletePaperVersion(v.id)}
                    >
                      删
                    </button>
                  </div>
                )
                : null}
            </div>
          ))}
        </div>
      )
    }
  },
})
