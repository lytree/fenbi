import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import LessonPlayer from '../components/lesson/LessonPlayer'
import { closeLesson, lessonPlayer, openLessonDeck, openLesson } from '../features/lesson/lesson-player'
import { defaultLessonSteps, type LessonScript } from '../features/lesson/lesson'
import type { LessonTarget } from '../features/lesson/lesson-deck'
import { clientEnd } from '../shared/core/platform'

function target(id: number, stem: string): LessonTarget {
  return {
    id,
    type: 'single',
    typeLabel: '单选题',
    stem,
    material: '',
    options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
    answer: 'A',
    analysis: `${stem}的解析`,
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function savedScript(q: LessonTarget): LessonScript {
  return {
    version: 1,
    questionId: q.id!,
    contentVersion: 'a'.repeat(64),
    updatedAt: 1,
    steps: defaultLessonSteps(q),
  }
}

beforeEach(() => {
  closeLesson()
  vi.unstubAllGlobals()
  vi.stubGlobal('fetch', vi.fn(async (input: any) => {
    const url = String(input)
    const id = Number(new URL(url, 'http://localhost').searchParams.get('questionId'))
    const q = id === 101 ? target(101, '第一题题干') : target(102, '第二题题干')
    if (url.startsWith('/api/lesson/script')) return json({ script: savedScript(q) })
    return json({ error: `unexpected ${url}` }, 404)
  }))
})

describe('题目 PPT 播放器', () => {
  it('按题干、选项、答案和解析翻页，最后进入下一题并保留题号', async () => {
    openLessonDeck([target(101, '第一题题干'), target(102, '第二题题干')], { title: '行测 · 讲解' })
    const wrapper = mount(LessonPlayer)
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.find('.lp-question-count').text()).toContain('1 / 2')
    expect(wrapper.find('.lp-slide').text()).toContain('第一题题干')

    // 题干 → A → B → 答案 → 解析（默认大纲共 5 步）
    for (let i = 0; i < 4; i += 1) {
      await wrapper.find('.lp-next').trigger('click')
    }
    expect(wrapper.find('.lp-step-type').text()).toBe('解析')
    expect(wrapper.find('.lp-slide').text()).toContain('第一题题干的解析')
    expect(wrapper.find('.lp-next').text()).toContain('下一题')

    await wrapper.find('.lp-next').trigger('click')
    await flushPromises()
    expect(wrapper.find('.lp-question-count').text()).toContain('2 / 2')
    expect(wrapper.find('.lp-slide').text()).toContain('第二题题干')
    for (let i = 0; i < 4; i += 1) await wrapper.find('.lp-next').trigger('click')
    expect(wrapper.find('.lp-step-type').text()).toBe('解析')
    expect(wrapper.find('.lp-next').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('目录可跳步，键盘左右翻页，Esc 关闭并恢复全局状态', async () => {
    openLesson(target(101, '键盘题'))
    const wrapper = mount(LessonPlayer)
    await flushPromises()

    await wrapper.find('.lp-controls [aria-expanded]').trigger('click')
    const items = wrapper.findAll('.lp-cat-item')
    expect(items).toHaveLength(5)
    await items[3].trigger('click')
    expect(wrapper.find('.lp-step-type').text()).toBe('答案')
    expect(wrapper.find('.lp-catalog').exists()).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.lp-step-type').text()).toBe('解析')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.lp-step-type').text()).toBe('答案')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(lessonPlayer.open).toBe(false)
    expect(wrapper.find('.lp-root').exists()).toBe(false)
    wrapper.unmount()
  })

  it('跨题后退落到上一题最后一步，而不是上一题开头', async () => {
    openLessonDeck([target(101, '第一题'), target(102, '第二题')], { startIndex: 1 })
    const wrapper = mount(LessonPlayer)
    await flushPromises()

    expect(wrapper.find('.lp-step-type').text()).toBe('题干')
    await wrapper.find('.lp-prev').trigger('click')
    await flushPromises()

    expect(wrapper.find('.lp-question-count').text()).toContain('1 / 2')
    expect(wrapper.find('.lp-step-type').text()).toBe('解析')
    expect(wrapper.find('.lp-prev').text()).toContain('上一步')
    wrapper.unmount()
  })

  it('讲稿接口失败时仍使用默认大纲，并显示可重试提示', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: '内部错误' }, 500)))
    openLesson(target(101, '离线题干'))
    const wrapper = mount(LessonPlayer)
    await flushPromises()

    expect(wrapper.find('.lp-load-warning').text()).toContain('默认大纲')
    expect(wrapper.find('.lp-slide').text()).toContain('离线题干')
    expect(wrapper.findAll('.lp-cat-item')).toHaveLength(0) // 目录未展开
    await wrapper.find('.lp-next').trigger('click')
    expect(wrapper.find('.lp-step-type').text()).toBe('选项')
    wrapper.unmount()
  })

  it('没有脚本 id 的新题不发请求，也能直接播放', async () => {
    const fetchMock = vi.mocked(globalThis.fetch)
    openLesson({ ...target(0, '未保存题'), id: undefined })
    const wrapper = mount(LessonPlayer)
    await flushPromises()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(wrapper.find('.lp-slide').text()).toContain('未保存题')
    wrapper.unmount()
  })

  it('学习端（/client）即使被旧链接调用也不会打开播放器', () => {
    clientEnd.value = true
    try {
      openLessonDeck([target(101, '学习端第一题')], { title: '学习端 · 讲解' })
      expect(lessonPlayer.open).toBe(false)
      openLesson(target(102, '学习端第二题'))
      expect(lessonPlayer.open).toBe(false)
    } finally {
      clientEnd.value = false
    }
  })
})
