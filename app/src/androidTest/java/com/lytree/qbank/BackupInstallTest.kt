package com.lytree.qbank

import android.content.Context
import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.lytree.qbank.data.backup.BackupArchive
import com.lytree.qbank.data.db.QBankDb
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class BackupInstallTest {
    private val base = InstrumentationRegistry.getInstrumentation().targetContext
    private val dir = File(base.cacheDir, "backup-install-${System.nanoTime()}")

    private fun isolatedContext(): Context = object : ContextWrapper(base) {
        override fun getDatabasePath(name: String): File = File(dir, "databases/$name")
        override fun getFilesDir(): File = File(dir, "files")
        override fun getSharedPreferences(name: String, mode: Int): android.content.SharedPreferences =
            super.getSharedPreferences("${name}_${dir.name}", mode)
    }

    @After
    fun tearDown() {
        QBankDb.closeInstance()
        dir.deleteRecursively()
    }

    @Test
    fun old_v16_backup_installs_then_upgrades_with_lesson_tables() {
        val ctx = isolatedContext()
        val dbFile = ctx.getDatabasePath(BackupArchive.DB_ENTRY)
        dbFile.parentFile?.mkdirs()
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(dbFile, null).use { db ->
            createMinimalV16(db)
            db.execSQL("UPDATE papers SET name='旧备份卷' WHERE id=1")
            db.execSQL("PRAGMA user_version=16")
        }
        val zip = File(dir, "old.zip")
        writeZip(zip, dbFile, 16)
        val opened = BackupArchive.open(zip, File(dir, "opened"))
        BackupArchive.install(ctx, opened)
        QBankDb.closeInstance()
        val upgraded = QBankDb(ctx)
        try {
            assertTrue(upgraded.readableDatabase.rawQuery(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='lesson_scripts'", null
            ).use { it.moveToFirst() })
            assertEquals("旧备份卷", upgraded.getPaper(1)?.name)
            assertEquals(QBankDb.DB_VERSION, upgraded.readableDatabase.version)
        } finally {
            upgraded.close()
            QBankDb.closeInstance()
        }
    }

    @Test
    fun old_v11_zip_installs_and_preserves_record_answer_and_legacy_progress() {
        val ctx = isolatedContext()
        val dbFile = ctx.getDatabasePath(BackupArchive.DB_ENTRY)
        dbFile.parentFile?.mkdirs()
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(dbFile, null).use { db ->
            createMinimalV16(db)
            db.execSQL("INSERT INTO records(id,paper_id) VALUES(9,1)")
            db.execSQL(
                """CREATE TABLE exam_progress(
                    paper_id INTEGER PRIMARY KEY, answers TEXT, marked TEXT,
                    elapsed_sec INTEGER, updated_at INTEGER)"""
            )
            db.execSQL(
                "INSERT INTO exam_progress VALUES(1,'1,甲;乙;2,B,C','1',60,0)"
            )
            db.execSQL("PRAGMA user_version=11")
        }
        val zip = File(dir, "v11-real.zip")
        writeZip(zip, dbFile, 11)
        val opened = BackupArchive.open(zip, File(dir, "opened-v11"))
        assertEquals(11, opened.manifest.dbVersion)
        BackupArchive.install(ctx, opened)
        QBankDb.closeInstance()

        val upgraded = QBankDb(ctx)
        try {
            assertEquals(QBankDb.DB_VERSION, upgraded.readableDatabase.version)
            assertEquals("旧卷", upgraded.getPaper(1)?.name)
            upgraded.readableDatabase.rawQuery(
                "SELECT user_answer,earned,correct,self_earned FROM record_answers WHERE record_id=9 AND question_id=23",
                null
            ).use { c ->
                assertTrue("v11 已完成记录必须保留", c.moveToFirst())
                assertEquals("旧答案原文", c.getString(0))
                assertEquals(7.5, c.getDouble(1), 0.0001)
                assertEquals(1, c.getInt(2))
                assertTrue("旧记录不能被补写人工确认分", c.isNull(3))
            }
            upgraded.readableDatabase.rawQuery(
                "SELECT answers,marked,elapsed_sec FROM exam_progress WHERE paper_id=1 AND scope=''",
                null
            ).use { c ->
                assertTrue("旧 US 草稿应迁入整卷 scope", c.moveToFirst())
                assertEquals("1,甲;乙;2,B,C", c.getString(0))
                assertEquals("1", c.getString(1))
                assertEquals(60, c.getInt(2))
            }
        } finally {
            upgraded.close()
            QBankDb.closeInstance()
        }
    }

    @Test
    fun failed_database_copy_restores_original_database_and_pkg() {
        val ctx = isolatedContext()
        val dbFile = ctx.getDatabasePath(BackupArchive.DB_ENTRY)
        dbFile.parentFile?.mkdirs()
        val originalPkg = File(ctx.filesDir, BackupArchive.PKG_DIR).apply { mkdirs() }
        File(originalPkg, "old.txt").writeText("old-image")
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(dbFile, null).use { db ->
            db.execSQL("CREATE TABLE marker(value TEXT)")
            db.execSQL("INSERT INTO marker VALUES('original')")
            db.execSQL("PRAGMA user_version=18")
        }
        val zipDb = File(dir, "new.db")
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(zipDb, null).use { db ->
            db.execSQL("CREATE TABLE marker(value TEXT)")
            db.execSQL("INSERT INTO marker VALUES('replacement')")
            db.execSQL("PRAGMA user_version=18")
        }
        val zip = File(dir, "new.zip")
        writeZip(zip, zipDb, 18, listOf("pkg/new.txt" to "new-image"))
        val opened = BackupArchive.open(zip, File(dir, "opened-new"))

        var failed = false
        try {
            BackupArchive.install(
                context = ctx,
                opened = opened,
                copyDatabase = { _, _ -> throw java.io.IOException("injected disk full") }
            )
        } catch (_: BackupArchive.BackupException) {
            failed = true
        }
        assertTrue("应报告数据库写入失败并回滚", failed)
        assertTrue("旧库文件应恢复", dbFile.isFile)
        assertTrue("旧配图目录应恢复", File(originalPkg, "old.txt").isFile)
        assertFalse("新配图不应残留", File(originalPkg, "new.txt").exists())
        val restored = android.database.sqlite.SQLiteDatabase.openDatabase(
            dbFile.absolutePath, null, android.database.sqlite.SQLiteDatabase.OPEN_READONLY
        )
        val value = restored.rawQuery("SELECT value FROM marker", null).use {
            assertTrue(it.moveToFirst()); it.getString(0)
        }
        restored.close()
        assertEquals("original", value)
    }

    /**
     * 回归：备份包把配图写成 `pkg/…`，解包也落在 `<temp>/pkg/…`，
     * [BackupArchive.Opened.pkgDir] 必须指向同一个地方，否则 install 永远读不到图。
     *
     * 改回 `File(dir, PKG_DIR)`（本机目录名 qbank_pkg）时这条必失败。
     */
    @Test
    fun unpacked_pkg_dir_is_where_install_reads_images() {
        val zipDb = File(dir, "db-for-pkg.db")
        minimalV16(zipDb)
        val zip = File(dir, "with-pkg.zip")
        // 0.5.x 的包是 `pkg/<包名>/images/x.png`，带一层子目录，一起验掉
        writeZip(zip, zipDb, 16, listOf("pkg/pack-1/images/a.png" to "图A"))

        val opened = BackupArchive.open(zip, File(dir, "opened-pkg"))

        assertEquals(
            "解包后的配图必须落在 install 读的那个目录（Opened.pkgDir）",
            "图A",
            File(opened.pkgDir, "pack-1/images/a.png").readText()
        )
    }

    /**
     * 回归：恢复要把包里的配图真正搬进 `filesDir/qbank_pkg`，并整份替换掉本机旧图。
     *
     * 修之前这里只会得到一个空目录——本机旧图先被改名留底、落地成功后删掉，
     * 新目录却是空的，结果是「图片加载失败」且不可逆。
     */
    @Test
    fun restore_puts_packed_images_into_pkg_dir() {
        val ctx = isolatedContext()
        val dbFile = ctx.getDatabasePath(BackupArchive.DB_ENTRY)
        minimalV16(dbFile)
        // 本机旧图：0.5.x 时代导入的配图，恢复后应被备份包整份替换
        val localPkg = File(ctx.filesDir, BackupArchive.PKG_DIR)
        File(localPkg, "legacy/stale.png").apply { parentFile?.mkdirs() }.writeText("旧图")

        val zipDb = File(dir, "restore.db")
        minimalV16(zipDb)
        val zip = File(dir, "restore.zip")
        writeZip(zip, zipDb, 16, listOf("pkg/pack-1/images/a.png" to "图A"))

        BackupArchive.install(ctx, BackupArchive.open(zip, File(dir, "opened-restore")))
        QBankDb.closeInstance()

        assertEquals(
            "备份里的配图必须落地到 filesDir/qbank_pkg",
            "图A",
            File(localPkg, "pack-1/images/a.png").readText()
        )
        assertFalse("新库不该继续引用本机旧图", File(localPkg, "legacy/stale.png").exists())
    }

    /**
     * 包声明有图却解不出配图目录（残缺包）时必须中止，
     * 不能走「落个空目录」那条路把本机旧图清空。
     */
    @Test
    fun incomplete_package_without_images_aborts_instead_of_wiping_pkg() {
        val ctx = isolatedContext()
        val dbFile = ctx.getDatabasePath(BackupArchive.DB_ENTRY)
        minimalV16(dbFile)
        val localPkg = File(ctx.filesDir, BackupArchive.PKG_DIR)
        File(localPkg, "old.png").apply { parentFile?.mkdirs() }.writeText("旧图")

        val zipDb = File(dir, "broken.db")
        minimalV16(zipDb)
        val zip = File(dir, "broken.zip")
        // manifest 说 2 张图，实际一条 pkg/ 条目都没有
        writeZip(zip, zipDb, 16, images = emptyList(), declaredImageCount = 2)

        var failed = false
        try {
            BackupArchive.install(ctx, BackupArchive.open(zip, File(dir, "opened-broken")))
        } catch (_: BackupArchive.BackupException) {
            failed = true
        }
        QBankDb.closeInstance()

        assertTrue("残缺包应中止而不是清空配图", failed)
        assertTrue("本机旧图必须原样保留", File(localPkg, "old.png").isFile)
    }

    /** 造一个只够 onUpgrade 跑起来的最小 v16 库 */
    private fun minimalV16(file: File) {
        file.parentFile?.mkdirs()
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
            createMinimalV16(db)
            db.execSQL("PRAGMA user_version=16")
        }
    }

    private fun createMinimalV16(db: android.database.sqlite.SQLiteDatabase) {
        db.execSQL("""CREATE TABLE papers(
            id INTEGER PRIMARY KEY, name TEXT, description TEXT, created_at INTEGER,
            duration_min INTEGER, mode TEXT, set_id INTEGER DEFAULT 0,
            disabled INTEGER NOT NULL DEFAULT 0)""")
        db.execSQL("""CREATE TABLE questions(
            id INTEGER PRIMARY KEY, type TEXT, stem TEXT, material TEXT, options TEXT,
            answer TEXT, analysis TEXT, knowledge TEXT, difficulty INTEGER, region TEXT,
            subject TEXT, source TEXT, year TEXT, score REAL, keywords TEXT,
            option_layout TEXT DEFAULT '', disabled INTEGER NOT NULL DEFAULT 0)""")
        db.execSQL("CREATE TABLE paper_questions(paper_id INTEGER, question_id INTEGER, position INTEGER)")
        db.execSQL("CREATE TABLE paper_sets(id INTEGER PRIMARY KEY, title TEXT)")
        db.execSQL("CREATE TABLE records(id INTEGER PRIMARY KEY, paper_id INTEGER)")
        db.execSQL("""CREATE TABLE record_answers(
            record_id INTEGER, question_id INTEGER, user_answer TEXT,
            earned REAL, correct INTEGER, PRIMARY KEY(record_id, question_id))""")
        db.execSQL("INSERT INTO papers(id, name) VALUES(1, '旧卷')")
        db.execSQL("INSERT INTO questions(id, type, stem, answer, subject) VALUES(23, 'subjective', '题干', '参考答案', '资料分析')")
        db.execSQL("INSERT INTO paper_questions VALUES(1, 23, 0)")
        db.execSQL("INSERT INTO record_answers VALUES(9, 23, '旧答案原文', 7.5, 1)")
    }

    private fun writeZip(
        zip: File,
        db: File,
        version: Int,
        images: List<Pair<String, String>> = emptyList(),
        declaredImageCount: Int = images.size
    ) {
        val md5 = org.json.JSONObject().let {
            val digest = java.security.MessageDigest.getInstance("MD5").digest(db.readBytes())
            digest.joinToString("") { b -> "%02x".format(b) }
        }
        val manifest = BackupArchive.Manifest(
            schema = 1, contractVersion = "1", createdAt = 1, versionName = "test", versionCode = 1,
            dbVersion = version, device = "test", counts = emptyMap(),
            imageCount = declaredImageCount, hasImages = declaredImageCount > 0,
            dbBytes = db.length(), totalBytes = 0, dbMd5 = md5
        )
        java.util.zip.ZipOutputStream(zip.outputStream()).use { out ->
            out.putNextEntry(java.util.zip.ZipEntry(BackupArchive.MANIFEST_ENTRY))
            out.write(manifest.toJson().toString().toByteArray())
            out.closeEntry()
            out.putNextEntry(java.util.zip.ZipEntry(BackupArchive.DB_ENTRY))
            out.write(db.readBytes())
            out.closeEntry()
            images.forEach { (path, body) ->
                out.putNextEntry(java.util.zip.ZipEntry(path))
                out.write(body.toByteArray())
                out.closeEntry()
            }
        }
    }
}
