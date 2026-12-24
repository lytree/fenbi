package com.lytree.qbank.data.backup

import android.content.ContentValues
import android.util.JsonReader
import android.util.JsonToken
import com.lytree.qbank.data.db.QBankDb
import java.io.File
import java.security.MessageDigest

object RecordBackup {
    private val tables = listOf("records", "record_answers", "session_items", "session_questions",
        "draft_answers", "record_question_times", "record_inks")

    fun write(db: QBankDb, file: File, beforeRestore: Boolean = false) {
        val sql = db.readableDatabase
        // Keep answers and frozen questions on the same SQLite snapshot as their records.
        sql.beginTransactionNonExclusive()
        try {
            PortableRecords(db).write(file, beforeRestore)
            sql.setTransactionSuccessful()
        } finally {
            sql.endTransaction()
        }
        check(file.length() < 25L * 1024 * 1024) { "学习记录备份需小于 25 MB" }
    }

    fun checksum(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun restore(db: QBankDb, target: File, expectedCount: Int, safety: File) {
        val saved = checksum(safety)
        val sql = db.writableDatabase
        sql.beginTransaction()
        try {
            // A full legacy restore cannot safely replace another account's local records.
            val owner = db.currentRecordOwner()
            check(!sql.rawQuery("SELECT 1 FROM records WHERE owner_account_id <> ? LIMIT 1", arrayOf(owner)).use { it.moveToFirst() }) { "此设备保留其他学习账号记录，不能执行整库恢复" }
            // No network calls while holding the write lock. Detect edits during upload.
            write(db, safety, beforeRestore = true)
            check(checksum(safety) == saved) { "备份期间记录发生变化，请重新恢复" }
            JsonReader(target.bufferedReader()).use { json ->
                json.beginObject()
                for (table in tables.asReversed()) sql.delete(table, null, null)
                sql.delete("sync_gids", "entity = 'record'", null)
                var version = 0
                var source = ""
                var found = false
                var legacy = false
                while (json.hasNext()) {
                    when (json.nextName()) {
                        "schemaVersion" -> version = json.nextInt()
                        "source" -> source = json.nextString()
                        "dbVersion" -> {
                            val dbVersion = json.nextInt()
                            if (version == 1 && source == "android") {
                                require(!found && dbVersion in 1..sql.version) { "备份与本机数据库版本不兼容" }
                                readLegacyTables(db, json, expectedCount, dbVersion == sql.version)
                                legacy = true
                                found = true
                            }
                        }
                        "records" -> {
                            require(!found)
                            PortableRecords(db).read(json, expectedCount)
                            found = true
                        }
                        else -> json.skipValue()
                    }
                }
                require(found && version in 1..2 && source in listOf("android", "web") &&
                    legacy == (version == 1 && source == "android")) { "不支持此备份格式" }
                json.endObject()
                require(json.peek() == JsonToken.END_DOCUMENT)
            }
            db.purgePendingChanges(listOf("record", "record_answer", "record_item", "draft_answer", "record_tombstone"), db.currentRecordOwner())
            db.setSyncState("recordSyncRepairV2:" + db.currentRecordOwner(), "1")
            sql.setTransactionSuccessful()
        } finally {
            sql.endTransaction()
        }
    }

    private fun readLegacyTables(db: QBankDb, json: JsonReader, expectedCount: Int, sameSchema: Boolean) {
        val sql = db.writableDatabase
        for (table in tables) {
            require(json.nextName() == table) { "备份缺少 $table" }
            // Inserting session_items fires freeze_session_question with today's questions.
            if (table == "session_questions") sql.delete(table, null, null)
            val columns = sql.rawQuery("SELECT * FROM $table LIMIT 0", null).use { it.columnNames.toSet() }
            json.beginArray()
            var count = 0
            while (json.hasNext()) {
                val values = readRow(json, columns, sameSchema)
                val id = values.getAsLong(if (table == "records") "id" else "record_id")
                require(id != null && id > 0) { "备份记录编号无效" }
                if (table == "records") values.put("owner_account_id", db.currentRecordOwner())
                sql.insertOrThrow(table, null, values)
                count++
            }
            json.endArray()
            if (table == "records") {
                require(count == expectedCount) { "备份记录数不匹配" }
            } else {
                sql.rawQuery("SELECT 1 FROM $table WHERE record_id NOT IN (SELECT id FROM records) LIMIT 1", null)
                    .use { check(!it.moveToFirst()) { "备份中存在无对应记录的 $table 数据" } }
            }
        }
        if (json.hasNext()) require(json.nextName() == "beforeRestore" && json.nextBoolean())
        sql.rawQuery("""SELECT 1 FROM session_questions s JOIN questions q ON q.id = s.id
            WHERE s.gid <> '' AND q.gid <> '' AND s.gid <> q.gid LIMIT 1""", null)
            .use { check(!it.moveToFirst()) { "备份题目编号与本机题库不匹配，已取消恢复" } }
        sql.execSQL("""INSERT INTO sync_gids(entity, local_id, gid)
            SELECT 'record', id, gid FROM records WHERE gid <> ''""")
        sql.execSQL("DELETE FROM record_tombstones WHERE record_gid IN (SELECT gid FROM active_records)")
    }

    private fun readRow(json: JsonReader, columns: Set<String>, sameSchema: Boolean): ContentValues {
        val values = ContentValues()
        json.beginObject()
        while (json.hasNext()) {
            val key = json.nextName()
            require(key in columns && !values.containsKey(key)) { "备份字段不兼容" }
            when (json.peek()) {
                JsonToken.NULL -> { json.nextNull(); values.putNull(key) }
                JsonToken.STRING -> values.put(key, json.nextString())
                JsonToken.NUMBER -> {
                    val number = json.nextString()
                    val integer = number.toLongOrNull()
                    if (integer != null) values.put(key, integer) else values.put(key, number.toDouble())
                }
                else -> error("备份字段类型错误")
            }
        }
        json.endObject()
        require(!sameSchema || values.size() == columns.size) { "备份字段不完整" }
        return values
    }
}
