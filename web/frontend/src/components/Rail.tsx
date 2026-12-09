import { defineComponent } from 'vue'
import type { PropType } from 'vue'
import { editorUi, issueCounts, openTool, state, switchMode } from '../store'
import type { EditorTool } from '../store'
import { reviewUi } from '../review'
import { annotationHref } from '../annotation-route'
import { currentSheet } from '../paper-store'
import { ATMOSPHERE_HINT, ATMOSPHERE_LABEL, atmosphere, cycleAtmosphere, theme, toggleTheme } from '../theme'
import type { Atmosphere } from '../theme'

/**
 * 左侧图标导航轨：整套界面的「功能地图」。
 *
 * 版式按设计文档 V2 重组——不再把所有能力塞进顶栏和右栏页签，而是分三组：
 *   工作区  题库 / 背诵（服务端托管时背诵走服务端存储）
 *   视图    编辑 / 记录 / 复习（编辑回到三栏，记录与复习铺成宽幅工作区）
 *   工具    校验 / 版本 / 资源 / 服务器（弹层，不占版面）
 * 底部是环境光（晨雾→晨光→暮色）与明暗切换。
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
  book: 'M4 4.2h5.2A2.8 2.8 0 0 1 12 7v9.3H6.8A2.8 2.8 0 0 1 4 13.5V4.2Zm12 0h-2.8A2.8 2.8 0 0 0 10.4 7v9.3H14a2.8 2.8 0 0 0 2.8-2.8V4.2Z',
  cards: 'M3.6 6.4h8.8v9.2H3.6zM7 3.8h9.4v9.6',
  sets: 'M3.4 5.6h4l1.4 1.8h7.8v8.4a1 1 0 0 1-1 1H4.4a1 1 0 0 1-1-1V5.6Z',
  edit: 'M13.2 3.3a1.7 1.7 0 0 1 2.4 0l1.1 1.1a1.7 1.7 0 0 1 0 2.4l-8.8 8.8-3.6.9.9-3.6 8-8.6Z',
  clock: 'M10 3.4a6.6 6.6 0 1 0 0 13.2 6.6 6.6 0 0 0 0-13.2ZM10 6.2V10l2.6 1.6',
  repeat: 'M4.2 8.2A6 6 0 0 1 15.6 8M15.8 11.8A6 6 0 0 1 4.4 12M15.6 5.2v3h-3M4.4 14.8v-3h3',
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
    /** 切到「编辑 / 记录 / 复习」时由 App 负责展开右栏 */
    pickPane: { type: Function as PropType<(pane: 'answer' | 'records' | 'review') => void>, required: true },
    /** 拉出 / 收起左侧套卷抽屉 */
    toggleSets: { type: Function as PropType<() => void>, required: true },
    setsOpen: { type: Boolean, default: false },
  },
  setup(props) {
    const goPane = (pane: 'answer' | 'records' | 'review') => {
      // 闸门先于状态：窄屏收起了右栏，点导航也要把它拉出来
      props.pickPane(pane)
    }

    const tool = (kind: Extract<EditorTool, 'issue' | 'version' | 'resource' | 'server' | 'import' | 'grading' | 'completeness'>) => () => openTool(kind)
    const errCount = () => {
      const c = issueCounts()
      return c.errors + c.warns
    }
    const atmosphereLabel = (a: Atmosphere) => ATMOSPHERE_LABEL[a]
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
      const paper = state.mode === 'paper'
      return (
        <nav class="rail" aria-label="主导航">
          <div class="rail-scroll">
            {/* 工作区：题库 / 背诵。服务端托管时背诵内容存在服务端 recite_docs */}
            <div class="rail-group">
              <button
                class={['rail-item', paper && 'on']}
                title="题库编辑"
                aria-current={paper ? 'page' : undefined}
                onClick={() => { if (!paper) void switchMode('paper') }}
              >
                <Ico d={ICONS.book} />
                <span class="rl">题库</span>
              </button>
              <button
                class={['rail-item', !paper && 'on']}
                title="背诵词库 / 政治 / 常识 / 导图"
                aria-current={!paper ? 'page' : undefined}
                onClick={() => { if (paper) void switchMode('recite') }}
              >
                <Ico d={ICONS.cards} />
                <span class="rl">背诵</span>
              </button>
            </div>

            {paper
              ? (
                <>
                  <div class="rail-sep" role="presentation"></div>

                  <div class="rail-group">
                    <button
                      class={['rail-item', props.setsOpen && 'on']}
                      title="套卷：拉出左侧题库列表"
                      aria-expanded={props.setsOpen ? 'true' : 'false'}
                      onClick={() => props.toggleSets()}
                    >
                      <Ico d={ICONS.sets} />
                      <span class="rl">套卷</span>
                    </button>
                    <button
                      class={['rail-item', state.pane === 'answer' && 'on']}
                      title="编辑：题目列表 / 材料 / 分组板"
                      aria-current={state.pane === 'answer' ? 'page' : undefined}
                      onClick={() => goPane('answer')}
                    >
                      <Ico d={ICONS.edit} />
                      <span class="rl">编辑</span>
                    </button>
                    <button
                      class={['rail-item', state.pane === 'records' && 'on']}
                      title="记录：整库作答记录与逐题回看"
                      aria-current={state.pane === 'records' ? 'page' : undefined}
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
                    <button
                      class={['rail-item', state.pane === 'review' && 'on']}
                      title="复习日程、错题本、收藏夹；支持全部题库 / 最近开考卷筛选"
                      aria-current={state.pane === 'review' ? 'page' : undefined}
                      onClick={() => {
                        // 已在复习页时也回到日程；错题/收藏可从学习概览或页内切换。
                        if (state.pane === 'review') reviewUi.requestedView = 'due'
                        goPane('review')
                      }}
                    >
                      <Ico d={ICONS.repeat} />
                      <span class="rl">学习</span>
                      {reviewUi.dueCount > 0 ? <span class="rail-badge">{reviewUi.dueCount}</span> : null}
                    </button>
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
                      title="版本：覆盖发布 / 回滚前的自动存档" onClick={tool('version')}>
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
                    <button class={['rail-item', editorUi.tool === 'import' && 'on']} data-tool-tab="import"
                      title="导入试卷：解析 xlsx / docx / csv / tsv / txt，校对后入库"
                      aria-current={editorUi.tool === 'import' ? 'page' : undefined}
                      onClick={tool('import')}>
                      <Ico d={ICONS.import} />
                      <span class="rl">导入试卷</span>
                    </button>
                    <button class={['rail-item', editorUi.tool === 'completeness' && 'on']} data-tool-tab="completeness"
                      title="完整度：逐题补答案、解析、评分要点和分值" onClick={tool('completeness')}>
                      <Ico d={ICONS.edit} />
                      <span class="rl">完整度</span>
                    </button>
                    <button class={['rail-item', editorUi.tool === 'grading' && 'on']} data-tool-tab="grading"
                      title="批改：主观题待评、AI 建议与人工确认" onClick={tool('grading')}>
                      <Ico d={ICONS.check} />
                      <span class="rl">批改</span>
                    </button>
                    <button class={['rail-item', editorUi.tool === 'server' && 'on']} data-tool-tab="server"
                      title="服务器：浏览中心服务端题库" onClick={tool('server')}>
                      <Ico d={ICONS.server} />
                      <span class="rl">服务器</span>
                    </button>
                  </div>
                </>
              )
              : null}
          </div>

          <div class="rail-foot">
            <button
              class="rail-item"
              title={ATMOSPHERE_HINT[atmosphere.mode]}
              onClick={cycleAtmosphere}
            >
              <Ico d={ICONS.sparkle} />
              <span class="rl">{atmosphereLabel(atmosphere.mode)}</span>
            </button>
            <button
              class="rail-item"
              title={theme.mode === 'dark' ? '切到白天' : '切到夜间'}
              aria-label={theme.mode === 'dark' ? '切到白天' : '切到夜间'}
              onClick={toggleTheme}
            >
              <Ico d={theme.mode === 'dark' ? ICONS.sun : ICONS.moon} />
              <span class="rl">{theme.mode === 'dark' ? '白天' : '夜间'}</span>
            </button>
          </div>
        </nav>
      )
    }
  },
})
