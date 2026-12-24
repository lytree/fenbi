import { computed, defineComponent, onMounted, ref, shallowRef, type PropType } from 'vue'
import * as XLSX from 'xlsx'
import { columns, readEntries, type Target } from '../../features/workspace/workspace-import'
import { kinds, type Entry } from '../../features/workspace/workspaces'

export default defineComponent({
  props: {
    target: {type:Object as PropType<Target>, required:true},
    paste: Boolean,
    append: {type:Function as PropType<(rows:Entry[]) => boolean>, required:true},
  },
  emits:['close'],
  setup(props, {emit}) {
    const target = props.target
    const kind = target.space.kind
    const headers = Object.values(columns(kind))
    const dialog = ref<HTMLDialogElement>()
    const directory = ref(target.directory || target.folders[0].id)
    const text = ref('')
    const source = shallowRef<string | ArrayBuffer>()
    const error = ref('')
    const reading = ref(false)
    onMounted(() => dialog.value?.showModal())
    const result = computed(() => {
      if (!source.value) return {rows:[], errors:[]}
      try { return readEntries(source.value, {...target, directory:directory.value}) }
      catch { return {rows:[], errors:['读取失败，请检查文件格式或粘贴内容']} }
    })
    function template() {
      const book = XLSX.utils.book_new()
      const sheet = XLSX.utils.aoa_to_sheet([headers])
      sheet['!cols'] = headers.map(() => ({wch:24}))
      XLSX.utils.book_append_sheet(book,sheet,kinds[kind])
      XLSX.writeFile(book,kinds[kind] + '导入模板.xlsx')
    }
    async function read(file?:File) {
      source.value = undefined
      error.value = ''
      if (!file) return
      reading.value = true
      try { source.value = await file.arrayBuffer() }
      catch { error.value = '文件读取失败，请重新选择' }
      finally { reading.value = false }
    }
    return () => {
      const {rows, errors} = result.value
      return <dialog class="ws-import" ref={dialog} onClose={() => emit('close')} aria-label="导入背诵条目">
        <div class="ws-line"><h3>{target.space.name} · {props.paste ? '批量粘贴' : '导入文件'}</h3>
          <button onClick={template}>下载 Excel 模板</button></div>
        <label>默认分类<select v-model={directory.value}>{target.folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
        <p>首行填写表头，按行追加条目。同名条目也会新增。</p>
        <small>{headers.join(' · ')}</small>
        <small>分类和标签请使用已有名称，多个标签用逗号分隔。留空时使用默认分类和当前筛选标签。</small>
        {kind === 'pairs' && <small>多组配对请在左项、右项单元格内分别换行，一一对应。</small>}
        {(kind === 'map' || kind === 'outline') && <small>节点每行一条路径，用 &gt; 分层，例如 总论 &gt; 定义。</small>}
        {props.paste ? <>
          <textarea rows={6} aria-label="粘贴表格" placeholder="从 Excel 复制含表头的区域粘贴到这里" v-model={text.value}
            onInput={() => { source.value = undefined; error.value = '' }}/>
          <button disabled={!text.value.trim()} onClick={() => source.value = text.value}>预览导入</button>
        </> : <label>Excel（所有工作表）或 UTF-8 CSV、TSV<input type="file" accept=".xlsx,.csv,.tsv" aria-label="选择导入文件" disabled={reading.value}
          onChange={e => {
            const input = e.target as HTMLInputElement
            void read(input.files?.[0])
          }}/></label>}
        {reading.value && <p>读取中…</p>}
        {error.value && <p role="alert">{error.value}</p>}
        {!!errors.length && <div role="alert">请修正 {errors.length} 处问题后重新导入
          {errors.slice(0,10).map(message => <p>{message}</p>)}</div>}
        {!!rows.length && <div class="ws-tag-options">{rows.map(row => <div class="ws-line">
          <span>{row.title}</span><small>{target.folders.find(f => f.id === row.directoryId)?.name}
            {target.tags.filter(t => row.tags.includes(t.id)).map(t => ' #'+t.name).join('')}</small>
        </div>)}</div>}
        <div class="ws-line"><button onClick={() => dialog.value?.close()}>取消</button>
          <button class="accent" disabled={!rows.length || !!errors.length || reading.value} onClick={() => {
            if (props.append(rows)) dialog.value?.close()
            else error.value = '草稿保存失败，请检查本机可用空间后重试'
          }}>追加到本机草稿 · {rows.length} 条</button></div>
      </dialog>
    }
  },
})
