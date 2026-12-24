import { defineComponent, onMounted, ref } from 'vue'
import {
  errorMessage, formatDateTime, portalApi, type ClassRoom, type Overview, type RecordSummary, type Session,
} from './portal-api'
import { Badge, ErrorNotice, Icon, Loading, PageHead } from './portal-ui'

export default defineComponent({
  name: 'PortalOverviewPage',
  props: {
    session: { type: Object as () => Session, required: true },
    navigate: { type: Function as unknown as () => (tab: string, gid?: string) => void, required: true },
  },
  setup(props) {
    const overview = ref<Overview | null>(null)
    const classes = ref<ClassRoom[]>([])
    const pending = ref<RecordSummary[]>([])
    const loading = ref(true)
    const error = ref('')

    const load = async () => {
      loading.value = true
      error.value = ''
      try {
        const [stats, classData, recordData] = await Promise.all([
          props.session.role === 'admin' ? portalApi.overview() : Promise.resolve(null),
          portalApi.classes(),
          portalApi.records({ pendingReview: true, limit: 6 }),
        ])
        overview.value = stats
        classes.value = classData
        pending.value = recordData.records ?? []
      } catch (e) {
        error.value = errorMessage(e)
      } finally {
        loading.value = false
      }
    }
    onMounted(() => void load())

    const cards = () => {
      if (!overview.value) return []
      return [
        { label: '在校学生', value: overview.value.students, note: '学生账号总数', icon: 'students', tone: 'violet' },
        { label: '负责教师', value: overview.value.teachers, note: '正常状态教师', icon: 'key', tone: 'blue' },
        { label: '教学班级', value: overview.value.classes, note: '正常状态班级', icon: 'overview', tone: 'green' },
        { label: '共享试卷', value: overview.value.papers, note: '未停用的试卷', icon: 'library', tone: 'amber' },
        { label: '待批记录', value: overview.value.pendingReviews, note: '需要教师处理', icon: 'edit', tone: 'red' },
      ]
    }

    return () => (
      <div class="portal-page">
        <PageHead eyebrow="OVERVIEW" title={`${props.session.role === 'admin' ? '全校概况' : '教学工作台'}`}
          description={`${props.session.displayName || props.session.identifier}，今天也从一份作答开始。`}>
          <button type="button" class="portal-btn" onClick={() => props.navigate('records')}>
            <Icon name="records" size={17} />作答记录
          </button>
          <button type="button" class="portal-btn portal-btn-primary" onClick={() => props.navigate('people')}>
            <Icon name="plus" size={17} />管理学生
          </button>
        </PageHead>

        {error.value ? <ErrorNotice message={error.value} retry={load} /> : null}
        {loading.value ? <Loading text="正在汇总教学数据…" /> : (
          <>
            {overview.value ? (
              <section class="portal-stat-grid" aria-label="统计概况">
                {cards().map((card) => (
                  <article class={['portal-stat-card', `tone-${card.tone}`]} key={card.label}>
                    <div class="portal-stat-top">
                      <span>{card.label}</span>
                      <span class="portal-stat-icon"><Icon name={card.icon} size={19} /></span>
                    </div>
                    <strong>{card.value}</strong>
                    <small>{card.note}</small>
                  </article>
                ))}
              </section>
            ) : null}

            <div class="portal-overview-grid">
              <section class="portal-panel portal-span-2">
                <header class="portal-panel-head">
                  <div>
                    <h2>待批改作答</h2>
                    <p>优先处理仍有题目等待复核的记录</p>
                  </div>
                  <button type="button" class="portal-text-btn" onClick={() => props.navigate('records')}>
                    全部记录<Icon name="arrow" size={15} />
                  </button>
                </header>
                {pending.value.length ? (
                  <div class="portal-mini-list">
                    {pending.value.map((record) => (
                      <button type="button" class="portal-mini-row" key={record.gid}
                        onClick={() => props.navigate('records', record.gid)}>
                        <span class="portal-avatar">{(record.studentName || '学').slice(0, 1)}</span>
                        <span class="portal-mini-main">
                          <b>{record.studentName || record.studentNo || '未知学生'}</b>
                          <small>{record.className || '未分班'} · {record.paperName || '未命名试卷'}</small>
                        </span>
                        <span class="portal-mini-meta">
                          <Badge tone="warn" text={`${record.pendingReviewCount || 1} 题待批`} />
                          <small>{formatDateTime(record.submittedAt)}</small>
                        </span>
                        <Icon name="arrow" size={17} />
                      </button>
                    ))}
                  </div>
                ) : (
                  <div class="portal-inline-empty">
                    <Icon name="check" size={22} />
                    <div><b>当前没有待批作答</b><span>新提交的主观题会出现在这里。</span></div>
                  </div>
                )}
              </section>

              <section class="portal-panel">
                <header class="portal-panel-head">
                  <div><h2>我的班级</h2><p>{classes.value.length} 个可见班级</p></div>
                  <button type="button" class="portal-icon-btn" aria-label="管理班级"
                    onClick={() => props.navigate('people')}><Icon name="arrow" /></button>
                </header>
                <div class="portal-class-summary">
                  {classes.value.slice(0, 6).map((item) => (
                    <button type="button" class="portal-class-chip" key={item.id}
                      onClick={() => props.navigate('people')}>
                      <span>
                        <b>{item.name}</b>
                        <small>{props.session.role === 'admin' ? item.teacherName || '未指定教师' : `${item.studentCount} 名学生`}</small>
                      </span>
                      <Badge status={item.status} />
                    </button>
                  ))}
                  {!classes.value.length ? <p class="portal-muted">还没有可见班级，请先创建或分配班级。</p> : null}
                </div>
              </section>
            </div>

            <section class="portal-quick-strip">
              <div><span class="portal-eyebrow">NEXT STEP</span><b>导入题目后，还需进入高级编辑器完成检查与发布。</b></div>
              <button type="button" class="portal-btn" onClick={() => props.navigate('library')}>
                前往题库<Icon name="arrow" size={16} />
              </button>
            </section>
          </>
        )}
      </div>
    )
  },
})
