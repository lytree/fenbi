import { computed, defineComponent } from 'vue'
import {
  downloadDraft, flushDraft, issueCounts, markDirty, markReciteDirty, openTool, publish, recite, resetRecite, saveRecite,
  publicationProgress, state, switchMode, toast, ui,
} from '../../store'
import { theme, toggleTheme } from '../../shared/ui/theme'
import { resetScale, scalePercent, uiScale, zoomIn, zoomOut } from '../../shared/ui/scale'
import { formatTime } from '../../shared/core/util'
import { showHome } from '../../shared/ui/home-view'
import type { WorkspaceActions } from '../../features/workspace/workspaces'

/** 明暗切换：白天显示月亮（切到夜间），夜里显示太阳 */
const ThemeIcon = () => {
  const dark = theme.mode === 'dark'
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true">
      {dark
        ? (
          <>
            <circle cx="8" cy="8" r="3.1" />
            <path d="M8 1.4v1.3M8 13.3v1.3M1.4 8h1.3M13.3 8h1.3M3.3 3.3l.9.9M11.8 11.8l.9.9M12.7 3.3l-.9.9M4.2 11.8l-.9.9" />
          </>
        )
        : <path d="M13.4 9.8A5.8 5.8 0 0 1 6.2 2.6a5.9 5.9 0 1 0 7.2 7.2Z" />}
    </svg>
  )
}

