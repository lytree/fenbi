import { LearnerIconLabel } from './LearnerIcon'
import LearningTransfer from '../system/LearningTransfer'
import {
  computed, defineComponent, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch,
} from 'vue'
import type { PropType } from 'vue'
import type {
  DeleteLearningRecordOptions, DeleteLearningRecordResult, LearningRecordSummary,
} from '../../features/learning/learning-api'
import { formatDuration } from '../../features/learning/learning-model'
import { loadServerSession, request } from '../../shared/api/server-api'
import { learningClient, registerLearningClient } from '../../features/learning/learning-client'
import type { RecordBackupVersion } from '../../features/learning/learning-api'
import {
  filterRecordSummaries, paginate, recordPaperNames,
} from '../../features/learning/learning-stats'

const PAGE_SIZE = 10
const recordViews=new Map<string,{search:string;paper:string;time:'all'|'7d'|'30d';page:number;scroll:number}>()

/**
 * 学习中心与试卷库共用的成绩浏览器。
 * 数据由页面持有，统计、待评数量与列表因此使用同一份记录；本组件只负责筛选和记录操作。
 */
export default defineComponent({
  name: 'LearningRecordsPanel',
  props: {
    records: { type: Array as PropType<LearningRecordSummary[]>, required: true },
    loading: { type: Boolean, default: false },
    error: { type: String, default: '' },
    incomplete: { type: Boolean, default: false },
    pendingOnly: { type: Boolean, default: false },
    retainView:Boolean,
    onOpenRecord: { type: Function as PropType<(gid: string, position?: number) => void>, required: true },
    onResumeRecord: {
      type: Function as PropType<(record: LearningRecordSummary) => void | Promise<void>>,
      default: undefined,
    },
    onPracticeRecord: {
      type: Function as PropType<(record: LearningRecordSummary) => void | Promise<void>>,
      default: undefined,
    },
    onDeleteRecord: {
      type: Function as PropType<(
        gid: string,
        options?: DeleteLearningRecordOptions,
      ) => Promise<DeleteLearningRecordResult | void> | DeleteLearningRecordResult | void>,
      default: undefined,
    },
    onRetry: { type: Function as PropType<() => void>, default: undefined },
    onPractice: { type: Function as PropType<() => void>, default: undefined },
    onDeleted: { type: Function as PropType<(gid: string) => void>, default: undefined },
    onPendingOnlyChange: { type: Function as PropType<(value: boolean) => void>, default: undefined },
  },
  setup(props) {
    const page = ref(1)
    const search = ref('')
    const filterOpen=ref(false)
    const paperFilter = ref('all')
    const timeFilter = ref<'all' | '7d' | '30d'>('all')
    const owner=()=>{const s=loadServerSession();return s?JSON.stringify([s.baseUrl,s.identifier]):'local'}
    onMounted(async()=>{if(!props.retainView)return;const saved=recordViews.get(owner());if(!saved)return;search.value=saved.search;paperFilter.value=saved.paper;timeFilter.value=saved.time;await nextTick();page.value=saved.page;await nextTick();if(saved.scroll>0)window.scrollTo(0,saved.scroll)})
    onBeforeUnmount(()=>{if(props.retainView)recordViews.set(owner(),{search:search.value,paper:paperFilter.value,time:timeFilter.value,page:page.value,scroll:window.scrollY})})
    const deleting = ref(false)
    const exportingGid = ref('')
    const actingGid = ref('')
    const actionNote = ref('')
    const backupBusy = ref(false)
    const clientName = ref('')
    const nameEditing = ref(false)
    const renameBusy = ref(false)
    const openName = () => {
      const s = loadServerSession(); if (!s) return
      clientName.value = learningClient(s).name
      nameEditing.value = !nameEditing.value
    }
    async function saveName() {
      const s = loadServerSession(); if (!s || renameBusy.value || !clientName.value.trim()) return
      renameBusy.value = true
      try {
        const saved = await registerLearningClient(s, clientName.value.trim())
        clientName.value = saved.name; nameEditing.value = false
        actionNote.value = '学习端名称已保存：' + saved.name
      } catch (e) { actionNote.value = e instanceof Error ? e.message : '名称登记失败' }
      finally { renameBusy.value = false }
    }
    type Deleted={gid:string;name:string;paperName:string;deletedAt:number}
    const deleted=ref<Deleted[]|null>(null)
    async function recover(row?:Deleted){
      const session=loadServerSession()
      if(!session||backupBusy.value)return
      backupBusy.value=true
      try{
        if(!row){
          deleted.value=deleted.value?null:await request<Deleted[]>(session,'/v1/deleted-records')
        }else if(confirm('按原交卷日期恢复为新记录？原删除标记保留，复习事件不重放。')){
          await request(session,'/v1/deleted-records/'+encodeURIComponent(row.gid)+'/restore',{method:'POST'})
          location.reload()
        }
      }catch(error){actionNote.value=String(error)}
      finally{backupBusy.value=false}
    }
    const versions = ref<RecordBackupVersion[] | null>(null)
    async function backup(action: 'upload' | 'list' | 'download' | 'restore', version?: RecordBackupVersion) {
      if (backupBusy.value) return
      if (action === 'restore' && version && !window.confirm(
        `恢复 ${new Date(version.createdAt).toLocaleString()} 的 ${version.manifest.count} 条学习记录？\n将先自动备份，再补入当前服务缺失的记录，保留已有记录和删除标记。`,
      )) return
      backupBusy.value = true
      actionNote.value = action === 'restore' ? '正在自动备份当前记录并恢复所选版本…'
        : action === 'upload' ? '正在备份当前账号全部学习记录…' : '正在读取备份…'
      try {
        const api = await import('../../features/learning/learning-api')
        const s = loadServerSession()
        if (s && (action === 'upload' || action === 'restore')) await registerLearningClient(s)
        if (action === 'upload') {
          const saved = await api.uploadRecordBackup()
          versions.value = null
          actionNote.value = `已备份 ${saved.count} 条，版本 ${saved.id.slice(-8)}`
        } else if (action === 'list') {
          const all = (await api.recordBackupVersions()).versions
          const id = s ? learningClient(s).id : ''
          versions.value = all.filter(v => !v.manifest.targetClientId || v.manifest.targetClientId === id)
          actionNote.value = versions.value.length ? '' : '暂无学习记录备份'
        } else if (action === 'restore' && version) {
          const saved = await api.restoreRecordBackup(version)
          versions.value = null
          actionNote.value = `已恢复 ${saved.restoredCount} 条，恢复前自动备份版本 ${saved.id.slice(-8)}`
        } else if (version) {
          await api.downloadRecordBackup(version.id)
          actionNote.value = ''
        }
      } catch (error) {
        actionNote.value = error instanceof Error ? error.message : '备份操作失败'
      } finally {
        backupBusy.value = false
      }
    }
    const confirmDelete = ref<LearningRecordSummary | null>(null)
    const confirmHeading = ref<HTMLElement | null>(null)
    const unsyncedWarning = ref(false)
    const dismissed = ref(new Set<string>())
    let returnFocus: HTMLElement | null = null

    const visibleRecords = computed(() => props.records.filter((r) => !dismissed.value.has(r.gid)))
    const paperNames = computed(() => recordPaperNames(visibleRecords.value))
    const filteredRecords = computed(() => filterRecordSummaries(visibleRecords.value, {
      search: search.value,
      paper: paperFilter.value,
      time: timeFilter.value,
      pendingOnly: props.pendingOnly,
    }))
    const paged = computed(() => paginate(filteredRecords.value, page.value, PAGE_SIZE))
    const hasFilter = computed(() => !!search.value.trim()
      || paperFilter.value !== 'all' || timeFilter.value !== 'all' || props.pendingOnly)

    const clearFilters = () => {
      search.value = ''
      paperFilter.value = 'all'
      timeFilter.value = 'all'
      if (props.pendingOnly) props.onPendingOnlyChange?.(false)
      page.value = 1
    }

    watch([search, paperFilter, timeFilter, () => props.pendingOnly], () => { page.value = 1 })
    watch(() => props.records.length, () => {
      if (page.value > paged.value.pageCount) page.value = paged.value.pageCount
    })
    watch(confirmDelete, (value) => {
      if (value) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
        unsyncedWarning.value = false
        void nextTick(() => confirmHeading.value?.focus())
      } else {
        void nextTick(() => returnFocus?.isConnected && returnFocus.focus())
      }
    })

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && confirmDelete.value && !deleting.value) {
        event.preventDefault()
        confirmDelete.value = null
      }
    }
    onMounted(() => window.addEventListener('keydown', onKey))
    onUnmounted(() => window.removeEventListener('keydown', onKey))

    const recordStatus = (record: LearningRecordSummary) => {
      if (record.status === 'ongoing') return '进行中'
      if (record.pendingAnswer > 0) return record.pendingReview > 0 ? '待补答案 · 待人工评分' : '待补答案'
      if (record.gradingStatus === 'pending_review' || record.pendingReview > 0) return '待人工评分'
      if (record.gradingStatus === 'complete') return '成绩已确认'
      return record.gradingStatus || '已交卷'
    }

    const exportRecord = async (record: LearningRecordSummary) => {
      if (exportingGid.value) return
      exportingGid.value = record.gid
      actionNote.value = ''
      try {
        const [{ learningApi }, { downloadAttemptPackage }] = await Promise.all([
          import('../../features/learning/learning-api'),
          import('../../features/exam/attempt-package'),
        ])
        const detail = await learningApi.record(record.gid)
        downloadAttemptPackage({
          ...detail,
          sessionMode: detail.mode,
          answers: detail.answers.map((a) => ({
            questionGid: a.gid,
            position: a.position,
            userAnswer: a.userAnswer,
            answerStateJson: a.answerState,
            snapshotFingerprint: a.snapshotFingerprint || a.contentFingerprint,
          })),
        })
        actionNote.value = '已导出结构化作答包'
      } catch (e) {
        actionNote.value = e instanceof Error ? e.message : '导出失败'
      } finally {
        exportingGid.value = ''
      }
    }

    const resumeRecord = async (record: LearningRecordSummary) => {
      if (actingGid.value || !props.onResumeRecord) return
      actingGid.value = record.gid
      actionNote.value = ''
      try {
        await props.onResumeRecord(record)
      } catch (e) {
        actionNote.value = e instanceof Error ? e.message : '恢复练习失败'
      } finally {
        actingGid.value = ''
      }
    }

    const practiceRecord = async (record: LearningRecordSummary) => {
      if (actingGid.value || !props.onPracticeRecord) return
      actingGid.value = record.gid
      try {
        await props.onPracticeRecord(record)
      } catch (e) {
        actionNote.value = e instanceof Error ? e.message : '按原题重练失败'
      } finally {
        actingGid.value = ''
      }
    }

    const confirmRemove = async () => {
      const record = confirmDelete.value
      if (!record || deleting.value) return
      deleting.value = true
      actionNote.value = ''
      try {
        const options: DeleteLearningRecordOptions = {
          confirmUnsynced: unsyncedWarning.value,
          clientSessionId: record.clientSessionId,
        }
        const result = props.onDeleteRecord
          ? await props.onDeleteRecord(record.gid, options)
          : await (await import('../../features/learning/learning-api')).learningApi.deleteRecord(record.gid, options)
        dismissed.value = new Set([...dismissed.value, record.gid])
        props.onDeleted?.(record.gid)
        actionNote.value = result && result.pending
          ? '已从本机删除；服务端墓碑尚未补传，联网后会自动完成。'
          : '记录已删除'
        confirmDelete.value = null
      } catch (e) {
        const code = (e as { code?: string } | null)?.code
        if (code === 'unsynced_confirmation_required') {
          unsyncedWarning.value = true
        } else {
          actionNote.value = e instanceof Error ? e.message : '删除记录失败'
          confirmDelete.value = null
        }
      } finally {
        deleting.value = false
      }
    }

    return () => (
      <section class="ls-records ls-records-shared" aria-label="成绩记录">
        {loadServerSession() ? <div>
          <button class="ghost sm" onClick={openName}>学习端名称</button>
          {nameEditing.value ? <div>
            <input aria-label="学习端名称（账号内唯一）" maxlength={64} value={clientName.value}
              onInput={e=>clientName.value=(e.target as HTMLInputElement).value}/>
            <button class="ghost sm" disabled={renameBusy.value || !clientName.value.trim()} onClick={()=>void saveName()}>保存名称</button>
          </div> : null}
          <LearningTransfer library />
          <LearningTransfer library importing />
          <LearningTransfer legacy />
          <button class="ghost sm" disabled={backupBusy.value} onClick={() => backup('upload')}>备份全部学习记录到服务器</button>
          <button class="ghost sm" disabled={backupBusy.value} onClick={()=>void recover()}>已删除记录</button>
          {deleted.value?.length===0?<span>暂无可恢复记录</span>:deleted.value?.map(row=><button key={row.gid} disabled={backupBusy.value} onClick={()=>void recover(row)}>恢复 {row.name||row.paperName} · {new Date(row.deletedAt).toLocaleString()}</button>)}
          <button class="ghost sm" disabled={backupBusy.value} onClick={() => {
            if (versions.value) versions.value = null
            else void backup('list')
          }}>{versions.value ? '收起版本' : '备份版本'}</button>
          {versions.value?.map(v => <div key={v.id}>
            {new Date(v.createdAt).toLocaleString()} · {v.manifest.clientName || v.manifest.source} · {v.manifest.count} 条 · {v.id.slice(-8)}
            {v.manifest.migrationFrom ? ' · 定向迁移，等待恢复' : v.manifest.beforeRestore ? ' · 恢复前自动备份' : ''}
            <button class="ghost sm" disabled={backupBusy.value} onClick={() => backup('download', v)}>下载 JSON</button>
            <button class="ghost sm" disabled={backupBusy.value}
              onClick={() => backup('restore', v)}>恢复此版本</button>
          </div>)}
        </div> : null}
        <div class={["ls-filters v4-learning-filter",filterOpen.value&&"v4-filter-open"]}>
          <input type="search" value={search.value} placeholder="搜索成绩或试卷" aria-label="搜索成绩记录"
            onInput={(e) => { search.value = (e.target as HTMLInputElement).value }} />
          <button class="ghost v4-filter-toggle" aria-expanded={filterOpen.value} onClick={()=>filterOpen.value=!filterOpen.value}>筛选 {filterOpen.value?"▴":"▾"}</button><button class="ghost v4-filter-clear" onClick={clearFilters}>清除</button><div class="v4-filter-fields"><select value={paperFilter.value} aria-label="按试卷筛选成绩"
            onChange={(e) => { paperFilter.value = (e.target as HTMLSelectElement).value }}>
            <option value="all">全部试卷</option>
            {paperNames.value.map((name) => <option value={name}>{name}</option>)}
          </select>
          <select value={timeFilter.value} aria-label="按时间筛选成绩"
            onChange={(e) => { timeFilter.value = (e.target as HTMLSelectElement).value as typeof timeFilter.value }}>
            <option value="all">全部时间</option>
            <option value="7d">近 7 天</option>
            <option value="30d">近 30 天</option>
          </select>
          <label class="ls-check">
            <input type="checkbox" checked={props.pendingOnly}
              onChange={(e) => props.onPendingOnlyChange?.((e.target as HTMLInputElement).checked)} />
            只看待评
          </label></div>
        </div>

        {props.incomplete ? (
          <div class="ls-note is-warning" role="status">
            记录尚未全部加载，当前只显示已取得的部分；联网刷新后可继续补齐。
          </div>
        ) : null}
        {actionNote.value ? <div class="ls-note" role="status">{actionNote.value}</div> : null}
        {props.error ? (
          <div class="learning-empty" role="alert">
            {props.error}
            {props.onRetry ? <button class="primary" onClick={props.onRetry}>重试</button> : null}
          </div>
        ) : null}
        {!props.loading && !props.error && !filteredRecords.value.length ? (
          <div class="learning-empty">
            {hasFilter.value
              ? <><p>没有符合当前筛选条件的成绩记录。</p>
                <button class="ghost" onClick={clearFilters}>清除筛选</button></>
              : <><p>还没有成绩记录。完成一次练习或考试后会出现在这里。</p>
                {props.onPractice ? <button class="primary" onClick={props.onPractice}>去试卷练习</button> : null}</>}
          </div>
        ) : null}
        {props.loading && !visibleRecords.value.length ? <div class="learning-empty" role="status">正在读取成绩记录…</div> : null}

        <div class="ls-record-list">
          {paged.value.items.map((record) => (
            <article class="ls-record" key={record.gid}>
              <button class="ls-record-main" onClick={() => props.onOpenRecord(record.gid)}>
                <span class="ls-record-title">{record.name || record.paperName}</span>
                <small>{record.paperName} · {new Date(record.submittedAt || record.startedAt).toLocaleString()}
                  {record.durationSec ? ` · ${formatDuration(record.durationSec)}` : ''}</small>
              </button>
              <span class="ls-record-score"><b>{record.score}</b> / {record.fullScore}</span>
              <span class="ls-record-stats">{record.correct} 对 · {record.partial} 部分 · {record.answered}/{record.total} 已答</span>
              <span class={[
                'ls-record-status',
                (record.gradingStatus === 'pending_review' || record.pendingReview > 0) && 'is-pending',
                record.status === 'ongoing' && 'is-ongoing',
              ]}>
                {recordStatus(record)}{record.localOnly ? ' · 仅本机' : ''}
              </span>
              <div class="ls-record-actions">
                {record.status === 'ongoing' ? (
                  <>
                    {props.onResumeRecord ? (
                      <button class="primary sm learner-icon-button" title={actingGid.value===record.gid?"准备中…":"继续"} aria-label={actingGid.value===record.gid?"准备中…":"继续"} disabled={actingGid.value === record.gid}
                        onClick={() => void resumeRecord(record)}>
                        <LearnerIconLabel name="play" label={actingGid.value === record.gid ? '准备中…' : '继续'}/>
                      </button>
                    ) : null}
                    {props.onPracticeRecord ? (
                      <button class="ghost sm learner-icon-button" title="按原题重练" aria-label="按原题重练" disabled={actingGid.value === record.gid}
                        onClick={() => void practiceRecord(record)}><LearnerIconLabel name="redo" label="按原题重练"/></button>
                    ) : null}
                  </>
                ) : (
                  <button class="ghost sm learner-icon-button" title={exportingGid.value===record.gid?"导出中…":"导出"} aria-label={exportingGid.value===record.gid?"导出中…":"导出"} disabled={exportingGid.value === record.gid}
                    onClick={() => void exportRecord(record)}>
                    <LearnerIconLabel name="download" label={exportingGid.value === record.gid ? '导出中…' : '导出'}/>
                  </button>
                )}
                <button class="ghost sm danger" aria-label={`删除成绩 ${record.name || record.paperName}`}
                  onClick={() => { confirmDelete.value = record }}>
                  删除
                </button>
              </div>
            </article>
          ))}
        </div>

        {filteredRecords.value.length ? (
          <nav class="ls-pager" aria-label="成绩分页">
            <button class="ghost sm learner-icon-button" title="上一页" aria-label="上一页" disabled={paged.value.page <= 1}
              onClick={() => { page.value = Math.max(1, paged.value.page - 1) }}><LearnerIconLabel name="back" label="上一页"/></button>
            <span aria-live="polite">第 {paged.value.page} / {paged.value.pageCount} 页 · 共 {paged.value.total} 条</span>
            <button class="ghost sm learner-icon-button" title="下一页" aria-label="下一页" disabled={paged.value.page >= paged.value.pageCount}
              onClick={() => { page.value = Math.min(paged.value.pageCount, paged.value.page + 1) }}><LearnerIconLabel name="next" label="下一页"/></button>
          </nav>
        ) : null}

        {confirmDelete.value ? (
          <div class="ls-confirm" role="alertdialog" aria-labelledby="ls-delete-title">
            <h2 id="ls-delete-title" ref={confirmHeading} tabindex={-1}>删除这条成绩记录？</h2>
            {unsyncedWarning.value ? (
              <p class="is-danger">
                这条记录尚未同步，删除后将隐藏本机记录并停止上传成绩。确认仍要删除吗？
              </p>
            ) : (
              <p>同步后各端会隐藏这条成绩并撤回对应复习结果，题目和收藏会保留。</p>
            )}
            <div>
              <button class="ghost" disabled={deleting.value} onClick={() => { confirmDelete.value = null }}>取消</button>
              <button class="primary danger" disabled={deleting.value} onClick={() => void confirmRemove()}>
                {deleting.value ? '删除中…' : unsyncedWarning.value ? '确认删除未同步记录' : '确认删除'}
              </button>
            </div>
          </div>
        ) : null}
      </section>
    )
  },
})
