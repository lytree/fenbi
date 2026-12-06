import { defineComponent, reactive, ref } from 'vue'
import {
  errorMessage, formatDateTime, portalApi, type AuditItem, type Teacher,
} from './portal-api'
import {
  Badge, Empty, ErrorNotice, Field, Icon, Loading, Modal, PageHead, passwordUsable, portalNotify,
} from './portal-ui'

type TeacherModal = 'create' | 'edit' | 'reset' | null

export default defineComponent({
  name: 'PortalSystemPage',
  setup() {
    const teachers = ref<Teacher[]>([])
    const audits = ref<AuditItem[]>([])
    const loadingTeachers = ref(true)
    const loadingAudit = ref(true)
    const teacherError = ref('')
    const auditError = ref('')
    const auditEntity = ref('')
    const auditAction = ref('')
    const auditCursor = ref<string | undefined>(undefined)
    const auditHasMore = ref(false)
    const loadingMore = ref(false)

    const modal = ref<TeacherModal>(null)
    const busy = ref(false)
    const modalError = ref('')
    const form = reactive({ id: '', identifier: '', displayName: '', password: '', status: 'active' })

    const loadTeachers = async () => {
      loadingTeachers.value = true
      teacherError.value = ''
      try { teachers.value = await portalApi.teachers() } catch (e) { teacherError.value = errorMessage(e) }
      finally { loadingTeachers.value = false }
    }

    const loadAudit = async (append = false) => {
      if (append) loadingMore.value = true
      else loadingAudit.value = true
      auditError.value = ''
      try {
        const data = await portalApi.audit({
          cursor: append ? auditCursor.value : undefined,
          entity: auditEntity.value,
          action: auditAction.value.trim(),
          limit: 50,
        })
        audits.value = append ? [...audits.value, ...(data.items ?? [])] : (data.items ?? [])
        auditCursor.value = data.nextCursor === undefined ? undefined : String(data.nextCursor)
        auditHasMore.value = !!data.hasMore
      } catch (e) {
        auditError.value = errorMessage(e)
      } finally {
        loadingAudit.value = false
        loadingMore.value = false
      }
    }

    const openCreate = () => {
      Object.assign(form, { id: '', identifier: '', displayName: '', password: '', status: 'active' })
      modalError.value = ''
      modal.value = 'create'
    }
    const openEdit = (teacher: Teacher) => {
      Object.assign(form, {
        id: teacher.accountId, identifier: teacher.identifier,
        displayName: teacher.displayName, password: '', status: teacher.status,
      })
      modalError.value = ''
      modal.value = 'edit'
    }
    const openReset = (teacher: Teacher) => {
      Object.assign(form, { id: teacher.accountId, displayName: teacher.displayName, password: '' })
      modalError.value = ''
      modal.value = 'reset'
    }
    const close = () => { if (!busy.value) { modal.value = null; modalError.value = '' } }

    const save = async () => {
      if (busy.value) return
      if (modal.value !== 'reset' && (!form.displayName.trim() || (modal.value === 'create' && !form.identifier.trim()))) {
        modalError.value = '请填写账号与姓名'
        return
      }
      if (modal.value !== 'edit') {
        const passwordError = passwordUsable(form.password)
        if (passwordError) { modalError.value = passwordError; return }
      }
      busy.value = true
      modalError.value = ''
      try {
        if (modal.value === 'create') {
          await portalApi.createTeacher({
            identifier: form.identifier.trim(), displayName: form.displayName.trim(), password: form.password,
          })
          portalNotify('教师账号已创建')
        } else if (modal.value === 'edit') {
          await portalApi.updateTeacher(form.id, { displayName: form.displayName.trim(), status: form.status })
          portalNotify('教师资料已更新')
        } else if (modal.value === 'reset') {
          await portalApi.resetTeacherPassword(form.id, form.password)
          portalNotify('教师密码已重置，旧登录状态已失效')
        }
        modal.value = null
        await loadTeachers()
      } catch (e) {
        modalError.value = errorMessage(e)
      } finally {
        busy.value = false
      }
    }

    void loadTeachers()
    void loadAudit()

    return () => (
      <div class="portal-page">
        <PageHead eyebrow="SYSTEM & AUDIT" title="系统管理"
          description="管理教师账号，并追踪题库、学生、班级与批改操作。">
          <button type="button" class="portal-btn portal-btn-primary" onClick={openCreate}>
            <Icon name="plus" size={17} />新增教师
          </button>
        </PageHead>

        <section class="portal-panel portal-table-panel">
          <header class="portal-panel-head portal-panel-head-padded">
            <div><h2>教师列表</h2><p>停用后该教师的登录状态会立即失效，历史记录保留。</p></div>
            <span class="portal-count">{teachers.value.length} 人</span>
          </header>
          {teacherError.value ? <div class="portal-padded"><ErrorNotice message={teacherError.value} retry={loadTeachers} /></div> : null}
          {loadingTeachers.value ? <Loading text="正在读取教师列表…" /> : teachers.value.length ? (
            <div class="portal-table-scroll">
              <table class="portal-table">
                <thead><tr><th>教师</th><th>登录账号</th><th>负责班级</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
                <tbody>{teachers.value.map((teacher) => (
                  <tr key={teacher.accountId}>
                    <td><div class="portal-person-cell"><span class="portal-avatar">{(teacher.displayName || '师').slice(0, 1)}</span><b>{teacher.displayName || '未命名'}</b></div></td>
                    <td class="portal-mono">{teacher.identifier}</td>
                    <td>{teacher.classCount ?? 0} 个</td>
                    <td><Badge status={teacher.status} /></td>
                    <td>{formatDateTime(teacher.createdAt)}</td>
                    <td><div class="portal-row-actions">
                      <button type="button" class="portal-btn is-small" onClick={() => openEdit(teacher)}>
                        <Icon name="edit" size={14} />编辑 / 启停
                      </button>
                      <button type="button" class="portal-btn is-small" onClick={() => openReset(teacher)}>
                        <Icon name="key" size={14} />重置密码
                      </button>
                    </div></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : !teacherError.value ? <Empty title="还没有教师账号" hint="点击“新增教师”创建。" /> : null}
        </section>

        <section class="portal-panel portal-audit-panel">
          <header class="portal-panel-head portal-panel-head-padded">
            <div><h2>操作审计</h2><p>管理员可见全站操作；筛选条件会重新查询。</p></div>
          </header>
          <div class="portal-audit-filters">
            <Field label="对象类型">
              <select class="portal-input portal-touch" value={auditEntity.value}
                onChange={(event) => { auditEntity.value = (event.target as HTMLSelectElement).value }}>
                <option value="">全部对象</option>
                <option value="account">账号</option>
                <option value="class">班级</option>
                <option value="student">学生</option>
                <option value="record">作答记录</option>
                <option value="record_answer">题目答案</option>
                <option value="import">导入</option>
                <option value="paper">试卷</option>
                <option value="question">题目</option>
              </select>
            </Field>
            <Field label="动作">
              <input class="portal-input portal-touch" value={auditAction.value} placeholder="如 record.grade.save"
                onInput={(event) => { auditAction.value = (event.target as HTMLInputElement).value }}
                onKeydown={(event) => { if (event.key === 'Enter') void loadAudit() }} />
            </Field>
            <button type="button" class="portal-btn portal-btn-primary portal-touch" onClick={() => void loadAudit()}
              disabled={loadingAudit.value}>
              <Icon name="search" size={16} />筛选
            </button>
          </div>
          {auditError.value ? <div class="portal-padded"><ErrorNotice message={auditError.value} retry={() => void loadAudit()} /></div> : null}
          {loadingAudit.value ? <Loading text="正在读取审计日志…" /> : audits.value.length ? (
            <div class="portal-table-scroll">
              <table class="portal-table portal-audit-table">
                <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>结果</th><th>对象 GID</th></tr></thead>
                <tbody>{audits.value.map((item) => (
                  <tr key={item.id}>
                    <td class="portal-numeric">{formatDateTime(item.createdAt)}</td>
                    <td>{item.actorName || item.accountId || '未提供'}</td>
                    <td><code class="portal-code">{item.action}</code></td>
                    <td>{item.entity}</td>
                    <td><Badge status={item.result} /></td>
                    <td><span class="portal-mono portal-gid" title={item.gid}>{item.gid || '—'}</span></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : !auditError.value ? <Empty title="没有匹配的审计记录" /> : null}
          {auditHasMore.value && audits.value.length ? (
            <footer class="portal-table-footer">
              <button type="button" class="portal-btn" disabled={loadingMore.value} onClick={() => void loadAudit(true)}>
                {loadingMore.value ? '加载中…' : '加载更多审计'}
              </button>
            </footer>
          ) : null}
        </section>

        {modal.value ? (
          <Modal title={modal.value === 'create' ? '新增教师' : modal.value === 'edit' ? '编辑教师' : `重置 ${form.displayName} 的密码`}
            busy={busy.value} onClose={close}
            subtitle={modal.value === 'create' ? '教师可管理负责班级的学生与作答，但不能进入系统管理。' : modal.value === 'reset' ? '重置后该教师所有登录状态立即失效。' : undefined}>
            <form class="portal-form" onSubmit={(event) => { event.preventDefault(); void save() }}>
              {modal.value === 'create' ? (
                <Field label="登录账号" required>
                  <input class="portal-input portal-touch" value={form.identifier} autocomplete="off"
                    placeholder="工号或用户名"
                    onInput={(event) => { form.identifier = (event.target as HTMLInputElement).value }} />
                </Field>
              ) : null}
              {modal.value !== 'reset' ? (
                <Field label="显示姓名" required>
                  <input class="portal-input portal-touch" value={form.displayName}
                    onInput={(event) => { form.displayName = (event.target as HTMLInputElement).value }} />
                </Field>
              ) : null}
              {modal.value === 'edit' ? (
                <Field label="账号状态">
                  <select class="portal-input portal-touch" value={form.status}
                    onChange={(event) => { form.status = (event.target as HTMLSelectElement).value }}>
                    <option value="active">正常</option>
                    <option value="disabled">停用</option>
                  </select>
                </Field>
              ) : null}
              {modal.value !== 'edit' ? (
                <Field label={modal.value === 'create' ? '初始密码' : '新密码'} required hint="至少 8 位。">
                  <input class="portal-input portal-touch" type="text" value={form.password} autocomplete="new-password"
                    onInput={(event) => { form.password = (event.target as HTMLInputElement).value }} />
                </Field>
              ) : null}
              {modalError.value ? <ErrorNotice message={modalError.value} /> : null}
              <div class="portal-modal-actions">
                <button type="button" class="portal-btn" disabled={busy.value} onClick={close}>取消</button>
                <button type="submit" class="portal-btn portal-btn-primary" disabled={busy.value}>
                  {busy.value ? '保存中…' : '确认保存'}
                </button>
              </div>
            </form>
          </Modal>
        ) : null}
      </div>
    )
  },
})
