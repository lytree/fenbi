package com.lytree.qbank.ui.recite

import com.lytree.qbank.ui.widget.FbTitleBar

/** 专项训练的二级页面。 */
enum class ReciteSection { WORKSPACE, WORDS, CALC }

/**
 * 专项训练里的内容页。
 *
 * 标题栏由宿主 [ReciteHubFragment] 统一持有：切页时宿主先清空动作，再把标题栏交给当前页，
 * 内容页只负责按自己的状态挂标题与右侧动作，不再各自持有 FbTitleBar。
 */
interface RecitePage {
    fun bindTitleBar(bar: FbTitleBar)
}
