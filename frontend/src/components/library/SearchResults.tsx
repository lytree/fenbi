import { useActionMenu } from '../common/action-menu'
import { defineComponent } from 'vue'
import { openSearchHit, runSearch, searchUi, state } from '../../store'

function highlight(stem: string, keyword: string) {
  const kw = keyword.trim()
  if (!kw) return [stem]
  const index = stem.toLowerCase().indexOf(kw.toLowerCase())
  if (index < 0) return [stem]
  return [stem.slice(0, index), kw, stem.slice(index + kw.length)]
}

/**
 * 全库 / 本组检索结果。
 *
 * 结果由手机端 SQL 检索返回（不是把全库拉下来再过滤）；
 * 点「打开」会切到对应组 / 卷、关掉检索结果并滚动到那道题。
 */
export default defineComponent({
  name: 'SearchResults',
  setup() {
    const menu = useActionMenu()
    return () => {
      const result = searchUi.result
      const keyword = state.query.trim()
      return (
        <div class="search-results" data-search-results>
          {menu.render()}
          <div class="sr-head">
            <b>{searchUi.scope === 'all' ? '全库检索' : '本组检索'}</b>
            <span class="mini-hint">题干 / 材料 / 解析 / 选项 / 知识点</span>
            <span class="sr-total">
              {searchUi.loading ? '检索中…' : result ? `共 ${result.total} 题` : ''}
            </span>
            <span class="grow"></span>
            <select
              class="select"
              title="按题型筛"
              value={searchUi.type}
              onChange={(e) => {
                searchUi.type = (e.target as HTMLSelectElement).value
                void runSearch()
              }}
            >
              <option value="all">全部题型</option>
              <option value="single">单选</option>
              <option value="multi">多选</option>
              <option value="uncertain">不定项</option>
              <option value="truefalse">判断</option>
              <option value="fill">填空</option>
              <option value="subjective">主观</option>
              <option value="match">配对</option>
              <option value="order">排序</option>
            </select>
            <select
              class="select"
              title="只看缺失字段"
              value={searchUi.missing}
              onChange={(e) => {
                searchUi.missing = (e.target as HTMLSelectElement).value
                void runSearch()
              }}
            >
              <option value="all">不限完整度</option>
              <option value="answer">只看缺答案</option>
              <option value="analysis">只看缺解析</option>
              <option value="knowledge">只看缺知识点</option>
            </select>
            <label class="spec-check">
              <input
                type="checkbox"
                checked={searchUi.includeDisabled}
                onChange={(e) => {
                  searchUi.includeDisabled = (e.target as HTMLInputElement).checked
                  void runSearch()
                }}
              />
              <span>含已禁用</span>
            </label>
            <button class="ghost sm" onClick={() => void runSearch()}>刷新</button>
          </div>

          {searchUi.error
            ? <div class="lesson-notice error" role="alert">{searchUi.error}</div>
            : null}

          {searchUi.loading && !result
            ? <div class="sr-empty">检索中…</div>
            : null}

          {!searchUi.loading && result && result.hits.length === 0
            ? (
              <div class="sr-empty">
                {keyword ? `没有找到包含「${keyword}」的题目。` : '没有符合筛选条件的题目。'}
              </div>
            )
            : null}

          {result && result.hits.length
            ? (
              <div class="sr-list">
                {result.hits.map((hit) => {
                  const [before, match, after] = highlight(hit.stem, keyword)
                  return (
                    <article class="sr-hit" key={hit.uid} onContextmenu={e => menu.open(e, [
                      {label:'打开题目', run:() => openSearchHit(hit)},
                    ])}>
                      <div class="sr-hit-main">
                        <div class="sr-hit-meta">
                          <span class="sr-type">{hit.type}</span>
                          <span class="sr-from" title={`组：${hit.setTitle}`}>
                            {hit.setTitle || '未命名组'} · {hit.paperName || '未命名卷'} · 第 {hit.position + 1} 题
                          </span>
                          {!hit.hasAnswer ? <span class="sr-badge bad">缺答案</span> : null}
                          {!hit.hasAnalysis ? <span class="sr-badge warn">缺解析</span> : null}
                          {hit.disabled ? <span class="sr-badge">已禁用</span> : null}
                        </div>
                        <div class="sr-stem">
                          {before}
                          {match ? <mark>{match}</mark> : null}
                          {after}
                        </div>
                        {hit.subject ? <div class="sr-subject">{hit.subject}</div> : null}
                      </div>
                      <button class="ghost sm" onClick={() => void openSearchHit(hit)}>打开</button>
                    </article>
                  )
                })}
              </div>
            )
            : null}

          {!result && !searchUi.loading && !searchUi.error
            ? <div class="sr-empty">输入关键词或直接选筛选项开始检索。</div>
            : null}

          <div class="sr-scope-tip mini-hint">
            范围：{searchUi.scope === 'all' ? '全库' : '本组'}；当前组 {state.paper?.name ?? '未打开'}。
            结果只读，点「打开」切回卷内编辑。
          </div>
        </div>
      )
    }
  },
})
