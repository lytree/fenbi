import { StageAction } from '../../features/annotation/LectureStageIcon'
import { computed, defineComponent, onMounted, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { Question } from '../../types'
import { api } from '../../shared/api/api'
import type { LessonSaveResult } from '../../shared/api/api'
import { askConfirm, state, toast, ui } from '../../store'
import {
  LESSON_LIMITS, LESSON_PREVIEW_LAYOUTS, LESSON_SCRIPT_MODES, LESSON_STEP_TYPES,
  UNKNOWN_CONTENT_VERSION, defaultLessonSteps, draftLessonScript, duplicateLessonStep,
  lessonOptionKeys, lessonOptionText, lessonPreviewSteps, lessonReferenceWarnings, lessonScriptText,
  reorderStep, sanitizeLessonScript, validateLessonScript,
  type LessonPreviewLayout, type LessonScript, type LessonScriptMode, type LessonStep, type LessonStepType,
} from '../../features/lesson/lesson'
import {
  cacheLessonDraft, clearLessonDraft, getLessonDraft,
} from '../../features/lesson/lesson-draft'
import QTextField from '../common/QTextField'

const TYPE_LABEL: Record<LessonStepType, string> = {
  STEM: '题干',
  CONDITION: '条件',
  OPTION: '选项',
  ANSWER: '答案',
  ANALYSIS: '解析',
  KEY_POINT: '重点',
  FREE: '自由页',
}

/**
 * 单题共用讲解脚本的结构化编辑器。
 *
 * 只在展开时读取 `/api/lesson/script`；编辑内容按题目的临时 `_uid` 缓存在内存里，
 * 折叠卡片 / 筛选后不会丢。保存是独立请求，不修改题目答案、解析、grading，也不随发布走。
 */
export default defineComponent({
  name: 'LessonEditor',
  props: {
    question: { type: Object as PropType<Question>, required: true },
    /** 测试 / 特殊入口可直接展开；普通题目卡默认收起，避免一次渲染大量表单。 */
    initiallyOpen: { type: Boolean, default: false },
  },
  setup(props) {
    const open = ref(props.initiallyOpen)
    const loading = ref(false)
    const loaded = ref(false)
    const loadError = ref('')
    const saving = ref(false)
    const saveMessage = ref('')
    const saveOk = ref(false)
    const errors = ref<string[]>([])
    const script = ref<LessonScript | null>(null)
    const baseline = ref('')
    const serverContentVersion = ref<string | null>(null)
    const serverInvalidOptions = ref<string[]>([])

    // 播放预览：只读，不写任何个人状态（书签 / 进度 / 笔迹）。
    const previewOpen = ref(false)
    const previewMode = ref<LessonScriptMode>('full')
    const previewLayout = ref<LessonPreviewLayout>('focus')
    const previewIndex = ref(0)
    const PREVIEW_MODE_LABEL: Record<LessonScriptMode, string> = {
      full: '全文', key: '仅重点', none: '隐藏',
    }
    const PREVIEW_LAYOUT_LABEL: Record<LessonPreviewLayout, string> = {
      focus: '专注', original: '原文', teleprompter: '提词',
    }

    const q = () => props.question
    const optionKeys = computed(() => lessonOptionKeys(q()))
    const dirty = computed(() => {
      if (!script.value) return false
      if (!baseline.value) return true
      return JSON.stringify(script.value) !== baseline.value
    })
    const warnings = computed(() => lessonReferenceWarnings(
      script.value,
      q(),
      serverContentVersion.value,
      serverInvalidOptions.value,
      !state.dirty,
    ))
    const totalChars = computed(() => script.value?.steps.reduce(
      (sum, step) => sum + (step.title?.length ?? 0) + (step.text?.length ?? 0) + (step.script?.length ?? 0),
      0,
    ) ?? 0)

    const previewSteps = computed(() => lessonPreviewSteps(script.value))
    const currentPreviewStep = computed(() => {
      const list = previewSteps.value
      if (!list.length) return null
      return list[Math.min(Math.max(previewIndex.value, 0), list.length - 1)] ?? null
    })
    const versionMatches = computed(() =>
      !serverContentVersion.value || script.value?.contentVersion === serverContentVersion.value,
    )

    watch(previewSteps, (list) => {
      if (previewIndex.value >= list.length) previewIndex.value = Math.max(0, list.length - 1)
    })

    const movePreview = (delta: number) => {
      const next = previewIndex.value + delta
      if (next < 0 || next >= previewSteps.value.length) return
      previewIndex.value = next
    }

    const remember = () => {
      if (script.value) cacheLessonDraft(q()._uid, script.value)
    }

    const useDefaultDraft = () => {
      const current = serverContentVersion.value || UNKNOWN_CONTENT_VERSION
      script.value = {
        version: 1,
        questionId: q().id ?? 0,
        contentVersion: current,
        updatedAt: Date.now(),
        steps: defaultLessonSteps(q()),
      }
      baseline.value = ''
      loaded.value = true
    }

    const load = async (force = false) => {
      if (loading.value || (loaded.value && !force)) return
      const questionId = q().id
      if (!questionId) {
        useDefaultDraft()
        loadError.value = '这道题还没有发布，暂时只能先编辑草稿；发布题目并获得题目 id 后才能保存讲解。'
        return
      }
      loading.value = true
      loadError.value = ''
      try {
        const res = await api.lessonScript(questionId)
        const raw = res.script
        serverContentVersion.value = raw?.currentContentVersion ?? res.currentContentVersion ?? null
        serverInvalidOptions.value = raw?.invalidOptionReferences ?? res.invalidOptionReferences ?? []
        const cached = getLessonDraft(q()._uid)
        const next = draftLessonScript(q(), raw, serverContentVersion.value)
        if (cached) {
          // 收起 / 重新展开前已有未保存输入：服务端内容只用于版本与引用元数据，不能覆盖草稿。
          script.value = cached
          baseline.value = ''
        } else {
          script.value = next
          baseline.value = JSON.stringify(next)
        }
        loaded.value = true
      } catch (e) {
        loadError.value = e instanceof Error ? e.message : '读取讲解脚本失败'
      } finally {
        loading.value = false
      }
    }

    watch(open, (value) => { if (value) void load() })
    onMounted(() => { if (open.value) void load() })

    // 题目发布成功会把全局 dirty 清掉：重新取手机指纹 / 失效名单。
    // 有未保存讲解时 load(true) 仍优先保留内存草稿，只更新引用元数据。
    watch(() => state.dirty, (dirty, wasDirty) => {
      if (!dirty && wasDirty && open.value && loaded.value && q().id && !saving.value) {
        void load(true)
      }
    })

    // 新题发布后拿到 id：允许继续保存刚才的草稿，不重新拉取并覆盖输入。
    watch(() => q().id, (id, oldId) => {
      if (!id || id === oldId) return
      if (script.value) script.value.questionId = id
      loadError.value = ''
      if (open.value && !loaded.value) void load()
    })

    const toggle = () => {
      open.value = !open.value
    }

    const mutate = (fn: () => void) => {
      if (!script.value) return
      fn()
      remember()
      saveMessage.value = ''
      saveOk.value = false
      if (errors.value.length) errors.value = validateLessonScript(script.value, q())
    }

    const updateStep = (index: number, patch: Partial<LessonStep>) => {
      mutate(() => {
        const step = script.value?.steps[index]
        if (step) Object.assign(step, patch)
      })
    }

    const onText = (index: number, field: 'title' | 'text' | 'script' | 'optionKey') => (e: Event) => {
      updateStep(index, { [field]: (e.target as HTMLInputElement | HTMLTextAreaElement).value })
    }

    const onBoolean = (index: number, field: 'showAnswer' | 'showMaterial' | 'isKeyPoint' | 'hidden') => (e: Event) => {
      updateStep(index, { [field]: (e.target as HTMLInputElement).checked })
    }

    const addStep = () => {
      if (!script.value) return
      if (script.value.steps.length >= LESSON_LIMITS.steps) {
        saveMessage.value = `最多 ${LESSON_LIMITS.steps} 步`
        saveOk.value = false
        return
      }
      mutate(() => {
        const step = {
          ...defaultLessonSteps(q())[0],
          stepId: `free_${Date.now().toString(36)}_${script.value!.steps.length + 1}`,
          type: 'FREE' as LessonStepType,
          title: '',
          text: '',
          optionKey: '',
          showAnswer: false,
          showMaterial: false,
          isKeyPoint: false,
          hidden: false,
          script: '',
        }
        script.value!.steps.push(step)
      })
    }

    const copyStep = (index: number) => {
      if (!script.value) return
      if (script.value.steps.length >= LESSON_LIMITS.steps) {
        saveMessage.value = `最多 ${LESSON_LIMITS.steps} 步，不能继续复制`
        saveOk.value = false
        return
      }
      const copy = duplicateLessonStep(script.value.steps, index)
      if (!copy) return
      mutate(() => { script.value!.steps.splice(index + 1, 0, copy) })
    }

    const removeStep = async (index: number) => {
      if (!script.value) return
      if (script.value.steps.length <= 1) {
        saveMessage.value = '至少保留一个步骤；可以清空内容或隐藏这一步'
        saveOk.value = false
        return
      }
      const step = script.value.steps[index]
      const ok = await askConfirm(
        `删除第 ${index + 1} 步「${step.title || step.stepId}」？`,
        '只修改本题共用讲解脚本，保存后生效。其他会话里挂在这个 stepId 上的个人书签和笔迹不会迁移到相邻步骤；若以后恢复同一 stepId，它们仍可重新关联。',
        '删除这一步',
      )
      if (!ok || !script.value) return
      mutate(() => { script.value!.steps.splice(index, 1) })
    }

    const moveStep = (index: number, delta: number) => {
      if (!script.value) return
      const next = reorderStep(script.value.steps, index, delta)
      if (next === script.value.steps) return
      mutate(() => { script.value!.steps = next })
    }

    const restoreDefault = async () => {
      if (!script.value) return
      const ok = await askConfirm(
        '恢复默认讲解大纲？',
        '会用题干、选项、答案、解析和考点重新生成当前编辑区的步骤，覆盖尚未保存的讲解改动；只有再点「保存讲解」才会写入题库。\n\n题目、答案、解析、评分、个人书签、播放进度和笔迹都不会被删除或重算。',
        '恢复默认大纲',
      )
      if (!ok || !script.value) return
      mutate(() => {
        script.value!.steps = defaultLessonSteps(q())
        script.value!.contentVersion = serverContentVersion.value || UNKNOWN_CONTENT_VERSION
      })
      saveMessage.value = '已恢复为默认大纲（尚未保存），请检查后点「保存讲解」。'
      saveOk.value = true
    }

    const save = async () => {
      if (!script.value || saving.value) return
      const questionId = q().id
      if (!questionId) {
        saveMessage.value = '题目还没有 id，请先发布题目后再保存讲解。'
        saveOk.value = false
        return
      }
      const payload = sanitizeLessonScript(script.value)
      payload.questionId = questionId
      // 网页上可能有尚未发布的选项改动；此时不能拿草稿选项否定手机里的已发布引用。
      // 服务端保存前会按手机当前题目再校验一次；无未发布改动时本地提前给出更具体的错误。
      const validationQuestion = state.dirty ? { id: questionId, type: q().type } : q()
      const foundErrors = validateLessonScript(payload, validationQuestion)
      errors.value = foundErrors
      if (foundErrors.length) {
        saveMessage.value = `有 ${foundErrors.length} 处需要修正，尚未发送；当前草稿已保留。`
        saveOk.value = false
        return
      }
      saving.value = true
      saveMessage.value = ''
      try {
        const res = await api.lessonScriptSave(questionId, payload)
        const saved: LessonScript | undefined = res.script
        if (saved?.contentVersion) {
          payload.contentVersion = saved.contentVersion
          serverContentVersion.value = saved.contentVersion
        }
        // 服务端已按当前题目校验并规范化；旧的失效引用名单不能继续挂在界面上。
        serverInvalidOptions.value = []
        if (saved?.updatedAt) payload.updatedAt = saved.updatedAt
        script.value = payload
        baseline.value = JSON.stringify(payload)
        errors.value = []
        clearLessonDraft(q()._uid)
        saveMessage.value = '讲解脚本已保存。'
        saveOk.value = true
        toast('人工讲解已保存', 'ok')
      } catch (e) {
        saveMessage.value = e instanceof Error ? e.message : '保存讲解失败'
        saveOk.value = false
        remember()
      } finally {
        saving.value = false
      }
    }

    return () => {
      const question = q()
      const current = script.value
      const count = current?.steps.length ?? 0
      const invalidCount = warnings.value.length
      const uid = question._uid

      return (
        <section
          class={['lesson-editor', open.value && 'open', dirty.value && 'dirty']}
          data-lesson-editor={uid}
          data-question-id={question.id ?? 0}
        >
          <button
            type="button"
            class="lesson-head"
            data-lesson-act="toggle"
            aria-expanded={open.value}
            onClick={toggle}
          >
            <span class="lesson-title">人工讲解</span>
            <span class="lesson-sub">
              {loaded.value && current ? `${count} 步 · ${totalChars.value} 字` : '步骤、讲稿与答案显示策略'}
              {dirty.value ? <span class="lesson-unsaved">未保存</span> : null}
              {invalidCount ? <span class="lesson-warn-count">{invalidCount} 条引用提醒</span> : null}
            </span>
            <span class="lesson-chev">{open.value ? '▾' : '▸'}</span>
          </button>

          {open.value
            ? (
              <fieldset class="lesson-body" disabled={saving.value}>
                <div class="lesson-toolbar">
                  <button type="button" class="primary sm" data-lesson-act="save" disabled={saving.value || !current} onClick={() => void save()}>
                    {saving.value ? '保存中…' : '保存讲解'}
                  </button>
                  <button type="button" class="ghost sm" data-lesson-act="add" disabled={!current || count >= LESSON_LIMITS.steps} onClick={addStep}>
                    ＋ 新增步骤
                  </button>
                  <button type="button" class="ghost sm" data-lesson-act="restore" disabled={!current} onClick={() => void restoreDefault()}>
                    恢复默认大纲
                  </button>
                  <button
                    type="button"
                    class={['ghost sm', previewOpen.value && 'on']}
                    data-lesson-act="preview"
                    disabled={!current}
                    onClick={() => { previewOpen.value = !previewOpen.value }}
                  >
                    {previewOpen.value ? '收起预览' : '播放预览'}
                  </button>
                  <span class="grow"></span>
                  <span class="mini-hint">独立保存，不随「发布到题库」提交</span>
                </div>

                {loadError.value
                  ? (
                    <div class={['lesson-notice', question.id ? 'error' : 'warn']} role="alert">
                      <span>{loadError.value}</span>
                      {question.id ? <button type="button" class="ghost sm" onClick={() => void load(true)}>重试</button> : null}
                    </div>
                  )
                  : null}
                {loading.value && !current ? <div class="lesson-notice">正在读取本题讲解脚本…</div> : null}

                {warnings.value.length
                  ? (
                    <div class="lesson-notice warn" data-lesson-warning="version" role="alert">
                      {warnings.value.map((line, i) => <div key={i}>{line}</div>)}
                    </div>
                  )
                  : null}

                {state.dirty
                  ? (
                    <div class="lesson-notice warn">
                      题目本身还有未发布的修改。讲解保存时以题库里当前题目为准；如果刚改过选项 / 答案，请先发布题目，再回来核对引用并保存讲解。
                    </div>
                  )
                  : null}

                {previewOpen.value && current
                  ? (
                    <section class="lesson-preview" data-lesson-preview aria-label="讲解播放预览（只读）">
                      <div class="lp-head">
                        <span class="lp-title">播放预览（只读）</span>
                        <div class="seg sm">
                          {LESSON_SCRIPT_MODES.map((mode) => (
                            <button
                              type="button"
                              class={['seg-btn', previewMode.value === mode && 'on']}
                              data-preview-mode={mode}
                              onClick={() => { previewMode.value = mode }}
                            >
                              讲稿：{PREVIEW_MODE_LABEL[mode]}
                            </button>
                          ))}
                        </div>
                        <div class="seg sm">
                          {LESSON_PREVIEW_LAYOUTS.map((layout) => (
                            <button
                              type="button"
                              class={['seg-btn', previewLayout.value === layout && 'on']}
                              data-preview-layout={layout}
                              onClick={() => { previewLayout.value = layout }}
                            >
                              {PREVIEW_LAYOUT_LABEL[layout]}
                            </button>
                          ))}
                        </div>
                        <span class={['lp-version', versionMatches.value ? 'ok' : 'warn']}>
                          {versionMatches.value ? '内容版本一致' : '题目内容已更新'}
                        </span>
                      </div>

                      <div class="lp-stage">
                        {previewLayout.value === 'original'
                          ? (
                            <div class="lp-list">
                              {previewSteps.value.map((step, index) => (
                                <button
                                  type="button"
                                  class={['lp-item', index === previewIndex.value && 'on']}
                                  data-preview-step={step.stepId}
                                  onClick={() => { previewIndex.value = index }}
                                >
                                  <span class="lp-no">{index + 1}</span>
                                  <span class="lp-type">{TYPE_LABEL[step.type]}</span>
                                  <span class="lp-body">
                                    <span class="lp-step-title">{step.title || step.stepId}</span>
                                    {step.text ? <span class="lp-step-text">{step.text}</span> : null}
                                    {lessonScriptText(step, previewMode.value)
                                      ? <span class="lp-step-script">{lessonScriptText(step, previewMode.value)}</span>
                                      : null}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )
                          : (
                            <div class={['lp-card', previewLayout.value === 'teleprompter' && 'teleprompter']}>
                              {currentPreviewStep.value
                                ? (
                                  <>
                                    <div class="lp-card-head">
                                      <span class="lp-type">{TYPE_LABEL[currentPreviewStep.value.type]}</span>
                                      <span class="lp-step-title">
                                        {currentPreviewStep.value.title || currentPreviewStep.value.stepId}
                                      </span>
                                    </div>
                                    {currentPreviewStep.value.showMaterial && q().material
                                      ? <div class="lp-material">{q().material}</div>
                                      : null}
                                    {currentPreviewStep.value.text
                                      ? <div class="lp-text">{currentPreviewStep.value.text}</div>
                                      : null}
                                    {currentPreviewStep.value.optionKey
                                      ? (
                                        <div class="lp-option">
                                          选项 {currentPreviewStep.value.optionKey}
                                          {lessonOptionText(q(), currentPreviewStep.value.optionKey)
                                            ? ` · ${lessonOptionText(q(), currentPreviewStep.value.optionKey)}`
                                            : ''}
                                        </div>
                                      )
                                      : null}
                                    {currentPreviewStep.value.showAnswer && q().answer
                                      ? <div class="lp-answer">答案：{q().answer}</div>
                                      : null}
                                    {lessonScriptText(currentPreviewStep.value, previewMode.value)
                                      ? (
                                        <div class="lp-script">
                                          {lessonScriptText(currentPreviewStep.value, previewMode.value)}
                                        </div>
                                      )
                                      : null}
                                  </>
                                )
                                : <div class="mini-hint">没有可见步骤。</div>}
                            </div>
                          )}
                      </div>

                      <div class="lp-foot">
                        <button type="button" class="ghost sm" disabled={previewIndex.value <= 0} onClick={() => movePreview(-1)}>上一步</button>
                        <span class="lp-count">
                          {previewSteps.value.length ? previewIndex.value + 1 : 0} / {previewSteps.value.length}
                        </span>
                        <button
                          type="button"
                          class="ghost sm"
                          disabled={previewIndex.value >= previewSteps.value.length - 1}
                          onClick={() => movePreview(1)}
                        >
                          下一步
                        </button>
                        <span class="mini-hint">预览不写入书签、进度或笔迹；隐藏步骤不出现。</span>
                      </div>
                    </section>
                  )
                  : null}

                {errors.value.length
                  ? (
                    <div class="lesson-notice error" data-lesson-errors role="alert">
                      <b>脚本校验未通过（未发送）：</b>
                      {errors.value.map((line, i) => <div key={i}>{line}</div>)}
                    </div>
                  )
                  : null}
                {saveMessage.value
                  ? <div class={['lesson-status', saveOk.value ? 'ok' : 'error']} role="status">{saveMessage.value}</div>
                  : null}

                {current
                  ? (
                    <>
                      <div class="lesson-jump">
                        <span>演示 {current.steps.filter(s => !s.hidden).length} / {current.steps.length} 步</span>
                        <button type="button" class="ghost sm" onClick={e => {
                          const list = (e.currentTarget as HTMLElement).parentElement?.nextElementSibling
                          const bad = list?.querySelector<HTMLElement>('.bad-reference select.ls-type')
                          if (!bad) { toast('未发现失效选项引用', 'ok'); return }
                          bad.scrollIntoView({ block: 'center' })
                          bad.focus()
                        }}>定位失效引用</button>
                      </div>
                      <ol class="lesson-steps">
                        {current.steps.map((step, index) => {
                          const invalidOption = serverInvalidOptions.value.includes(step.stepId) ||
                            (!state.dirty && !!step.optionKey && optionKeys.value.length > 0 &&
                              !optionKeys.value.includes(step.optionKey))
                          return (
                            <li
                              class={['lesson-step', step.hidden && 'hidden', invalidOption && 'bad-reference']}
                              data-lesson-step={step.stepId}
                              data-step-index={index}
                            >
                              <div class="ls-head">
                                <span class="ls-no">{index + 1}</span>
                                <select
                                  class="field small ls-type"
                                  aria-label={`第 ${index + 1} 步类型`}
                                  value={step.type}
                                  onChange={(e) => updateStep(index, { type: (e.target as HTMLSelectElement).value as LessonStepType })}
                                >
                                  {LESSON_STEP_TYPES.map(type => <option value={type}>{TYPE_LABEL[type]} · {type}</option>)}
                                </select>
                                <input
                                  class="field ls-title"
                                  value={step.title ?? ''}
                                  placeholder="步骤标题，如：排除 B 项 / 计算增长量"
                                  aria-label={`第 ${index + 1} 步标题`}
                                  onInput={onText(index, 'title')}
                                />
                                <div class="ls-actions">
                                  <button type="button" title="上移" aria-label={`第 ${index + 1} 步上移`} disabled={index === 0} onClick={() => moveStep(index, -1)}><StageAction name="up" label="上移"/></button>
                                  <button type="button" title="下移" aria-label={`第 ${index + 1} 步下移`} disabled={index === current.steps.length - 1} onClick={() => moveStep(index, 1)}><StageAction name="down" label="下移"/></button>
                                  <button type="button" title="复制本步（生成新 stepId）" aria-label="复制本步" onClick={() => copyStep(index)}><StageAction name="copy" label="复制"/></button>
                                  <button type="button" title={step.hidden ? '显示本步' : '隐藏本步'} aria-label={step.hidden ? '显示本步' : '隐藏本步'} onClick={() => updateStep(index, { hidden: !step.hidden })}>
                                    <StageAction name={step.hidden ? 'eye' : 'eye-off'} label={step.hidden ? '显示' : '隐藏'}/>
                                  </button>
                                  <button type="button" class="danger" title="删除本步" aria-label="删除本步" onClick={() => void removeStep(index)}>删除</button>
                                </div>
                              </div>

                              <div class="ls-grid">
                                <div class="ls-field ls-text">
                                  <span>正文 / 引用说明</span>
                                  <QTextField
                                    modelValue={step.text ?? ''}
                                    profile="block"
                                    rows={3}
                                    placeholder="本步展示的条件、选项说明、答案解释或补充内容；不会改写题目原文"
                                    ariaLabel={`第 ${index + 1} 步正文`}
                                    onUpdate:modelValue={(value: string) => updateStep(index, { text: value })}
                                  />
                                </div>
                                <div class="ls-field ls-script">
                                  <span>人工讲稿</span>
                                  <QTextField
                                    modelValue={step.script ?? ''}
                                    profile="reference"
                                    rows={3}
                                    ariaLabel={`第 ${index + 1} 步讲稿`}
                                    onUpdate:modelValue={(value: string) => updateStep(index, { script: value })}
                                  />
                                </div>
                              </div>

                              <div class="ls-foot">
                                <label class="ls-option">
                                  <span>optionKey</span>
                                  <select
                                    class={['field small', invalidOption && 'bad-json']}
                                    value={step.optionKey ?? ''}
                                    aria-label={`第 ${index + 1} 步 optionKey`}
                                    onChange={(e) => updateStep(index, { optionKey: (e.target as HTMLSelectElement).value })}
                                  >
                                    <option value="">{optionKeys.value.length ? '（不引用选项）' : '本题没有选项'}</option>
                                    {optionKeys.value.map((key) => <option value={key}>{key}</option>)}
                                    {step.optionKey && !optionKeys.value.includes(step.optionKey)
                                      ? <option value={step.optionKey}>{step.optionKey}（已失效）</option>
                                      : null}
                                  </select>
                                </label>
                                <label class="lesson-check">
                                  <input type="checkbox" checked={!!step.showAnswer} onChange={onBoolean(index, 'showAnswer')} />
                                  <span>显示答案</span>
                                </label>
                                <label class="lesson-check">
                                  <input type="checkbox" checked={!!step.showMaterial} onChange={onBoolean(index, 'showMaterial')} />
                                  <span>显示材料</span>
                                </label>
                                <label class="lesson-check">
                                  <input type="checkbox" checked={!!step.isKeyPoint} onChange={onBoolean(index, 'isKeyPoint')} />
                                  <span>脚本重点</span>
                                </label>
                                <label class="lesson-check">
                                  <input type="checkbox" checked={!!step.hidden} onChange={onBoolean(index, 'hidden')} />
                                  <span>隐藏本步</span>
                                </label>
                                <span class="ls-id" title="稳定 stepId；个人书签和笔迹按它关联">{step.stepId}</span>
                              </div>
                              {invalidOption
                                ? <div class="ls-invalid">选项 {step.optionKey} 已不存在：请改选有效选项或清空引用。</div>
                                : null}
                            </li>
                          )
                        })}
                      </ol>
                      <div class="lesson-footer">
                        <button type="button" class="ghost sm" data-lesson-act="add-bottom" onClick={addStep}>＋ 在末尾新增步骤</button>
                        <span class="mini-hint">
                          标题 + 正文 + 讲稿合计 {totalChars.value} / {LESSON_LIMITS.scriptChars} 字；
                          仅保存共用 script，不发送 bookmarks/currentStep/viewedStepIds/strokes。
                        </span>
                      </div>
                    </>
                  )
                  : null}
              </fieldset>
            )
            : null}
        </section>
      )
    }
  },
})
