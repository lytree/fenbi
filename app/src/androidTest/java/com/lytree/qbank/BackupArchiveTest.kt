package com.lytree.qbank

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.backup.BackupArchive
import com.lytree.qbank.data.db.QBankDb
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * 备份包的打包 / 解包回归。
 *
 * 只测「生成 → 解开 → 校验」这一段，**不动真实数据库**：
 * [BackupArchive.create] 是只读的（先 wal_checkpoint 再读文件），
 * 真正会覆盖数据的 [BackupArchive.install] 不在测试范围里——那条路径一跑就把测试机上
 * 的试卷换掉了，不适合放进自动化测试。
 */
@RunWith(AndroidJUnit4::class)
class BackupArchiveTest {

    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val workDir = File(ctx.cacheDir, "backup-archive-test")

    @Test
    fun package_round_trips() {
        workDir.deleteRecursively()
        workDir.mkdirs()
        val zip = File(workDir, "round-trip.zip")

        val manifest = BackupArchive.create(ctx, zip) { _, _ -> }

        assertTrue("备份包应该写出来了", zip.isFile && zip.length() > 0)
        assertTrue("库文件应该有内容", manifest.dbBytes > 0)
        assertEquals("库版本要对得上", QBankDb.DB_VERSION, manifest.dbVersion)

        val opened = BackupArchive.open(zip, File(workDir, "out"))
        assertEquals("MD5 校验值要一致", manifest.dbMd5, opened.manifest.dbMd5)
        assertEquals("解出来的库要和记录的一致", manifest.dbBytes, opened.dbFile.length())
        assertTrue("库文件要解出来", opened.dbFile.length() > 0)
        assertTrue("manifest 的创建时间要有", opened.manifest.createdAt > 0)
    }

    @Test
    fun pkg_images_land_where_install_reads_them() {
        workDir.deleteRecursively()
        workDir.mkdirs()
        val zip = File(workDir, "pkg-only.zip")
        ZipOutputStream(zip.outputStream()).use { z ->
            z.putNextEntry(ZipEntry("manifest.json"))
            z.write("""{"app":"qbank","schema":2,"dbBytes":16}""".toByteArray())
            z.closeEntry()
            z.putNextEntry(ZipEntry("qbank.db"))
            z.write(ByteArray(16))
            z.closeEntry()
            z.putNextEntry(ZipEntry("pkg/unit-pack/images/pic-1.png"))
            z.write(byteArrayOf(1, 2, 3, 4))
            z.closeEntry()
            z.putNextEntry(ZipEntry("editor/7/pic-2.png"))
            z.write(byteArrayOf(5, 6, 7, 8))
            z.closeEntry()
        }

        val opened = BackupArchive.open(zip, File(workDir, "pkg-out"))

        // 解包落在 `<前缀去掉斜杠>/…`，install 读的就是这个目录：
        // 0.5.12 在这里把目录名写成了源目录名 qbank_pkg，配图永远对不上，恢复后图片全丢。
        assertTrue("材料配图要落在 pkgDir 下", File(opened.pkgDir, "unit-pack/images/pic-1.png").isFile)
        assertTrue("编辑器题图要落在 editorImageDir 下", File(opened.editorImageDir, "7/pic-2.png").isFile)
    }

