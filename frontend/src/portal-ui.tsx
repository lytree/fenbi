import { defineComponent, onBeforeUnmount, onMounted, reactive, type PropType } from 'vue'
import { statusLabel, statusTone } from './portal-api'

export function portalNotify(message: string, tone: 'ok' | 'bad' = 'ok'): void {
  toast.message = message
  toast.tone = tone
  toast.visible = true
  window.clearTimeout(toast.timer)
  toast.timer = window.setTimeout(() => { toast.visible = false }, 3600)
}

const toast = reactive({ message: '', tone: 'ok' as 'ok' | 'bad', visible: false, timer: 0 })

export const PortalToast = defineComponent({
  name: 'PortalToast',
  setup() {
    return () => toast.visible ? (
      <div class={['portal-toast', `is-${toast.tone}`]} role={toast.tone === 'bad' ? 'alert' : 'status'}>
        <span class="portal-toast-dot" />
        <span>{toast.message}</span>
        <button type="button" aria-label="关闭提示" onClick={() => { toast.visible = false }}>×</button>
      </div>
    ) : null
  },
})

const iconPaths: Record<string, string> = {
  overview: 'M4 13h6V4H4v9Zm0 7h6v-4H4v4Zm10 0h6v-9h-6v9Zm0-16v4h6V4h-6Z',
  records: 'M7 3h10a2 2 0 0 1 2 2v16l-3-2-2 2-2-2-2 2-2-2-3 2V5a2 2 0 0 1 2-2Zm2 5h6M9 12h6',
  students: 'M16 19v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8-3a3 3 0 0 1 0 6m1 3a4 4 0 0 1 4 4v1',
  library: 'M4 4h5v16H4V4Zm7 0h5v16h-5V4Zm7 1 3 .6-3 15.4-3-.6L18 5Z',
  system: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Zm8.5 3.5-.2-2 2-1.5-2-3.4-2.3 1a8 8 0 0 0-1.7-1L16 2.5h-4l-.3 2.6a8 8 0 0 0-1.7 1l-2.3-1-2 3.4 2 1.5-.2 2 .2 2-2 1.5 2 3.4 2.3-1a8 8 0 0 0 1.7 1l.3 2.6h4l.3-2.6a8 8 0 0 0 1.7-1l2.3 1 2-3.4-2-1.5.2-2Z',
  arrow: 'M5 12h14m-5-5 5 5-5 5',
  back: 'M19 12H5m5 5-5-5 5-5',
  plus: 'M12 5v14M5 12h14',
  search: 'M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15Zm5.5-1.5 4 4',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  edit: 'm4 16-.8 4.8L8 20 19 9l-4-4L4 16Z',
  key: 'M14 8a5 5 0 1 1-4.6 7H6v3H3v-3H1v-3h8.4A5 5 0 0 1 14 8Zm3 5h.01',
  close: 'm6 6 12 12M18 6 6 18',
  logout: 'M9 4H4v16h5m6-4 4-4-4-4m4 4H9',
  lock: 'M6 10V8a6 6 0 0 1 12 0v2M5 10h14v11H5V10Z',
  check: 'm5 12 4 4L19 6',
  warning: 'M12 3 2 21h20L12 3Zm0 6v5m0 3h.01',
  refresh: 'M20 7v5h-5M4 17v-5h5m10.5-1A8 8 0 0 0 5.6 6.6L4 8m0 8 1.6 1.4A8 8 0 0 0 19.5 13',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
}

export const Icon = defineComponent({
  name: 'PortalIcon',
  props: { name: { type: String, required: true }, size: { type: Number, default: 19 } },
  setup(props) {
    return () => (
      <svg class="portal-icon" width={props.size} height={props.size} viewBox="0 0 24 24"
        fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"
        stroke-linejoin="round" aria-hidden="true">
        <path d={iconPaths[props.name] ?? iconPaths.records} />
      </svg>
    )
  },
})

export const Badge = defineComponent({
  name: 'PortalBadge',
  props: {
    status: { type: String, default: '' },
    text: { type: String, default: '' },
    tone: { type: String as PropType<'ok' | 'warn' | 'bad' | 'neutral'>, default: '' },
  },
  setup(props) {
    return () => {
      const tone = props.tone || statusTone(props.status)
      return <span class={['portal-badge', `is-${tone}`]}>{props.text || statusLabel(props.status)}</span>
    }
  },
})

