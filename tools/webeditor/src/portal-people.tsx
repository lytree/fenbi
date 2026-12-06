import { computed, defineComponent, reactive, ref } from 'vue'
import {
  errorMessage, portalApi,
  type BatchItem, type ClassRoom, type Student, type Teacher,
} from './portal-api'
import {
  Badge, Empty, ErrorNotice, Field, Icon, Loading, Modal, PageHead, passwordUsable, portalNotify,
} from './portal-ui'

type ModalKind = 'student-create' | 'student-edit' | 'student-reset' | 'class-create' | 'class-edit' | 'batch' | null

export default defineComponent({
  name: 'PortalPeoplePage',
  props: { isAdmin: { type: Boolean, default: false } },
  setup(props) {
    const classes = ref<ClassRoom[]>([])
    const teachers = ref<Teacher[]>([])
    const students = ref<Student[]>([])
    const classFilter = ref('')
    const keyword = ref('')
    const loading = ref(true)
    const error = ref('')
    const busy = ref(false)
    const modal = ref<ModalKind>(null)
    const modalError = ref('')
    const batchResult = ref<{ createdCount: number; items: BatchItem[] } | null>(null)

    const studentForm = reactive({
      id: '', studentNo: '', name: '', classId: '', status: 'active', password: '',
    })
    const classForm = reactive({ id: '', name: '', teacherId: '', status: 'active' })
    const resetForm = reactive({ id: '', name: '', password: '' })
    const batchForm = reactive({ classId: '', text: '', password: '' })

    const filteredStudents = computed(() => students.value)
    const activeClasses = computed(() => classes.value.filter((item) => item.status === 'active'))
    const preferredActiveClass = () => activeClasses.value.some((item) => item.id === classFilter.value)
      ? classFilter.value
      : activeClasses.value[0]?.id || ''

    const load = async () => {
      loading.value = true
      error.value = ''
      try {
        const [classRows, studentRows] = await Promise.all([
          portalApi.classes(),
          portalApi.students(classFilter.value, keyword.value),
        ])
        classes.value = classRows
        students.value = studentRows
        if (props.isAdmin) teachers.value = await portalApi.teachers()
      } catch (e) {
        error.value = errorMessage(e)
      } finally {
        loading.value = false
      }
    }

    const search = async () => {
      loading.value = true
      error.value = ''
      try {
        students.value = await portalApi.students(classFilter.value, keyword.value)
      } catch (e) {
        error.value = errorMessage(e)
      } finally {
        loading.value = false
      }
    }

    const closeModal = () => {
      if (busy.value) return
      modal.value = null
      modalError.value = ''
      batchResult.value = null
    }

    const openCreateStudent = () => {
      Object.assign(studentForm, {
        id: '', studentNo: '', name: '', classId: preferredActiveClass(),
        status: 'active', password: '',
      })
      modalError.value = ''
      modal.value = 'student-create'
    }

    const openEditStudent = (student: Student) => {
      Object.assign(studentForm, {
        id: student.accountId, studentNo: student.studentNo, name: student.name,
        classId: student.classId || '', status: student.status || 'active', password: '',
      })
      modalError.value = ''
      modal.value = 'student-edit'
    }

    const openResetStudent = (student: Student) => {
      Object.assign(resetForm, { id: student.accountId, name: student.name, password: '' })
      modalError.value = ''
      modal.value = 'student-reset'
    }

    const openCreateClass = () => {
      Object.assign(classForm, {
        id: '', name: '', teacherId: teachers.value.find((t) => t.status === 'active')?.accountId || '',
        status: 'active',
      })
      modalError.value = ''
      modal.value = 'class-create'
    }

    const openEditClass = (item: ClassRoom) => {
      Object.assign(classForm, {
        id: item.id, name: item.name, teacherId: item.teacherId, status: item.status,
      })
      modalError.value = ''
      modal.value = 'class-edit'
    }

    const openBatch = () => {
      Object.assign(batchForm, {
        classId: preferredActiveClass(), text: '', password: '',
      })
      batchResult.value = null
      modalError.value = ''
      modal.value = 'batch'
    }

    const afterSave = async (message: string) => {
      portalNotify(message)
      modal.value = null
      modalError.value = ''
      await load()
    }

    const saveStudent = async () => {
      if (busy.value) return
      if (!studentForm.name.trim() || !studentForm.classId) {
        modalError.value = '请填写姓名并选择班级'
        return
      }
      if (!studentForm.id) {
        if (!studentForm.studentNo.trim()) {
          modalError.value = '请填写学号'
          return
        }
        const passwordError = passwordUsable(studentForm.password)
        if (passwordError) { modalError.value = passwordError; return }
      }
      busy.value = true
      modalError.value = ''
      try {
        if (studentForm.id) {
          await portalApi.updateStudent(studentForm.id, {
            name: studentForm.name.trim(), classId: studentForm.classId, status: studentForm.status,
          })
          await afterSave('学生资料已更新')
        } else {
          await portalApi.createStudent({
            studentNo: studentForm.studentNo.trim(), name: studentForm.name.trim(),
            classId: studentForm.classId, password: studentForm.password,
          })
          await afterSave('学生已添加')
        }
      } catch (e) {
        modalError.value = errorMessage(e)
      } finally {
        busy.value = false
      }
    }

    const resetStudent = async () => {
      const passwordError = passwordUsable(resetForm.password)
      if (passwordError) { modalError.value = passwordError; return }
      busy.value = true
      modalError.value = ''
      try {
        await portalApi.resetStudentPassword(resetForm.id, resetForm.password)
        await afterSave(`${resetForm.name} 的密码已重置，旧登录状态已失效`)
      } catch (e) {
        modalError.value = errorMessage(e)
      } finally {
        busy.value = false
      }
    }

    const saveClass = async () => {
      if (!classForm.name.trim() || !classForm.teacherId) {
        modalError.value = '请填写班级名称并选择负责教师'
        return
      }
      busy.value = true
      modalError.value = ''
      try {
        if (classForm.id) {
          await portalApi.updateClass(classForm.id, {
            name: classForm.name.trim(), teacherId: classForm.teacherId, status: classForm.status,
          })
          await afterSave('班级已更新')
        } else {
          await portalApi.createClass({ name: classForm.name.trim(), teacherId: classForm.teacherId })
          await afterSave('班级已创建')
        }
      } catch (e) {
        modalError.value = errorMessage(e)
      } finally {
        busy.value = false
      }
    }

    void load()

    const submitBatch = async () => {
      if (!batchForm.classId) { modalError.value = '请选择班级'; return }
      if (!batchForm.text.trim()) { modalError.value = '请粘贴“学号,姓名”名单'; return }
      const passwordError = passwordUsable(batchForm.password)
      if (passwordError) { modalError.value = passwordError; return }
      busy.value = true
      modalError.value = ''
      try {
        batchResult.value = await portalApi.batchStudents({
          classId: batchForm.classId, text: batchForm.text, password: batchForm.password,
        })
        portalNotify(`批量导入完成：成功 ${batchResult.value.createdCount} 人`)
        await load()
      } catch (e) {
        modalError.value = errorMessage(e)
      } finally {
        busy.value = false
      }
    }

    return () => (
      <div class="portal-page">
        <PageHead eyebrow="PEOPLE & CLASSES" title="学生与班级"
          description="维护学生账号、调班与启停，批量建立班级名单。">
          <button type="button" class="portal-btn" onClick={openBatch} disabled={!activeClasses.value.length}>
            <Icon name="upload" size={17} />批量添加
          </button>
          <button type="button" class="portal-btn portal-btn-primary" onClick={openCreateStudent}
            disabled={!activeClasses.value.length}>
            <Icon name="plus" size={17} />添加学生
          </button>
          {props.isAdmin ? (
            <button type="button" class="portal-btn" onClick={openCreateClass}>
              <Icon name="plus" size={17} />新建班级
            </button>
          ) : null}
        </PageHead>

        {!activeClasses.value.length && !loading.value ? (
          <div class="portal-notice is-info">
            {props.isAdmin ? '还没有正常状态的班级，请先新建班级并指定负责教师。' : '您还没有负责的正常班级；请联系管理员分配后再添加学生。'}
          </div>
        ) : null}

        <section class="portal-class-grid" aria-label="班级列表">
          {classes.value.map((item) => (
            <article class={['portal-class-card', classFilter.value === item.id && 'is-selected']} key={item.id}>
              <button type="button" class="portal-class-card-main" onClick={() => {
                classFilter.value = classFilter.value === item.id ? '' : item.id
                void search()
              }}>
                <span class="portal-class-card-top">
                  <span class="portal-class-icon"><Icon name="students" size={20} /></span>
                  <Badge status={item.status} />
                </span>
                <b>{item.name}</b>
                <small>{item.teacherName || '未指定负责教师'}</small>
                <span class="portal-class-count"><strong>{item.studentCount}</strong> 名正常状态学生</span>
              </button>
              {props.isAdmin ? (
                <footer>
                  <button type="button" class="portal-text-btn" onClick={() => openEditClass(item)}>
                    <Icon name="edit" size={14} />编辑 / 调教师
                  </button>
                  <button type="button" class="portal-text-btn" onClick={() => {
                    classFilter.value = item.id
                    openCreateStudent()
                  }}><Icon name="plus" size={14} />加学生</button>
                </footer>
              ) : null}
            </article>
          ))}
        </section>

        <section class="portal-panel portal-filter-panel portal-people-filters">
          <div class="portal-filters">
            <Field label="按班级筛选">
              <select class="portal-input portal-touch" value={classFilter.value}
                onChange={(event) => { classFilter.value = (event.target as HTMLSelectElement).value; void search() }}>
                <option value="">全部可见班级</option>
                {classes.value.map((item) => <option value={item.id}>{item.name}{item.status !== 'active' ? '（已归档）' : ''}</option>)}
              </select>
            </Field>
            <Field label="学号 / 姓名">
              <input class="portal-input portal-touch" value={keyword.value} placeholder="搜索学生"
                onInput={(event) => { keyword.value = (event.target as HTMLInputElement).value }}
                onKeydown={(event) => { if (event.key === 'Enter') void search() }} />
            </Field>
            <div class="portal-filter-submit">
              <button type="button" class="portal-btn portal-btn-primary portal-touch" onClick={() => void search()}>
                <Icon name="search" size={17} />查询
              </button>
            </div>
          </div>
          <span class="portal-muted">{filteredStudents.value.length} 名学生</span>
        </section>

        {error.value ? <ErrorNotice message={error.value} retry={load} /> : null}
        {loading.value ? <Loading text="正在加载班级与学生…" /> : filteredStudents.value.length ? (
          <section class="portal-panel portal-table-panel">
            <div class="portal-table-scroll">
              <table class="portal-table">
                <thead><tr><th>学生</th><th>学号</th><th>班级</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>
                  {filteredStudents.value.map((student) => (
                    <tr key={student.accountId}>
                      <td><div class="portal-person-cell">
                        <span class="portal-avatar">{(student.name || '学').slice(0, 1)}</span>
                        <b>{student.name}</b>
                      </div></td>
                      <td><span class="portal-mono">{student.studentNo}</span></td>
                      <td>{student.className || '未分班'}</td>
                      <td><Badge status={student.status} /></td>
                      <td><div class="portal-row-actions">
                        <button type="button" class="portal-btn is-small" onClick={() => openEditStudent(student)}>
                          <Icon name="edit" size={14} />编辑
                        </button>
                        <button type="button" class="portal-btn is-small" onClick={() => openResetStudent(student)}>
                          <Icon name="key" size={14} />重置密码
                        </button>
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : !error.value ? (
          <section class="portal-panel"><Empty title="没有找到学生" hint="调整筛选，或添加 / 批量导入学生。" /></section>
        ) : null}

        {modal.value === 'student-create' || modal.value === 'student-edit' ? (
          <Modal title={studentForm.id ? '编辑学生' : '添加单个学生'}
            subtitle={studentForm.id ? '可修改姓名、调入其他负责班级或停用账号。' : '初始密码至少 8 位；学生使用学号登录 Android 端。'}
            busy={busy.value} onClose={closeModal}>
            <form class="portal-form" onSubmit={(event) => { event.preventDefault(); void saveStudent() }}>
              <div class="portal-form-grid">
                <Field label="学号" required>
                  <input class="portal-input portal-touch" value={studentForm.studentNo} disabled={!!studentForm.id}
                    autocomplete="off" placeholder="如 2026001"
                    onInput={(event) => { studentForm.studentNo = (event.target as HTMLInputElement).value }} />
                </Field>
                <Field label="姓名" required>
                  <input class="portal-input portal-touch" value={studentForm.name} autocomplete="off"
                    onInput={(event) => { studentForm.name = (event.target as HTMLInputElement).value }} />
                </Field>
                <Field label="所属班级" required>
                  <select class="portal-input portal-touch" value={studentForm.classId}
                    onChange={(event) => { studentForm.classId = (event.target as HTMLSelectElement).value }}>
                    <option value="">请选择班级</option>
                    {classes.value.filter((item) => item.status === 'active' || item.id === studentForm.classId)
                      .map((item) => <option value={item.id}>{item.name}</option>)}
                  </select>
                </Field>
                {studentForm.id ? (
                  <Field label="账号状态">
                    <select class="portal-input portal-touch" value={studentForm.status}
                      onChange={(event) => { studentForm.status = (event.target as HTMLSelectElement).value }}>
                      <option value="active">正常</option>
                      <option value="disabled">停用</option>
                    </select>
                  </Field>
                ) : (
                  <Field label="初始密码" required hint="至少 8 位，可将密码告知学生。">
                    <input class="portal-input portal-touch" type="text" value={studentForm.password}
                      autocomplete="new-password" placeholder="设置初始密码"
                      onInput={(event) => { studentForm.password = (event.target as HTMLInputElement).value }} />
                  </Field>
                )}
              </div>
              {modalError.value ? <ErrorNotice message={modalError.value} /> : null}
              <div class="portal-modal-actions">
                <button type="button" class="portal-btn portal-touch" disabled={busy.value} onClick={closeModal}>取消</button>
                <button type="submit" class="portal-btn portal-btn-primary portal-touch" disabled={busy.value}>
                  {busy.value ? '保存中…' : studentForm.id ? '保存修改' : '添加学生'}
                </button>
              </div>
            </form>
          </Modal>
        ) : null}

        {modal.value === 'student-reset' ? (
          <Modal title={`重置 ${resetForm.name} 的密码`} busy={busy.value}
            subtitle="保存后，该学生现有登录状态会立即失效。" onClose={closeModal}>
            <form class="portal-form" onSubmit={(event) => { event.preventDefault(); void resetStudent() }}>
              <Field label="新密码" required hint="至少 8 位。">
                <input class="portal-input portal-touch" type="text" value={resetForm.password}
                  autocomplete="new-password" placeholder="输入新密码"
                  onInput={(event) => { resetForm.password = (event.target as HTMLInputElement).value }} />
              </Field>
              {modalError.value ? <ErrorNotice message={modalError.value} /> : null}
              <div class="portal-modal-actions">
                <button type="button" class="portal-btn" disabled={busy.value} onClick={closeModal}>取消</button>
                <button type="submit" class="portal-btn portal-btn-primary" disabled={busy.value}>
                  {busy.value ? '提交中…' : '确认重置'}
                </button>
              </div>
            </form>
          </Modal>
        ) : null}

        {modal.value === 'class-create' || modal.value === 'class-edit' ? (
          <Modal title={classForm.id ? '编辑班级' : '新建班级'} busy={busy.value}
            subtitle={props.isAdmin ? '班级负责教师只能管理本班学生与作答。' : ''} onClose={closeModal}>
            <form class="portal-form" onSubmit={(event) => { event.preventDefault(); void saveClass() }}>
              <div class="portal-form-grid">
                <Field label="班级名称" required>
                  <input class="portal-input portal-touch" value={classForm.name} placeholder="如 高一（3）班"
                    onInput={(event) => { classForm.name = (event.target as HTMLInputElement).value }} />
                </Field>
                <Field label="负责教师" required>
                  <select class="portal-input portal-touch" value={classForm.teacherId}
                    onChange={(event) => { classForm.teacherId = (event.target as HTMLSelectElement).value }}>
                    <option value="">请选择教师</option>
                    {teachers.value.filter((teacher) => teacher.status === 'active' || teacher.accountId === classForm.teacherId)
                      .map((teacher) => <option value={teacher.accountId}>{teacher.displayName}（{teacher.identifier}）</option>)}
                  </select>
                </Field>
                {classForm.id ? (
                  <Field label="班级状态" hint="归档不会删除学生或历史记录。">
                    <select class="portal-input portal-touch" value={classForm.status}
                      onChange={(event) => { classForm.status = (event.target as HTMLSelectElement).value }}>
                      <option value="active">正常</option>
                      <option value="archived">已归档</option>
                    </select>
                  </Field>
                ) : null}
              </div>
              {modalError.value ? <ErrorNotice message={modalError.value} /> : null}
              <div class="portal-modal-actions">
                <button type="button" class="portal-btn" disabled={busy.value} onClick={closeModal}>取消</button>
                <button type="submit" class="portal-btn portal-btn-primary" disabled={busy.value}>
                  {busy.value ? '保存中…' : '保存班级'}
                </button>
              </div>
            </form>
          </Modal>
        ) : null}

        {modal.value === 'batch' ? (
          <Modal title="批量添加学生" wide busy={busy.value}
            subtitle="每行一名学生：学号,姓名。支持中文逗号或 Tab；重复学号会逐行标出。" onClose={closeModal}>
            <div class="portal-form">
              <div class="portal-form-grid">
                <Field label="导入到班级" required>
                  <select class="portal-input portal-touch" value={batchForm.classId}
                    onChange={(event) => { batchForm.classId = (event.target as HTMLSelectElement).value }}>
                    <option value="">请选择班级</option>
                    {activeClasses.value.map((item) => <option value={item.id}>{item.name}</option>)}
                  </select>
                </Field>
                <Field label="统一初始密码" required hint="至少 8 位。">
                  <input class="portal-input portal-touch" type="text" value={batchForm.password}
                    autocomplete="new-password" placeholder="所有新学生使用同一初始密码"
                    onInput={(event) => { batchForm.password = (event.target as HTMLInputElement).value }} />
                </Field>
              </div>
              <Field label="学生名单" required hint="示例：2026001,张三；也可直接从 Excel 复制两列。">
                <textarea class="portal-input portal-textarea portal-mono" rows={7} value={batchForm.text}
                  placeholder={'2026001,张三\n2026002，李四'}
                  onInput={(event) => { batchForm.text = (event.target as HTMLTextAreaElement).value }} />
              </Field>
              {modalError.value ? <ErrorNotice message={modalError.value} /> : null}

              {batchResult.value ? (
                <section class="portal-batch-result" aria-live="polite">
                  <div class="portal-batch-summary">
                    <Badge tone="ok" text={`成功创建 ${batchResult.value.createdCount} 人`} />
                    <Badge tone="bad" text={`失败 ${batchResult.value.items.filter((item) => !item.ok).length} 行`} />
                  </div>
                  <div class="portal-table-scroll portal-batch-table">
                    <table class="portal-table">
                      <thead><tr><th>原行号</th><th>学号</th><th>姓名</th><th>结果</th></tr></thead>
                      <tbody>{batchResult.value.items.map((item) => (
                        <tr key={`${item.line}-${item.studentNo}`}>
                          <td>{item.line}</td><td>{item.studentNo}</td><td>{item.name}</td>
                          <td>{item.ok ? <Badge tone="ok" text="已创建" /> : <span class="portal-error-text">{item.error || '失败'}</span>}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </section>
              ) : null}

              <div class="portal-modal-actions">
                <button type="button" class="portal-btn" disabled={busy.value} onClick={closeModal}>
                  {batchResult.value ? '关闭' : '取消'}
                </button>
                <button type="button" class="portal-btn portal-btn-primary" disabled={busy.value}
                  onClick={() => void submitBatch()}>
                  {busy.value ? '逐行处理中…' : batchResult.value ? '再次提交名单' : '开始导入'}
                </button>
              </div>
            </div>
          </Modal>
        ) : null}
      </div>
    )
  },
})
