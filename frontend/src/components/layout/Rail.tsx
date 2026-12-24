import { defineComponent } from 'vue'
import type { PropType } from 'vue'
import { editorUi, issueCounts, openReciteSubject, openTool, recite, state } from '../../store'
import { editCollection, mindmap, namedCollections, openCollection } from '../../store'
import type { EditorTool } from '../../store'
import { annotationHref } from '../../features/annotation/annotation-route'
import { currentSheet } from '../../features/editor/paper-store'
import { showHome } from '../../shared/ui/home-view'


/**
 * 左侧图标导航轨：整套界面的「功能地图」。
 *
 * 顶栏切换题库和背诵，导航轨显示当前模式的入口。
 *   视图    编辑 / 记录 / 批注
 *   工具    校验 / 版本 / 资源 / 服务器（弹层，不占版面）
 *
 * 窄屏时整条轨换成底部导航（见 styles.scss `.rail`）。
 */

/** 18×18 线性图标：统一 currentColor，不写死颜色 */
const Ico = ({ d }: { d: string }) => (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
)

const ICONS = {
  sets: 'M3.4 5.6h4l1.4 1.8h7.8v8.4a1 1 0 0 1-1 1H4.4a1 1 0 0 1-1-1V5.6Z',
  edit: 'M13.2 3.3a1.7 1.7 0 0 1 2.4 0l1.1 1.1a1.7 1.7 0 0 1 0 2.4l-8.8 8.8-3.6.9.9-3.6 8-8.6Z',
  clock: 'M10 3.4a6.6 6.6 0 1 0 0 13.2 6.6 6.6 0 0 0 0-13.2ZM10 6.2V10l2.6 1.6',
  shield: 'M10 3.2 15.6 5v4.4c0 3.4-2.3 5.7-5.6 6.9-3.3-1.2-5.6-3.5-5.6-6.9V5L10 3.2Zm-2.5 6.6 1.8 1.8 3.3-3.5',
  layers: 'M10 3.2 3.4 6.6 10 10l6.6-3.4L10 3.2ZM3.4 10 10 13.4 16.6 10M3.4 13.4 10 16.8l6.6-3.4',
  image: 'M3.6 4.6h12.8v10.8H3.6zM3.6 12.4l3.6-3.4 3 2.8 2.4-2.2 3.8 3.4M12.6 7.6h.01',
  server: 'M4 4.4h12v4H4zM4 11.6h12v4H4zM6.4 6.4h.01M6.4 13.6h.01',
  check: 'm4.5 9 3 3 7-7M4.5 15l3 3 9-9',
  import: 'M10 3.4v8.2M6.8 8.4 10 11.6l3.2-3.2M4 12.4v3.2a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-3.2',
  sun: 'M10 6.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8ZM10 2.4v1.4M10 16.2v1.4M2.4 10h1.4M16.2 10h1.4M4.6 4.6l1 1M14.4 14.4l1 1M15.4 4.6l-1 1M5.6 14.4l-1 1',
  moon: 'M15.6 11.8A6.4 6.4 0 0 1 8.2 4.4a6.6 6.6 0 1 0 7.4 7.4Z',
  sparkle: 'M10 3.2l1.5 3.9 3.9 1.5-3.9 1.5L10 14l-1.5-3.9L4.6 8.6l3.9-1.5L10 3.2ZM15.4 13.6l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7.7-1.7Z',
}