export const Loading = defineComponent({
  name: 'PortalLoading',
  props: { text: { type: String, default: '正在加载…' } },
  setup(props) {
    return () => <div class="portal-loading" role="status"><span class="portal-spinner" />{props.text}</div>
  },
})

export const Empty = defineComponent({
  name: 'PortalEmpty',
  props: { title: { type: String, default: '暂无数据' }, hint: { type: String, default: '' } },
  setup(props) {
    return () => (
      <div class="portal-empty">
        <span class="portal-empty-mark">∅</span>
        <b>{props.title}</b>
        {props.hint ? <p>{props.hint}</p> : null}
      </div>
    )
  },
})

export const ErrorNotice = defineComponent({
  name: 'PortalErrorNotice',
  props: { message: { type: String, required: true }, retry: { type: Function as PropType<() => void>, default: null } },
  setup(props) {
    return () => (
      <div class="portal-notice is-error" role="alert">
        <span class="portal-notice-icon">!</span>
        <div class="portal-notice-body">{props.message}</div>
        {props.retry ? (
          <button type="button" class="portal-btn is-small" onClick={props.retry}>
            <Icon name="refresh" size={15} />重试
          </button>
        ) : null}
      </div>
    )
  },
})

export const Field = defineComponent({
  name: 'PortalField',
  props: {
    label: { type: String, required: true },
    hint: { type: String, default: '' },
    required: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    return () => (
      <label class="portal-field">
        <span class="portal-field-label">{props.label}{props.required ? <em>*</em> : null}</span>
        {slots.default?.()}
        {props.hint ? <small>{props.hint}</small> : null}
      </label>
    )
  },
})

export const Modal = defineComponent({
  name: 'PortalModal',
  props: {
    title: { type: String, required: true },
    subtitle: { type: String, default: '' },
    busy: { type: Boolean, default: false },
    wide: { type: Boolean, default: false },
  },
  emits: ['close'],
  setup(props, { slots, emit }) {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !props.busy) emit('close')
    }
    onMounted(() => window.addEventListener('keydown', onKey))
    onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
    return () => (
      <div class="portal-modal-mask" onPointerdown={(event: PointerEvent) => {
        if (event.target === event.currentTarget && !props.busy) emit('close')
      }}>
        <section class={['portal-modal', props.wide && 'is-wide']} role="dialog" aria-modal="true" aria-label={props.title}>
          <header class="portal-modal-head">
            <div>
              <h2>{props.title}</h2>
              {props.subtitle ? <p>{props.subtitle}</p> : null}
            </div>
            <button type="button" class="portal-icon-btn" aria-label="关闭" disabled={props.busy}
              onClick={() => emit('close')}><Icon name="close" /></button>
          </header>
          <div class="portal-modal-body">{slots.default?.()}</div>
        </section>
      </div>
    )
  },
})

export const PageHead = defineComponent({
  name: 'PortalPageHead',
  props: { eyebrow: { type: String, default: 'QBANK / WORKSPACE' }, title: String, description: String },
  setup(props, { slots }) {
    return () => (
      <div class="portal-page-head">
        <div>
          <div class="portal-eyebrow">{props.eyebrow}</div>
          <h1>{props.title}</h1>
          {props.description ? <p>{props.description}</p> : null}
        </div>
        {slots.actions || slots.default ? (
          <div class="portal-page-actions">{(slots.actions ?? slots.default)?.()}</div>
        ) : null}
      </div>
    )
  },
})

export function passwordUsable(password: string): string {
  if (password.length < 8) return '密码至少需要 8 位'
  return ''
}

export function answerText(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if ((trimmed.startsWith('[') && trimmed.endsWith(']')) ||
        (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (Array.isArray(parsed)) {
          return parsed.map((item) => typeof item === 'object' && item !== null
            ? JSON.stringify(item) : String(item)).join('、')
        }
        if (parsed && typeof parsed === 'object') return JSON.stringify(parsed)
      } catch { /* 非 JSON 按原文展示 */ }
    }
    return value
  }
  if (Array.isArray(value)) return value.map(String).join('、')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}
