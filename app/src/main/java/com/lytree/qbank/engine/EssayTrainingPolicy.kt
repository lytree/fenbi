package com.lytree.qbank.engine

/** 第五阶段 P0 共用判定。尚未开放生产申论会话入口。 */
object EssayTrainingPolicy {
    const val SCHEMA_VERSION = 1
    const val PRACTICE = "practice"
    const val SIMULATION = "simulation"

    private fun isSpace(cp: Int): Boolean =
        cp in 9..13 || cp == 32 || cp == 0x85 || cp == 0xa0 ||
            cp == 0x1680 || cp in 0x2000..0x200a || cp == 0x2028 || cp == 0x2029 ||
            cp == 0x202f || cp == 0x205f || cp == 0x3000

    fun countWords(value: String): Int {
        var count = 0
        var index = 0
        while (index < value.length) {
            val cp = Character.codePointAt(value, index)
            if (!isSpace(cp)) count++
            index += Character.charCount(cp)
        }
        return count
    }

    // now 和 deadline 必须来自后端时间参考，客户端不能以本地保存代替成功收件。
    fun canReceive(mode: String, submitted: Boolean, now: Long, deadline: Long): Boolean =
        !submitted && (mode == PRACTICE || (mode == SIMULATION && deadline > 0 && now < deadline))

    fun canUseStudyTools(mode: String, submitted: Boolean): Boolean =
        mode == PRACTICE || (mode == SIMULATION && submitted)

    fun canGrade(submitted: Boolean, text: String?, frozenPageCount: Int): Boolean =
        submitted && (countWords(text.orEmpty()) > 0 || frozenPageCount > 0)

    fun defaultGradeMaterials(kind: String, all: List<String>, linked: List<String>): List<String> =
        if (kind == "analysis" || kind == "essay") all.toList() else linked.toList()
}
