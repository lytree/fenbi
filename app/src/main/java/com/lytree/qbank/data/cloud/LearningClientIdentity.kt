package com.lytree.qbank.data.cloud

import android.content.Context
import java.security.MessageDigest
import java.util.UUID

/** An installation/account-scoped stable identifier, independent of editable display name. */
object LearningClientIdentity {
    data class Identity(val id: String, val name: String)
    private fun key(session: CloudSync.Session): String =
        MessageDigest.getInstance("SHA-256").digest("${session.baseUrl}\n${session.identifier}".toByteArray())
            .joinToString("") { "%02x".format(it) }

    @Synchronized fun current(context: Context, session: CloudSync.Session): Identity {
        val prefs = context.getSharedPreferences("learning-client", Context.MODE_PRIVATE)
        val key = key(session)
        val id = prefs.getString("$key.id", null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString("$key.id", it).commit()
        }
        return Identity(id, prefs.getString("$key.name", null) ?: "Android-${id.take(8)}")
    }
    fun saveName(context: Context, session: CloudSync.Session, name: String) {
        context.getSharedPreferences("learning-client", Context.MODE_PRIVATE).edit()
            .putString("${key(session)}.name", name).commit()
    }
}