export default defineComponent({
  name: 'Rail',
  props: {
    /** 切到「编辑 / 记录」时由 App 负责展开右栏 */
    pickPane: { type: Function as PropType<(pane: 'answer' | 'records') => void>, required: true },
    /** 拉出 / 收起左侧套卷抽屉 */
    toggleSets: { type: Function as PropType<() => void>, required: true },
    setsOpen: { type: Boolean, default: false },
  },
  setup(props) {
    const goPane = (pane: 'answer' | 'records') => {
      // 闸门先于状态：窄屏收起了右栏，点导航也要把它拉出来
      props.pickPane(pane)
    }

    const tool = (kind: Extract<EditorTool, 'issue' | 'version' | 'resource' | 'server' | 'import' | 'grading' | 'completeness'>) => () => openTool(kind)
    const errCount = () => {
      const c = issueCounts()
      return c.errors + c.warns
    }
    const annotationEntryHref = () => {
      const sheet = currentSheet()
      const focused = sheet?.questions.find(q => q._uid === state.focused) ??
        sheet?.questions.find(q => state.selected.includes(q._uid))
      return annotationHref({
        paperGid: sheet?.serverGid,
        questionGid: focused?.serverGid,
      })
    }

    return () => {
      if (state.mode === 'recite') return (
        <nav class="rail recite-nav" aria-label="背诵编辑">
          <div class="rail-scroll">
            <div class="rail-group">
              {[
                { id: 'mindmap', title: '背诵集', icon: ICONS.layers },
                ...recite.subjects.map(s => ({ id: s.id, title: s.title, icon: s.id === 'library' ? ICONS.sets : ICONS.check })),
                { id: 'words', title: '词库', icon: ICONS.edit },
              ].map(item => {
                const active = recite.subject === item.id && (item.id !== 'mindmap' || !mindmap.collection)
                return <button key={item.id} class={['rail-item', active && 'on']}
                  title={item.title} aria-current={active ? 'page' : undefined}
                  onClick={() => item.id === 'mindmap' ? openCollection(null) : openReciteSubject(item.id)}>
                  <Ico d={item.icon} />
                  <span class="rl">{item.title}</span>
                </button>
              })}
              {namedCollections.value.map(name => {
                const active = recite.subject === 'mindmap' && mindmap.collection === name
                return <button key={'set:' + name} class={['rail-item', active && 'on']}
                  title={name} aria-current={active ? 'page' : undefined} onClick={() => openCollection(name)}>
                  <Ico d={ICONS.layers} /><span class="rl">{name}</span>
                </button>
              })}
              <button class="rail-item" title="新建背诵集" disabled={mindmap.loading} onClick={() => editCollection()}>
                <span aria-hidden="true">＋</span><span class="rl">新增</span>
              </button>
            </div>
            <div class="rail-sep" role="presentation" />
            <div class="rail-group">
              <button class={['rail-item', editorUi.tool === 'server' && 'on']} data-tool-tab="server" onClick={() => openTool('server')}>
                <Ico d={ICONS.server} /><span class="rl">服务器</span>
              </button>
            </div>
          </div>
        </nav>
      )
      return (
        <nav class="rail" aria-label="题库工具">
          <div class="rail-scroll">
            <div class="rail-group">
              <button
                class={['rail-item', !showHome.value && props.setsOpen && 'on']}
                title="套卷：拉出左侧题库列表"
                aria-expanded={props.setsOpen ? 'true' : 'false'}
                onClick={() => props.toggleSets()}
              >
                <Ico d={ICONS.sets} />
                <span class="rl">套卷</span>
              </button>
              <button
                class={['rail-item', !showHome.value && (state.pane === 'answer' || state.pane === 'preview' || state.pane === 'trial') && 'on']}
                title="编辑：题目列表 / 材料 / 分组板"
                aria-current={!showHome.value && (state.pane === 'answer' || state.pane === 'preview' || state.pane === 'trial') ? 'page' : undefined}
                onClick={() => goPane('answer')}
              >
                <Ico d={ICONS.edit} />
                <span class="rl">编辑</span>
              </button>
              <button
                class={['rail-item', !showHome.value && state.pane === 'records' && 'on']}
                title="记录：整库作答记录与逐题回看"
                aria-current={!showHome.value && state.pane === 'records' ? 'page' : undefined}
                onClick={() => goPane('records')}
              >
                <Ico d={ICONS.clock} />
                <span class="rl">记录</span>
              </button>
              <a
                class="rail-item"
                href={annotationEntryHref()}
                title="私有讲解与批注工作台（仅管理端，不公开）"
              >
                <Ico d="M4 4.5h12v11H9l-4 3v-3H4v-11Zm3 3h6M7 10.5h4" />
                <span class="rl">批注</span>
              </a>
            </div>

            <div class="rail-sep" role="presentation"></div>

            <div class="rail-group">
              <button class="rail-item" data-tool-tab="issue"
                title="校验：发布会被拦下 / 静默丢掉的坑" onClick={tool('issue')}>
                <Ico d={ICONS.shield} />
                <span class="rl">校验</span>
                {errCount()
                  ? <span class="rail-badge hot">{errCount()}</span>
                  : <span class="rail-badge ok">✓</span>}
              </button>
              <button class="rail-item" data-tool-tab="version"
                title="版本：历史存档（服务端模式只保留单题 / 单卷修订）" onClick={tool('version')}>
                <Ico d={ICONS.layers} />
                <span class="rl">版本</span>
                {state.versions.length ? <span class="rail-badge">{state.versions.length}</span> : null}
              </button>
              <button class="rail-item" data-tool-tab="resource"
                title="资源：本组图片的上传 / 替换 / 清理" onClick={tool('resource')}>
                <Ico d={ICONS.image} />
                <span class="rl">资源</span>
                {state.resources.length ? <span class="rail-badge">{state.resources.length}</span> : null}
              </button>
              <button class={['rail-item', !showHome.value && editorUi.tool === 'import' && 'on']} data-tool-tab="import"
                title="导入试卷：解析 xlsx / docx / csv / tsv / txt，校对后入库"
                aria-current={!showHome.value && editorUi.tool === 'import' ? 'page' : undefined}
                onClick={tool('import')}>
                <Ico d={ICONS.import} />
                <span class="rl">导入试卷</span>
              </button>
              <button class={['rail-item', !showHome.value && editorUi.tool === 'completeness' && 'on']} data-tool-tab="completeness"
                title="完整度：逐题补答案、解析、评分要点和分值" onClick={tool('completeness')}>
                <Ico d={ICONS.edit} />
                <span class="rl">完整度</span>
              </button>
              <button class={['rail-item', !showHome.value && editorUi.tool === 'grading' && 'on']} data-tool-tab="grading"
                title="批改：主观题待评、AI 建议与人工确认" onClick={tool('grading')}>
                <Ico d={ICONS.check} />
                <span class="rl">批改</span>
              </button>
              <button class={['rail-item', !showHome.value && editorUi.tool === 'server' && 'on']} data-tool-tab="server"
                title="服务器连接与整库迁移" onClick={tool('server')}>
                <Ico d={ICONS.server} />
                <span class="rl">服务器</span>
              </button>
            </div>
          </div>
        </nav>
      )
    }
  },
})
