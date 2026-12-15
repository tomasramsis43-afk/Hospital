package com.hospital.staff.data.net

import com.hospital.staff.data.model.ApiErrorEnvelope
import com.hospital.staff.data.model.RxAlert
import java.io.IOException
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import retrofit2.HttpException

/** Everything that can go wrong with a call, in the terms the screens need. */
sealed class ApiException(message: String) : Exception(message) {
    /** The server answered with an error; [serverMessage] is the hospital's own wording (Arabic). */
    class Server(
        val status: Int,
        val code: String,
        val serverMessage: String,
        val details: JsonElement?
    ) : ApiException(serverMessage) {
        /** Field names the server rejected, for highlighting the inputs. */
        val fields: List<String>
            get() = ((details as? JsonObject)?.get("fields") as? JsonArray)
                ?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList()

        /** Safety alerts a prescription was refused for. */
        val rxAlerts: List<RxAlert>
            get() = (details as? JsonObject)?.get("alerts")?.let {
                runCatching { AppJson.decodeFromJsonElement(ListSerializer(RxAlert.serializer()), it) }.getOrNull()
            } ?: emptyList()
    }

    /** No connection to the server (offline, wrong address, server down). */
    class Network(cause: Throwable) : ApiException(cause.message ?: "network") { init { initCause(cause) } }

    /** The session ended (expired, signed out elsewhere, account disabled). */
    class Unauthorized(val serverMessage: String) : ApiException(serverMessage)

    /** The account must choose a new password before anything else. */
    class PasswordChangeRequired(val serverMessage: String) : ApiException(serverMessage)

    /** The hospital has not contracted this department. */
    class ModuleDisabled(val serverMessage: String) : ApiException(serverMessage)

    companion object {
        fun from(t: Throwable): ApiException = when (t) {
            is ApiException -> t
            is HttpException -> fromHttp(t.code(), t.response()?.errorBody()?.string())
            is IOException -> Network(t)
            else -> Network(t)
        }

        fun fromHttp(status: Int, body: String?): ApiException {
            val err = body?.let { runCatching { AppJson.decodeFromString(ApiErrorEnvelope.serializer(), it).error }.getOrNull() }
                ?: return Server(status, "HTTP_$status", "", null)
            return when {
                status == 401 -> Unauthorized(err.message)
                err.code == "PASSWORD_CHANGE_REQUIRED" -> PasswordChangeRequired(err.message)
                err.code == "MODULE_DISABLED" -> ModuleDisabled(err.message)
                else -> Server(status, err.code, err.message, err.details)
            }
        }
    }
}
