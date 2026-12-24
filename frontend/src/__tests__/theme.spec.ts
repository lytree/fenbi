import { afterEach, describe, expect, it, vi } from 'vitest'
import { initTheme, theme, toggleTheme } from '../shared/ui/theme'

describe('主题初始化', () => {
  afterEach(() => {
    localStorage.clear()
    document.documentElement.dataset.theme = 'light'
    vi.restoreAllMocks()
  })

  it('按已保存选择同步 html 与响应式主题，登录页也能切换', () => {
    localStorage.setItem('fenbi.lan-editor.theme', 'dark')
    document.documentElement.dataset.theme = 'light'
    initTheme()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(theme.mode).toBe('dark')
    toggleTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem('fenbi.lan-editor.theme')).toBe('light')
  })

  it('没有用户选择时跟随系统暗色，而不是被首屏亮色覆盖', () => {
    localStorage.clear()
    document.documentElement.dataset.theme = 'light'
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: true, addEventListener: vi.fn() })),
    })
    initTheme()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(theme.mode).toBe('dark')
  })
})
