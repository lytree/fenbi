package com.lytree.qbank.data.export

import android.content.ContentResolver
import android.net.Uri

/** SAF 输出流写入；调用方负责在 IO 线程执行。 */
object AttemptPackageSaver {
    fun write(contentResolver: ContentResolver, uri: Uri, text: String): Result<Unit> =
        runCatching {
            contentResolver.openOutputStream(uri, "wt")?.use { out ->
                out.write(text.toByteArray(Charsets.UTF_8))
                out.flush()
            } ?: error("无法打开目标文件")
        }
}
