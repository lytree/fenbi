package com.lytree.qbank.ui.exam

import com.lytree.qbank.data.model.Question
import java.security.MessageDigest

/** Local presentation state only; no text, material or scoring content is persisted. */
internal data class WritingReadingState(
    val expanded: Boolean = false,
    val selectionStart: Int = -1,
    val selectionEnd: Int = -1,
    val materialY: Int = 0,
    val writingY: Int = 0,
    val textFingerprint: String = "",
) {
    fun selection(text: String): Pair<Int, Int> {
        if (textFingerprint != textFingerprint(text) || selectionStart < 0 || selectionEnd < 0)
            return text.length to text.length
        val start = selectionStart.coerceIn(0, text.length)
        val end = selectionEnd.coerceIn(0, text.length)
        return minOf(start, end) to maxOf(start, end)
    }

    fun encode() = listOf(if (expanded) "1" else "0", selectionStart, selectionEnd, materialY, writingY, textFingerprint).joinToString(":")

    companion object {
        fun decode(value: String?): WritingReadingState? {
            val fields = value?.split(':') ?: return null
            if (fields.size != 6 || fields[0] !in listOf("0", "1")) return null
            return WritingReadingState(
                fields[0] == "1", fields[1].toIntOrNull() ?: return null,
                fields[2].toIntOrNull() ?: return null, fields[3].toIntOrNull()?.coerceAtLeast(0) ?: return null,
                fields[4].toIntOrNull()?.coerceAtLeast(0) ?: return null, fields[5],
            )
        }

        fun supports(profile: String, subject: String): Boolean =
            profile.equals("CHINESE", ignoreCase = true) || subject.contains("语文")

        fun selectQuestion(frozen: List<Question>, id: Long, fallback: () -> Question?): Question? =
            if (frozen.isEmpty()) fallback() else frozen.singleOrNull { it.id == id }

        fun key(record: Long, paper: Long, scope: String, question: Question): String =
            digest(listOf(record.toString(), paper.toString(), scope, question.id.toString(),
                question.gid, question.stem, question.material, question.responseJson))

        fun textFingerprint(text: String): String = digest(listOf(text))

        private fun digest(parts: List<String>): String {
            val md = MessageDigest.getInstance("SHA-256")
            for (part in parts) {
                val bytes = part.toByteArray(Charsets.UTF_8)
                md.update(bytes.size.toString().toByteArray(Charsets.US_ASCII))
                md.update(0.toByte())
                md.update(bytes)
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
