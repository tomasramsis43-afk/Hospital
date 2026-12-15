package com.hospital.staff.data.net

import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

/**
 * The server is the source of truth and grows new fields over time: unknown keys are ignored,
 * and a null where the app expects a default keeps the default.
 */
val AppJson = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
    explicitNulls = false
    isLenient = true
    encodeDefaults = false
}

/**
 * PostgreSQL numeric columns arrive as JSON strings ("500.00") or numbers (500) depending on the column,
 * and ids are sometimes quoted. These fields are read as text and shown as text.
 */
object LenientStringSerializer : KSerializer<String?> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("LenientString", PrimitiveKind.STRING)
    override fun deserialize(decoder: Decoder): String? {
        val input = decoder as? JsonDecoder ?: return decoder.decodeString()
        return when (val e = input.decodeJsonElement()) {
            is JsonNull -> null
            is JsonPrimitive -> e.contentOrNull?.let(::trimNumber)
            else -> e.toString()
        }
    }
    override fun serialize(encoder: Encoder, value: String?) {
        if (value == null) encoder.encodeNull() else encoder.encodeString(value)
    }
}

/** "500.00" -> "500", "37.20" -> "37.2"; anything that is not a plain number is left alone. */
internal fun trimNumber(raw: String): String {
    if (!Regex("^-?\\d+\\.\\d+$").matches(raw)) return raw
    return raw.trimEnd('0').trimEnd('.')
}

/** A number that may be sent as a string. */
object LenientDoubleSerializer : KSerializer<Double?> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("LenientDouble", PrimitiveKind.DOUBLE)
    override fun deserialize(decoder: Decoder): Double? {
        val input = decoder as? JsonDecoder ?: return decoder.decodeDouble()
        val e = input.decodeJsonElement()
        return (e as? JsonPrimitive)?.let { it.doubleOrNull ?: it.contentOrNull?.toDoubleOrNull() }
    }
    override fun serialize(encoder: Encoder, value: Double?) {
        if (value == null) encoder.encodeNull() else encoder.encodeDouble(value)
    }
}

/** Free-form value maps (ER and nursing vitals: {"bp":"120/80","hr":84}) shown as text. */
fun Map<String, JsonElement>.textOf(vararg keys: String): String? = keys.firstNotNullOfOrNull { k ->
    (this[k] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }?.let(::trimNumber)
}
