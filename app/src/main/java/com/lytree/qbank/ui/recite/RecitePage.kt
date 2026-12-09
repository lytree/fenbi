package com.lytree.qbank.ui.recite

import com.lytree.qbank.ui.FbTitleBar

/** 背诵工作台的一级段位。 */
enum class ReciteSection { WORDS, POLITICS, COMMON }

/** 政治段位里的二级页：大纲 / 导图。 */
enum class PoliticsPage { OUTLINE, MINDMAP }

/**
 * 背诵工作台里的内容页。
 *
 * 标题栏由宿主 [ReciteHubFragment] 统一持有：切页时宿主先清空动作，再把标题栏交给当前页，
 * 内容页只负责按自己的状态挂标题与右侧动作，不再各自持有 FbTitleBar。
 */
interface RecitePage {
    fun bindTitleBar(bar: FbTitleBar)
}

/** 内容页请求宿主换段位 / 开聚焦页。 */
interface ReciteHost {
    fun selectSection(section: ReciteSection)

    fun showPoliticsPage(page: PoliticsPage)

    fun openDrill(anchorId: String)

    fun closeDrill()
}
