import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api } from '../../shared/api/api'
import {
  closeTool, imagePicker, currentSetId, deleteResource, loadResources, migrateImages, state, toast, uploadImage,
} from '../../store'
import { loadServerSession, normalizeMediaPath } from '../../shared/api/server-api'
import type { Question } from '../../types'

/** 题目里的图片引用（与手机端 IMAGE_REF 同一口径，排除绝对路径里的 images/） */
const IMAGE_REF = /(?<![\w./\\-])(?:\.\/)?images\/([^)\s"'<>]+)/g
/** 兼容旧题里的完整服务器地址。 */
const MD_IMAGE = /!\[[^\]]*\]\(\s*([^)\n]+?)\s*\)/g

function refsOf(q: Question): string[] {
  const blob = [q.material, q.stem, q.answer, q.analysis, ...q.options.map((o) => o.text)].join('\n')
  const out: string[] = []
  let m: RegExpExecArray | null
  IMAGE_REF.lastIndex = 0
  while ((m = IMAGE_REF.exec(blob))) out.push(`images/${m[1]}`)
  MD_IMAGE.lastIndex = 0
  while ((m = MD_IMAGE.exec(blob))) {
    const src = m[1].trim()
    if (/^https?:\/\//i.test(src) || src.startsWith('/v1/files/')) out.push(normalizeMediaPath(src))
  }
  return out
}

function humanSize(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

/**
 * 资源面板：这一组试卷的图片都按组编号存在 `images/<组编号>/` 下。
 *
 * 面板关心三件事——哪些图在用（引用次数）、哪些没人用了、哪些引用找不到文件。
 * 上传 / 换图 / 删图都直接落到手机上，题目里的相对路径不用手写。
 */
export default defineComponent({
  name: 'ResourcePane',
  setup() {
    const search = ref('')
    const pendingReplace = ref<string | null>(null)
    const fileInput = ref<HTMLInputElement | null>(null)
    const serverMode = !!loadServerSession()

    const counts = computed(() => {
      const map = new Map<string, number>()
      for (const s of state.paper?.sheets ?? []) {
        for (const q of s.questions) {
          for (const p of refsOf(q)) map.set(p, (map.get(p) ?? 0) + 1)
        }
      }
      return map
    })

    const files = computed(() =>
      state.resources
        .filter(f => f.name.toLowerCase().includes(search.value.trim().toLowerCase()))
        .map((f) => ({ ...f, refs: counts.value.get(f.path) ?? 0 }))
        // 没用上的排后面，方便一眼看到能清的
        .sort((a, b) => Number(a.refs > 0) === Number(b.refs > 0)
          ? a.name.localeCompare(b.name, 'zh')
          : Number(b.refs > 0) - Number(a.refs > 0)),
    )

    const missing = computed(() => {
      const known = new Set(state.resources.map((f) => f.path))
      return [...counts.value.entries()]
        .filter(([p]) => !known.has(p))
        .map(([path, refs]) => ({ path, refs }))
    })

    const unpublished = computed(() => !!state.paper && state.paper.id <= 0)

    function onPaste(event: ClipboardEvent) {
      if (event.defaultPrevented || !loadServerSession()) return
      const data = event.clipboardData
      const file = Array.from(data?.files ?? []).find(f => f.type.startsWith('image/'))
        ?? Array.from(data?.items ?? []).find(i => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile()
      if (!file) return
      event.preventDefault()
      // 打开图库时焦点可能还留在题干，避免同一张图又被插入题目。
      event.stopPropagation()
      search.value = ''
      void uploadImage(file)
    }

    onMounted(() => {
      void loadResources()
      if (serverMode) document.addEventListener('paste', onPaste, true)
    })
    onBeforeUnmount(() => document.removeEventListener('paste', onPaste, true))
    // 换组（整个 paper 对象换掉）或新组发布拿到编号后，资源目录跟着变
    watch([() => state.paper, () => state.paper?.id], () => { void loadResources() })

    const pick = (replacePath?: string) => {
      pendingReplace.value = replacePath ?? null
      const el = fileInput.value
      if (!el) return
      el.value = ''
      el.click()
    }

    const onFile = async (e: Event) => {
      const input = e.target as HTMLInputElement
      const file = input.files?.[0]
      const replace = pendingReplace.value
      pendingReplace.value = null
      if (!file) return
      await uploadImage(file, replace ?? undefined)
    }

    const copyPath = async (path: string) => {
      try {
        await navigator.clipboard.writeText(path)
        toast(`已复制：${path}`, 'ok')
      } catch {
        toast(`路径：${path}`, '')
      }
    }

    return () => {
      if (!state.paper && !serverMode) return <div class="pv-empty">还没有打开任何一组</div>

      return (
        <div class="ppane res-pane">
          <div class="res-tip">
            <span>
              {serverMode
                ? '账号图片库 · Ctrl+V 粘贴上传图片 · 引用次数仅统计当前打开的试卷组'
                : unpublished.value
                  ? '这一组还没发布，图片先存在临时目录，发布后自动归入本组编号的文件夹'
                  : `本组图片目录：images/${currentSetId()}`}
            </span>
            <button class="link-btn" onClick={() => loadResources()}>刷新</button>
          </div>

          <div class="res-actions">
            <input class="field" type="search" aria-label="搜索图片" placeholder="搜索图片名称"
              value={search.value} onInput={e => { search.value = (e.target as HTMLInputElement).value }} />
            <button class="primary sm" onClick={() => pick()}>＋ 上传图片</button>
            {!serverMode
              ? (
                <button
                  class="ghost sm"
                  disabled={unpublished.value}
                  title="把老的散图复制进本组目录，并改写题库里的图片路径"
                  onClick={() => migrateImages()}
                >
                  整理图片
                </button>
              )
              : null}
            <span class="res-total">
              共 {state.resources.length} 张 · 引用 {[...counts.value.values()].reduce((a, b) => a + b, 0)} 次
            </span>
          </div>

          <input ref={fileInput} class="res-file" type="file" accept="image/*" onChange={onFile} />

          {state.resourceLoading ? <div class="pv-empty">读取中…</div> : null}

          {!state.resourceLoading && !files.value.length
            ? (
              <div class="pv-empty">
                {search.value ? '没有匹配的图片' : '还没有图片'}
                <br />
                题干 / 选项旁的「图」按钮，或上面的「上传图片」都能
                {serverMode ? '上传到中心服务端' : '存进手机'}
              </div>
            )
            : null}

          {files.value.map((f) => (
            <div key={f.path} class="res-item">
              <img
                key={`${f.path}-${f.mtime}`}
                class="res-thumb"
                src={api.imgUrl(f.path)}
                alt=""
                loading="lazy"
              />
              <div class="res-main">
                <div class="res-name" title={f.path}>{f.name}</div>
                <div class="res-meta">
                  {humanSize(f.size)}
                  <span class={['res-badge', f.refs ? 'used' : 'unused']}>
                    {f.refs ? `引用 ${f.refs} 次` : '未引用'}
                  </span>
                </div>
              </div>
              <div class="res-ops">
                {imagePicker.insert ? (
                  <button class="primary sm" onClick={() => {
                    const insert = imagePicker.insert
                    closeTool()
                    insert?.(f.path)
                  }}>插入</button>
                ) : (
                  <>
                    <button class="ghost sm" title="复制图片路径" onClick={() => copyPath(f.path)}>复制</button>
                    <button class="ghost sm" disabled={!state.paper} title={serverMode ? "替换当前组内的引用，发布后生效" : "换图并保留引用路径"} onClick={() => pick(f.path)}>换图</button>
                    <button class="ghost sm danger" onClick={() => deleteResource(f)}>删</button>
                  </>
                )}
              </div>
            </div>
          ))}

          {missing.value.length
            ? (
              <div class="res-missing">
                <div class="res-missing-title">引用找不到文件（{missing.value.length}）</div>
                {missing.value.map((m) => (
                  <div key={m.path} class="res-missing-row">
                    <code>{m.path}</code>
                    <span>引用 {m.refs} 次</span>
                  </div>
                ))}
              </div>
            )
            : null}
        </div>
      )
    }
  },
})