/** 顶栏：模式切换（题库 / 背诵）+ 标题 + 动作 */
export default defineComponent({
  name: 'TopBar',
  props: {
    workspaceTitle: String, canLeaveWorkspace: Function as import('vue').PropType<() => boolean>,
    workspaceActions: Object as import('vue').PropType<WorkspaceActions>,
  },
  setup(props) {
    const parentPath = computed(() => {
      const paper = state.paper
      if (!paper) return ''
      const sets = new Map(state.sets.map(set => [set.id, set]))
      // 拖动后以列表中的层级为准，新建套卷尚未入列时使用草稿的父级。
      const current = sets.get(paper.id)
      let id = current ? current.parentId : paper.parentId
      const seen = new Set([paper.id])
      const titles: string[] = []
      while (id && !seen.has(id)) {
        const parent = sets.get(id)
        if (!parent) break
        seen.add(id)
        titles.push(parent.title)
        id = parent.parentId
      }
      return titles.reverse().join(' / ')
    })


    const check = () => {
      if (!state.paper) return
      const { errors, warns } = issueCounts()
      openTool('issue')
      toast(
        errors ? `本地检查发现 ${errors} 个错误，发布会被拦下` : `本地检查通过${warns ? ` · ${warns} 条提醒` : ''}`,
        errors ? 'err' : 'ok',
      )
    }

    const runPublish = async () => {
      await publish()
    }

    return () => {
      const reciteMode = state.mode === 'recite'

      const isWords = recite.subject === 'words'
      const catalog = recite.catalog
      const workspace = props.workspaceActions
      // 服务器托管（/web）时题库与背诵都走服务端存储
      const serverHosted = typeof window !== 'undefined' && window.location.pathname.startsWith('/web')

      return (
        <header class="topbar">
          <button type="button" class="brand" title="返回主页" onClick={() => {
            if (props.canLeaveWorkspace && !props.canLeaveWorkspace()) return
            showHome.value = true
            if (state.mode !== 'paper') void switchMode('paper')
          }}>
            <span class="logo">题</span>
            <span class="brand-text">
              <b>题库编辑器</b>
              <span class="ws">{serverHosted ? '中心服务端 · 题库与背诵' : '手机里的题库 · 局域网直连'}</span>
            </span>
          </button>

          <div class={['mode-seg', 'seg']} title="切换：题库编辑 / 背诵词库编辑">
            <button
              class={['seg-btn', !reciteMode && 'on']}
              onClick={() => {
                if (!props.canLeaveWorkspace || props.canLeaveWorkspace()) void switchMode('paper')
              }}
            >
              题库
            </button>
            <button
              class={['seg-btn', reciteMode && 'on']}
              onClick={() => { if (!props.canLeaveWorkspace) void switchMode('recite') }}
            >
              背诵
            </button>
          </div>

          {props.workspaceTitle && <div class="title-wrap">
            <div class="set-title"><div class="stem-preview" title={props.workspaceTitle}>{props.workspaceTitle}</div></div>
            {!!workspace?.count && <span class="dirty">未发布 {workspace.count}</span>}
            {!!workspace?.count && <button class="ghost sm" onClick={workspace.download}>下载草稿</button>}
            {!!workspace?.count && !!workspace.savedAt && !workspace.dirty &&
              <span class="draft-saved" title="草稿已保存到本机浏览器">已自动保存 {formatTime(workspace.savedAt)}</span>}
          </div>}
          {props.canLeaveWorkspace ? null : reciteMode
            ? (
              <div class="title-wrap">
                {recite.subject === 'mindmap'
                  ? <strong>背诵集</strong>
                  : recite.subject === 'library'
                  ? <strong>政治理论</strong>
                  : isWords
                  ? (
                    <input class="paper-name" value="词条词库（背诵 → 词库）" readonly />
                  )
                  : (
                    <input
                      class="paper-name"
                      value={catalog?.title ?? ''}
                      readonly={!catalog}
                      spellcheck={false}
                      placeholder="这块背诵内容的标题（App 弹层顶部显示）"
                      onInput={(e) => {
                        if (!catalog) return
                        catalog.title = (e.target as HTMLInputElement).value
                        markReciteDirty()
                      }}
                    />
                  )}
                {recite.dirty ? <span class="dirty">未保存</span> : null}
                {catalog?.hasEdits && !recite.dirty
                  ? <span class="draft-saved">{serverHosted ? '服务端有覆盖版' : '手机上有覆盖版'}</span>
                  : null}
              </div>
            )
            : showHome.value ? null : (
              <div class="title-wrap">
                <div class="set-title" title={[parentPath.value, state.paper?.name].filter(Boolean).join(' / ')}>
                  {parentPath.value && <div class="set-path">{parentPath.value}</div>}
                  <input
                    class="paper-name"
                    aria-label="当前套卷名称"
                    value={state.paper?.name ?? ''}
                    readonly={!state.paper}
                    spellcheck={false}
                    placeholder="这一组叫什么（会成为 App 首页的标题）"
                    onInput={(e) => {
                      if (!state.paper) return
                      state.paper.name = (e.target as HTMLInputElement).value
                      markDirty()
                    }}
                  />
                </div>
                {state.dirty ? <span class="dirty">未发布</span> : null}
                {state.dirty && <button class="ghost sm" onClick={downloadDraft}>下载草稿</button>}
                {state.dirty && ui.draftFailed && (
                  <span role="alert">本机保存失败，最新改动仅在本页
                    <button class="ghost sm" onClick={flushDraft}>重试</button>
                  </span>
                )}
                {state.dirty && ui.draftSavedAt
                  ? (
                    <span class="draft-saved" title="改动已存到本机浏览器，关掉页面也不会丢；草稿不设过期时间">
                      已自动保存 {formatTime(ui.draftSavedAt)}
                    </span>
                  )
                  : null}
              </div>
            )}

          <div class="top-actions">
            {/* 界面缩放：字号连着间距一起放大缩小，百分比点一下回 100% */}
            <div class="scale-seg" role="group" aria-label="界面缩放" title="界面缩放：字号等一起放大缩小">
              <button
                class="scale-btn"
                title="缩小（Ctrl -）"
                aria-label="缩小界面"
                onClick={() => { zoomOut(); toast(`界面缩放 ${scalePercent()}`, 'ok') }}
              >
                A−
              </button>
              <button
                class={['scale-btn', 'scale-cur', uiScale.level !== 1 && 'non-default']}
                title="恢复 100%（Ctrl 0）"
                onClick={() => { resetScale(); toast('界面缩放 100%', 'ok') }}
              >
                {scalePercent()}
              </button>
              <button
                class="scale-btn"
                title="放大（Ctrl =）"
                aria-label="放大界面"
                onClick={() => { zoomIn(); toast(`界面缩放 ${scalePercent()}`, 'ok') }}
              >
                A+
              </button>
            </div>
            <button
              class="theme-btn"
              title={theme.mode === 'dark' ? '切到白天' : '切到夜间'}
              aria-label={theme.mode === 'dark' ? '切到白天' : '切到夜间'}
              onClick={toggleTheme}
            >
              <ThemeIcon />
            </button>
            {workspace ? <>
              <button class="ghost" disabled={workspace.busy || !workspace.pending} title="将当前工作集的本机草稿同步到云端"
                onClick={() => void workspace.syncDrafts()}>同步草稿</button>
              <button class="ghost" disabled={workspace.busy || !props.workspaceTitle}
                onClick={() => workspace.check()}>检查全部分类</button>
              <button class="primary" disabled={workspace.busy || !workspace.count}
                title="检查并发布当前工作集所有分类的草稿，包括筛选外的条目"
                onClick={() => void workspace.publish()}>
                {workspace.busy ? '处理中…' : '发布到背诵库'}<kbd>Ctrl S</kbd>
              </button>
            </> : props.canLeaveWorkspace ? null : reciteMode
              ? (
                <>
                  {!isWords && catalog
                    ? (
                      <>
                        <button class="ghost" disabled={ui.busy} onClick={() => void resetRecite()}>
                          重置为内置
                        </button>
                        <button
                          class="primary"
                          disabled={ui.busy}
                          title={serverHosted
                            ? '整份覆盖服务端上的这块内容'
                            : '整份覆盖手机上的这块内容'}
                          onClick={() => void saveRecite()}
                        >
                          {ui.busy ? '保存中…' : serverHosted ? '保存到服务端' : '保存到手机'}
                          <kbd>Ctrl S</kbd>
                        </button>
                      </>
                    )
                    : null}
                </>
              )
              : (
                <>
                  <button class="ghost" disabled={!state.paper} onClick={check}>检查全部卷</button>
                  <button
                    class="primary"
                    disabled={!state.paper || ui.busy}
                    title={serverHosted ? '检查全部工作表并保存到服务端题库，下载权限在发布状态中设置' : '检查全部工作表并写入题库'}
                    onClick={runPublish}
                  >
                    {publicationProgress.total
                      ? `处理权限 ${publicationProgress.done}/${publicationProgress.total}`
                      : ui.busy ? '发布中…' : '发布到题库'}
                    <kbd>Ctrl S</kbd>
                  </button>
                </>
              )}
          </div>
        </header>
      )
    }
  },
})
