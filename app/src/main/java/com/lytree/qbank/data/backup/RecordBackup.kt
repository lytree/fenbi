package com.lytree.qbank.data.backup

import android.database.Cursor
import android.util.JsonWriter
import com.lytree.qbank.data.db.QBankDb
import java.io.File

object RecordBackup {
    private val tables = listOf("records", "record_answers", "session_items", "session_questions",
        "draft_answers", "record_question_times", "record_inks")

    fun write(db: QBankDb, file: File) {
        val sql = db.readableDatabase
        // Keep answers and frozen questions on the same SQLite snapshot as their records.
        sql.beginTransactionNonExclusive()
        try {
            JsonWriter(file.bufferedWriter()).use { json ->
                json.beginObject().name("schemaVersion").value(1L).name("source").value("android")
                json.name("dbVersion").value(sql.version.toLong())
                for (table in tables) {
                    json.name(table).beginArray()
                    val filter = if (table == "records") "" else " WHERE record_id IN (SELECT id FROM records)"
                    sql.rawQuery("SELECT * FROM $table$filter", null).use { rows ->
                        val names = rows.columnNames
                        while (rows.moveToNext()) {
                            json.beginObject()
                            names.forEachIndexed { i, name ->
                                json.name(name)
                                when (rows.getType(i)) {
                                    Cursor.FIELD_TYPE_NULL -> json.nullValue()
                                    Cursor.FIELD_TYPE_INTEGER -> json.value(rows.getLong(i))
                                    Cursor.FIELD_TYPE_FLOAT -> json.value(rows.getDouble(i))
                                    else -> json.value(rows.getString(i))
                                }
                            }
                            json.endObject()
                        }
                    }
                    json.endArray()
                }
                json.endObject()
            }
            sql.setTransactionSuccessful()
        } finally {
            sql.endTransaction()
        }
        check(file.length() < 25L * 1024 * 1024) { "学习记录备份需小于 25 MB" }
    }
}