    @Test
    fun both_image_dirs_are_packed() {
        workDir.deleteRecursively()
        workDir.mkdirs()
        val tag = "unit-test-${System.nanoTime()}"
        val pkgImg = File(ctx.filesDir, "${BackupArchive.PKG_DIR}/$tag/images/pic-a.png")
        val editorImg = File(ctx.filesDir, "${BackupArchive.EDITOR_IMAGE_DIR}/$tag/pic-b.png")

        try {
            pkgImg.parentFile?.mkdirs()
            pkgImg.writeBytes(byteArrayOf(9, 9, 9))
            editorImg.parentFile?.mkdirs()
            editorImg.writeBytes(byteArrayOf(8, 8, 8))

            val zip = File(workDir, "both.zip")
            val manifest = BackupArchive.create(ctx, zip) { _, _ -> }
            // 测试机上可能还留着别的图（导入用例、真机使用），所以只断言「至少收进来这两张」
            assertTrue("配图张数要算上两处目录", manifest.imageCount >= 2)
            assertTrue("编辑器题图要单独记一份", manifest.editorImageCount >= 1)
            assertTrue("有图就要标出来", manifest.hasImages)

            val opened = BackupArchive.open(zip, File(workDir, "both-out"))
            assertTrue("解包后 manifest 字段要还原", opened.manifest.editorImageCount >= 1)
            assertTrue("材料配图要解到 install 读的位置", File(opened.pkgDir, "$tag/images/pic-a.png").isFile)
            assertTrue("编辑器题图要解到 install 读的位置", File(opened.editorImageDir, "$tag/pic-b.png").isFile)
        } finally {
            File(ctx.filesDir, "${BackupArchive.PKG_DIR}/$tag").deleteRecursively()
            File(ctx.filesDir, "${BackupArchive.EDITOR_IMAGE_DIR}/$tag").deleteRecursively()
        }
    }

    @Test
    fun junk_zip_is_rejected() {
        workDir.mkdirs()
        val bad = File(workDir, "junk.zip")
        ZipOutputStream(bad.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("readme.txt"))
            zip.write("not a backup".toByteArray())
            zip.closeEntry()
        }

        val error = runCatching { BackupArchive.open(bad, File(workDir, "junk-out")) }
            .exceptionOrNull()
        assertTrue("缺 manifest 的包必须拒绝", error is BackupArchive.BackupException)
    }

    @Test
    fun foreign_manifest_is_rejected() {
        workDir.mkdirs()
        val bad = File(workDir, "foreign.zip")
        ZipOutputStream(bad.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write("""{"app":"someone-else","schema":1}""".toByteArray())
            zip.closeEntry()
            zip.putNextEntry(ZipEntry("qbank.db"))
            zip.write(ByteArray(16))
            zip.closeEntry()
        }

        val error = runCatching { BackupArchive.open(bad, File(workDir, "foreign-out")) }
            .exceptionOrNull()
        assertTrue("别的 App 的包必须拒绝", error is BackupArchive.BackupException)
    }

    @Test
    fun older_backup_with_db_version_11_is_accepted() {
        workDir.mkdirs()
        val zip = File(workDir, "v11.zip")
        ZipOutputStream(zip.outputStream()).use { z ->
            z.putNextEntry(ZipEntry("manifest.json"))
            z.write("""{"app":"qbank","schema":1,"dbVersion":11}""".toByteArray())
            z.closeEntry()
            z.putNextEntry(ZipEntry("qbank.db"))
            z.write(ByteArray(16))
            z.closeEntry()
        }

        val opened = BackupArchive.open(zip, File(workDir, "v11-out"))
        assertEquals("改动前的 v11 备份要继续允许恢复", 11, opened.manifest.dbVersion)
    }

    @Test
    fun backup_from_newer_db_version_is_rejected() {
        workDir.mkdirs()
        val zip = File(workDir, "newer.zip")
        ZipOutputStream(zip.outputStream()).use { z ->
            z.putNextEntry(ZipEntry("manifest.json"))
            z.write(
                """{"app":"qbank","schema":1,"dbVersion":${QBankDb.DB_VERSION + 1}}""".toByteArray()
            )
            z.closeEntry()
            z.putNextEntry(ZipEntry("qbank.db"))
            z.write(ByteArray(16))
            z.closeEntry()
        }

        val error = runCatching { BackupArchive.open(zip, File(workDir, "newer-out")) }
            .exceptionOrNull()
        assertTrue("比当前库更新的备份必须拒绝，避免降级恢复静默读丢", error is BackupArchive.BackupException)
        assertTrue("提示里要说清是版本问题", error?.message?.contains("更新") == true)
    }
}
