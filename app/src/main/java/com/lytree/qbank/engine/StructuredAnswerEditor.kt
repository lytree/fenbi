package com.lytree.qbank.engine

/**
 * 配对/排序的纯触屏编辑状态。
 *
 * 所有操作都有等价的按钮路径，不依赖拖拽、长按或悬停。
 * 每个实例只服务一道题；[undo] 恢复上一次成功变更。
 */
class StructuredAnswerEditor(
    private val type: Type,
    initialPairs: Map<String, String> = emptyMap(),
    initialOrder: List<String> = emptyList()
) {
    enum class Type { MATCH, ORDER }

    private val undoStack = ArrayDeque<Snapshot>()
    private var pairs: LinkedHashMap<String, String> = linkedMapOf()
    private var order: MutableList<String> = mutableListOf()

    init {
        if (type == Type.MATCH) pairs.putAll(initialPairs) else order.addAll(initialOrder.distinct())
    }

    data class Snapshot(
        val pairs: Map<String, String>,
        val order: List<String>
    )

    fun pairs(): Map<String, String> = pairs.toMap()
    fun order(): List<String> = order.toList()
    fun canUndo(): Boolean = undoStack.isNotEmpty()

    /** 点左项→点右项；同一 right 不能同时配给两个 left。重复点同一对则取消。 */
    fun assign(leftId: String, rightId: String): Boolean {
        require(type == Type.MATCH) { "只有配对题可以 assign" }
        if (leftId.isBlank() || rightId.isBlank()) return false
        if (pairs[leftId] == rightId) return removePair(leftId)
        checkpoint()
        // 一对一：把已被占用的 right 改配给当前 left，旧 left 自动解除。
        pairs.entries.firstOrNull { it.value == rightId && it.key != leftId }
            ?.let { pairs.remove(it.key) }
        pairs[leftId] = rightId
        return true
    }

    fun removePair(leftId: String): Boolean {
        require(type == Type.MATCH)
        if (!pairs.containsKey(leftId)) return false
        checkpoint()
        pairs.remove(leftId)
        return true
    }

    /** 把未加入序列的片段放到末尾；已存在时不重复添加。 */
    fun appendFragment(fragmentId: String): Boolean {
        require(type == Type.ORDER) { "只有排序题可以 appendFragment" }
        if (fragmentId.isBlank() || fragmentId in order) return false
        checkpoint()
        order.add(fragmentId)
        return true
    }

    fun removeFragment(fragmentId: String): Boolean {
        require(type == Type.ORDER)
        if (fragmentId !in order) return false
        checkpoint()
        order.remove(fragmentId)
        return true
    }

    fun move(index: Int, delta: Int): Boolean {
        require(type == Type.ORDER)
        val target = index + delta
        if (index !in order.indices || target !in order.indices) return false
        checkpoint()
        val value = order.removeAt(index)
        order.add(target, value)
        return true
    }

    fun clear(): Boolean {
        val changed = pairs.isNotEmpty() || order.isNotEmpty()
        if (!changed) return false
        checkpoint()
        pairs.clear()
        order.clear()
        return true
    }

    fun undo(): Boolean {
        val previous = undoStack.removeLastOrNull() ?: return false
        pairs = LinkedHashMap(previous.pairs)
        order = previous.order.toMutableList()
        return true
    }

    private fun checkpoint() {
        undoStack.addLast(Snapshot(pairs.toMap(), order.toList()))
        if (undoStack.size > 50) undoStack.removeFirst()
    }
}
