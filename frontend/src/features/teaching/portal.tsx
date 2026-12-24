import { computed, defineComponent, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  changeOwnPassword, errorMessage, loadMe, onUnauthorized,
  portalSession, type Session,
} from './portal-api'
import { clearServerSession } from '../../shared/api/server-api'
import PortalLogin from './portal-login'
import PortalOverviewPage from './portal-overview'
import PortalRecordsPage from './portal-records'
import PortalPeoplePage from './portal-people'
import PortalLibraryPage from './portal-library'
import PortalSystemPage from './portal-system'
import { ErrorNotice, Field, Icon, Modal, PortalToast, passwordUsable } from './portal-ui'

type Tab = 'overview' | 'records' | 'people' | 'library' | 'system'

interface Route { tab: Tab; gid: string }

const VALID_TABS: Tab[] = ['overview', 'records', 'people', 'library', 'system']

function readRoute(role?: string): Route {
  const raw = window.location.hash.replace(/^#\/?/, '')
  const [tabRaw, ...rest] = raw.split('/')
  let tab = VALID_TABS.includes(tabRaw as Tab) ? tabRaw as Tab : (role === 'admin' ? 'overview' : 'records')
  if (tab === 'overview' && role !== 'admin') tab = 'records'
  if (tab === 'system' && role !== 'admin') tab = 'records'
  let gid = ''
  if (tab === 'records' && rest[0]) {
    try { gid = decodeURIComponent(rest[0]) } catch { gid = rest[0] }
  }
  return { tab, gid }
}

export default defineComponent({
  name: 'PortalApp',
  setup() {
    const session = ref<Session | null>(portalSession())
    const authNotice = ref('')
    const route = ref<Route>(readRoute(session.value?.role))
    const meError = ref('')
    const passwordOpen = ref(false)
    const passwordBusy = ref(false)
    const passwordError = ref('')
    const passwordForm = reactive({ oldPassword: '', newPassword: '', confirm: '' })
    const isAdmin = computed(() => session.value?.role === 'admin')
    const displayName = computed(() => session.value?.displayName || session.value?.identifier || '教师')
    const roleName = computed(() => isAdmin.value ? '管理员' : '教师')
    const navItems = computed(() => [
      ...(isAdmin.value ? [{ id: 'overview' as Tab, label: '概况', icon: 'overview' }] : []),
      { id: 'records' as Tab, label: '作答记录', icon: 'records' },
      { id: 'people' as Tab, label: '学生与班级', icon: 'students' },
      { id: 'library' as Tab, label: '题库导入', icon: 'library' },
      ...(isAdmin.value ? [{ id: 'system' as Tab, label: '系统管理', icon: 'system' }] : []),
    ])

    const syncRoute = () => {
      route.value = readRoute(session.value?.role)
      window.scrollTo({ top: 0 })
    }

    const navigate = (tab: string, gid = '') => {
      const next = `#/${tab}${tab === 'records' && gid ? `/${encodeURIComponent(gid)}` : ''}`
      if (window.location.hash === next) syncRoute()
      else window.location.hash = next
    }

    const handleUnauthorized = () => {
      session.value = null
      authNotice.value = '登录已失效或账号已被停用，请重新登录。'
      passwordOpen.value = false
    }

    // 同步注册，确保子页面挂载后的首批 401 也能立刻回到登录页。
    const stopUnauthorized = onUnauthorized(handleUnauthorized)

    const refreshMe = async () => {
      if (!session.value) return
      meError.value = ''
      try {
        const profile = await loadMe()
        if (profile.role === 'student') {
          clearServerSession()
          session.value = null
          authNotice.value = '学生账号请使用 Android 学生端。'
          return
        }
        session.value = { ...session.value, ...profile }
        route.value = readRoute(profile.role)
      } catch (e) {
        meError.value = errorMessage(e)
      }
    }

    onMounted(() => {
      window.addEventListener('hashchange', syncRoute)
      if (session.value) void refreshMe()
    })
    onBeforeUnmount(() => {
      window.removeEventListener('hashchange', syncRoute)
      stopUnauthorized()
    })

    const logout = () => {
      clearServerSession()
      session.value = null
      authNotice.value = '已安全退出。'
    }

    const openPassword = () => {
      Object.assign(passwordForm, { oldPassword: '', newPassword: '', confirm: '' })
      passwordError.value = ''
      passwordOpen.value = true
    }

    const submitPassword = async () => {
      if (passwordBusy.value) return
      const weak = passwordUsable(passwordForm.newPassword)
      if (!passwordForm.oldPassword) { passwordError.value = '请填写原密码'; return }
      if (weak) { passwordError.value = weak; return }
      if (passwordForm.newPassword !== passwordForm.confirm) {
        passwordError.value = '两次输入的新密码不一致'
        return
      }
      passwordBusy.value = true
      passwordError.value = ''
      try {
        await changeOwnPassword(passwordForm.oldPassword, passwordForm.newPassword)
        clearServerSession()
        passwordOpen.value = false
        session.value = null
        authNotice.value = '密码已修改，请使用新密码重新登录。'
      } catch (e) {
        passwordError.value = errorMessage(e)
      } finally {
        passwordBusy.value = false
      }
    }

    if (!session.value) {
      return () => (
        <>
          <PortalLogin notice={authNotice.value} onSuccess={() => {
            session.value = portalSession()
            authNotice.value = ''
            route.value = readRoute(session.value?.role)
            void refreshMe()
          }} />
          <PortalToast />
        </>
      )
    }

    return () => (
      <div class="portal-root portal-app-root">
        <header class="portal-topbar">
          <a class="portal-product" href={isAdmin.value ? '#/overview' : '#/records'}
            onClick={(event) => {
              event.preventDefault()
              navigate(isAdmin.value ? 'overview' : 'records')
            }} aria-label="QBank 工作台首页">
            <span class="portal-brand-mark">Q</span>
            <span class="portal-product-name">QBank <small>教学工作台</small></span>
          </a>

          <div class="portal-top-account">
            <span class="portal-user">
              <span class="portal-user-avatar">{displayName.value.slice(0, 1)}</span>
              <span class="portal-user-text"><b>{displayName.value}</b><small>{roleName.value}</small></span>
            </span>
            <button type="button" class="portal-btn is-small portal-top-btn" onClick={openPassword}>
              <Icon name="lock" size={15} /><span>修改密码</span>
            </button>
            <button type="button" class="portal-icon-btn portal-logout" aria-label="退出登录" title="退出登录" onClick={logout}>
              <Icon name="logout" size={18} />
            </button>
          </div>
        </header>

        <nav class="portal-nav" aria-label="工作台主导航">
          <div class="portal-nav-inner">
            {navItems.value.map((item) => (
              <button type="button" class={['portal-nav-item', route.value.tab === item.id && 'is-active']}
                aria-current={route.value.tab === item.id ? 'page' : undefined}
                onClick={() => navigate(item.id)}>
                <Icon name={item.icon} size={18} /><span>{item.label}</span>
              </button>
            ))}
            <a class="portal-nav-item portal-nav-editor" href="#/editor">
              <Icon name="edit" size={18} /><span>高级题库编辑</span>
            </a>
          </div>
        </nav>

        {meError.value ? (
          <div class="portal-me-error">
            <ErrorNotice message={`资料同步失败：${meError.value}。当前仍可使用已缓存的角色信息。`} retry={refreshMe} />
          </div>
        ) : null}

        <main class="portal-main">
          {route.value.tab === 'overview' && isAdmin.value ? (
            <PortalOverviewPage session={session.value!} navigate={navigate} />
          ) : null}
          {route.value.tab === 'records' ? (
            <PortalRecordsPage initialGid={route.value.gid} canGrade={isAdmin.value || session.value?.role === 'teacher'} />
          ) : null}
          {route.value.tab === 'people' ? <PortalPeoplePage isAdmin={isAdmin.value} /> : null}
          {route.value.tab === 'library' ? <PortalLibraryPage /> : null}
          {route.value.tab === 'system' && isAdmin.value ? <PortalSystemPage /> : null}
        </main>

        <footer class="portal-footer">
          <span>QBank 教学工作台</span>
          <span>作答数据以服务端最新保存为准</span>
        </footer>

        {passwordOpen.value ? (
          <Modal title="修改登录密码" busy={passwordBusy.value}
            subtitle="修改成功后，当前与其他已登录设备都会失效，需要重新登录。"
            onClose={() => { if (!passwordBusy.value) passwordOpen.value = false }}>
            <form class="portal-form" onSubmit={(event) => { event.preventDefault(); void submitPassword() }}>
              <Field label="原密码" required>
                <input class="portal-input portal-touch" type="password" autocomplete="current-password"
                  value={passwordForm.oldPassword}
                  onInput={(event) => { passwordForm.oldPassword = (event.target as HTMLInputElement).value }} />
              </Field>
              <Field label="新密码" required hint="至少 8 位。">
                <input class="portal-input portal-touch" type="password" autocomplete="new-password"
                  value={passwordForm.newPassword}
                  onInput={(event) => { passwordForm.newPassword = (event.target as HTMLInputElement).value }} />
              </Field>
              <Field label="确认新密码" required>
                <input class="portal-input portal-touch" type="password" autocomplete="new-password"
                  value={passwordForm.confirm}
                  onInput={(event) => { passwordForm.confirm = (event.target as HTMLInputElement).value }} />
              </Field>
              {passwordError.value ? <ErrorNotice message={passwordError.value} /> : null}
              <div class="portal-modal-actions">
                <button type="button" class="portal-btn" disabled={passwordBusy.value}
                  onClick={() => { passwordOpen.value = false }}>取消</button>
                <button type="submit" class="portal-btn portal-btn-primary" disabled={passwordBusy.value}>
                  {passwordBusy.value ? '提交中…' : '确认修改'}
                </button>
              </div>
            </form>
          </Modal>
        ) : null}
        <PortalToast />
      </div>
    )
  },
})
