import {webState} from '../api/web-state'
/**
 * 明暗两套皮：白天是冷灰纸面的校样台，夜里是同一张桌子关灯后的样子。
 *
 * 首屏由 index.html 里的内联脚本先把 `data-theme` 落到 <html> 上（读到 localStorage，
 * 没有就按系统偏好），这里只负责之后的状态同步和切换，避免「先白一下再变黑」。
 */
import { reactive } from 'vue'

export type ThemeMode = 'light' | 'dark'

/** 环境光：只换弥散光底色，不动语义色（对应设计文档 2.2） */
export type Atmosphere = 'mist' | 'dawn' | 'dusk'

export const ATMOSPHERE_LABEL: Record<Atmosphere, string> = {
  mist: '标准',
  dawn: '晨光',
  dusk: '暮色',
}

export const ATMOSPHERE_HINT: Record<Atmosphere, string> = {
  mist: '标准：低刺激中性背景与淡紫交互强调',
  dawn: '晨光：暖金铺底，适合长时间读题',
  dusk: '暮色：低饱和蓝灰背景',
}

const KEY = 'fenbi.lan-editor.theme'
const ATMOSPHERE_KEY = 'fenbi.lan-editor.atmosphere'

function readStored(): ThemeMode | null {
  try {
    const v = webState.getItem(KEY)
    return v === 'dark' || v === 'light' ? v : null
  } catch {
    // 隐私模式读不到 localStorage：当作用户没选过
    return null
  }
}

function readStoredAtmosphere(): Atmosphere | null {
  try {
    const v = webState.getItem(ATMOSPHERE_KEY)
    return v === 'mist' || v === 'dawn' || v === 'dusk' ? v : null
  } catch {
    return null
  }
}

function systemMode(): ThemeMode {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export const theme = reactive({
  /** 当前生效的主题；初值取 <html data-theme>，和首屏脚本保持一致 */
  mode: (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light') as ThemeMode,
})

export const atmosphere = reactive({
  /** 当前环境光；首屏脚本已经落到 <html data-atmosphere> 上 */
  mode: (document.documentElement.dataset.atmosphere as Atmosphere) || 'mist',
})

function apply(mode: ThemeMode, persist: boolean) {
  theme.mode = mode
  document.documentElement.dataset.theme = mode
  if (!persist) return
  try {
    webState.setItem(KEY, mode)
  } catch {
    // 存不下就只在这次会话里生效
  }
}

function applyAtmosphere(mode: Atmosphere, persist: boolean) {
  atmosphere.mode = mode
  document.documentElement.dataset.atmosphere = mode
  if (!persist) return
  try {
    webState.setItem(ATMOSPHERE_KEY, mode)
  } catch {
    // 同上：存不下就只在这次会话里生效
  }
}

/** 手动切换：选了就记住，之后不再跟系统走 */
export function toggleTheme() {
  apply(theme.mode === 'dark' ? 'light' : 'dark', true)
}

/** 三档氛围按顺序轮换：晨雾 → 晨光 → 暮色 → 晨雾 */
export function cycleAtmosphere() {
  const order: Atmosphere[] = ['mist', 'dawn', 'dusk']
  const next = order[(order.indexOf(atmosphere.mode) + 1) % order.length]
  applyAtmosphere(next, true)
}

/** 启动时对齐一次；用户没手动选过时，系统切明暗页面跟着换 */
export function initTheme() {
  const mode = readStored() ?? (document.documentElement.dataset.theme === 'dark' ? 'dark' : systemMode())
  apply(mode, false)
  applyAtmosphere(readStoredAtmosphere() ?? atmosphere.mode, false)
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (readStored()) return
    apply(e.matches ? 'dark' : 'light', false)
  })
}
