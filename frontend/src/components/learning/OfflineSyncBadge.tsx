import { computed, defineComponent, onMounted, onUnmounted } from 'vue'
import { toast } from '../../features/editor/paper-store'
import {
  flushOutbox, offlineSyncState, refreshOfflineSyncSummary,
} from '../../features/learning/offline-sync'

/** 顶栏小组件：待同步 / 冲突 / 失败数量与手动重试；无待办时不占位。 */
export default defineComponent({
  name: 'OfflineSyncBadge',
  setup() {
    const count = computed(() => offlineSyncState.summary.total)
    const label = computed(() => {
      const summary = offlineSyncState.summary
      if (summary.conflict) return `${summary.conflict} 项待确认`
      if (summary.failed) return `${summary.failed} 项同步失败`
      return `${summary.pending} 项待同步`
    })

    const retry = async () => {
      const result = await flushOutbox(undefined, { force: true })
      if (result.synced) toast(`已补传 ${result.synced} 项`, 'ok')
      else if (result.conflicts) toast(`${result.conflicts} 项有服务端冲突，请打开成绩报告确认`, 'err')
      else if (result.failed) toast('仍未同步，请检查网络后重试', 'err')
      else toast('当前没有需要补传的数据', 'ok')
      await refreshOfflineSyncSummary()
    }

    const refresh = () => { void refreshOfflineSyncSummary() }
    onMounted(() => {
      refresh()
      window.addEventListener('qbank:records-changed', refresh)
    })
    onUnmounted(() => window.removeEventListener('qbank:records-changed', refresh))

    return () => {
      if (!count.value) return null
      return (
        <button
          class={['ghost', 'sm', 'offline-sync-badge', offlineSyncState.summary.conflict ? 'is-conflict' : '']}
          title="成绩、答案与复习事件已保存在本机；联网后自动补传"
          disabled={offlineSyncState.busy}
          onClick={() => void retry()}
        >
          {offlineSyncState.busy ? '正在补传…' : label.value}
        </button>
      )
    }
  },
})
