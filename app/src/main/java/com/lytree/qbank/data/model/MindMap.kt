package com.lytree.qbank.data.model

/**
 * 思维导图的一个节点：一句话 + 它下面挂的要点。
 *
 * 树是原书导图连线的还原：中心主题（一页常有两三个，如「五中全会 3」「五中全会 4」）
 * 挂一级分支，分支再往下挂要点，最深见过 7 层。层级只由父子关系表达——
 * 原来的扁平 outline 带 level 字段，深层一多就分不清「缩进到哪一级」了，
 * 现在渲染按递归深度缩进，谁是谁的子节点一目了然。
 */
data class MindMapNode(val text: String, val children: List<MindMapNode>) {

    val hasChildren: Boolean get() = children.isNotEmpty()

    /** 自己 + 全部后代，用于「共 N 条」这种计数 */
    val size: Int get() = 1 + children.sumOf { it.size }
}
