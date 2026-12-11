import { defineComponent } from 'vue'
import { loadVersions, state, versionReason } from '../store'
import { formatTime } from '../util'
import { loadServerSession } from '../server-api'

/**
 * 版本面板：只读的历史存档清单。
 *
 * 存档由覆盖发布时写入，面板不做回滚 / 删除——服务端没有整组快照，
 * 局域网那套 /api/version/* 也已经不在了，留着按钮只会点出 404。
 */
export default defineComponent({
  name: 'VersionPane',
  setup() {
    return () => {
      // 服务端只留单题 / 单卷的修订记录，不存整组快照：这里的「自动存一版」在服务端模式下不成立
      const server = !!loadServerSession()
      if (!state.paper) return <div class="pv-empty">还没有打开任何一组</div>
      if (state.paper.id <= 0) {
        return (
          <div class="pv-empty">
            这一组还没发布过，没有历史版本
            <br />
            {server ? '服务端不保存整组版本存档' : '覆盖发布之后，旧内容会自动存一版'}
          </div>
        )
      }

      return (
        <div class="ppane">
          <div class="ver-tip">
            <span>
              {server
                ? '服务端只保留单题 / 单卷的修订记录，不保存整组版本快照；覆盖发布后不能回滚到上一版。'
                : '覆盖发布 / 回滚之前，旧内容会先存一版（每组留最近 20 版）。'}
            </span>
            <button class="link-btn" onClick={() => loadVersions()}>刷新</button>
          </div>

          {state.versionLoading ? <div class="pv-empty">读取中…</div> : null}

          {!state.versionLoading && !state.versions.length
            ? (
              <div class="pv-empty">
                {server ? '服务端没有整组历史版本' : '还没有历史版本'}
                <br />
                {server ? '覆盖发布会直接替换当前内容' : '下次覆盖发布时会自动存一份'}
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
            </div>
          ))}
        </div>
      )
    }
  },
})
