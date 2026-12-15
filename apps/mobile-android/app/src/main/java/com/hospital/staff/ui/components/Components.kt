package com.hospital.staff.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.hospital.staff.R
import com.hospital.staff.data.net.ApiException
import com.hospital.staff.domain.initials
import com.hospital.staff.ui.theme.Hc
import com.hospital.staff.util.Loadable
import com.hospital.staff.util.toUiText

/** Soft blue wallpaper behind every screen; the only place with a gradient besides the glass sheen. */
@Composable
fun Wallpaper(modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    val c = Hc.colors
    Box(
        modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(listOf(c.wallpaperTop, c.wallpaperMid, c.wallpaperBottom))),
        content = content
    )
}

/** A translucent panel with a bright 1dp edge. */
@Composable
fun GlassCard(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    contentPadding: Dp = 16.dp,
    highlight: Color? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    val c = Hc.colors
    val shape = RoundedCornerShape(18.dp)
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(c.glass)
            .background(Brush.verticalGradient(listOf(Color.White.copy(alpha = if (c.isDark) 0.04f else 0.35f), Color.Transparent)))
            .border(BorderStroke(1.dp, highlight ?: c.glassEdge), shape)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(contentPadding),
        content = content
    )
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier, action: (@Composable RowScope.() -> Unit)? = null) {
    Row(modifier.fillMaxWidth().padding(top = 8.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.titleMedium, color = Hc.colors.text,
            modifier = Modifier.weight(1f).semantics { heading() })
        action?.invoke(this)
    }
}

enum class Tone { Neutral, Info, Success, Warning, Danger }

@Composable
private fun toneColors(tone: Tone): Pair<Color, Color> {
    val c = Hc.colors
    return when (tone) {
        Tone.Neutral -> c.textSecondary to (if (c.isDark) Color(0x22FFFFFF) else Color(0x0F000000))
        Tone.Info -> c.accent to c.infoBg
        Tone.Success -> c.success to c.successBg
        Tone.Warning -> c.warning to c.warningBg
        Tone.Danger -> c.danger to c.dangerBg
    }
}

/** A small status label. Colour is never the only signal: the text always says the status. */
@Composable
fun StatusPill(text: String, tone: Tone, modifier: Modifier = Modifier) {
    val (fg, bg) = toneColors(tone)
    Text(
        text, color = fg, style = MaterialTheme.typography.labelMedium, maxLines = 1,
        modifier = modifier.clip(RoundedCornerShape(8.dp)).background(bg).padding(horizontal = 8.dp, vertical = 3.dp)
    )
}

/** "Allergies: Penicillin · Latex" as labelled chips; nothing when the list is empty. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ChipRow(label: String, items: List<String>, tone: Tone, modifier: Modifier = Modifier) {
    if (items.isEmpty()) return
    FlowRow(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = Hc.colors.textSecondary, modifier = Modifier.align(Alignment.CenterVertically))
        items.forEach { StatusPill(it, tone) }
    }
}

@Composable
fun KeyValue(label: String, value: String?, modifier: Modifier = Modifier, valueColor: Color? = null) {
    if (value.isNullOrBlank()) return
    Row(modifier.fillMaxWidth().padding(vertical = 3.dp)) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.textSecondary, modifier = Modifier.width(120.dp))
        Text(value, style = MaterialTheme.typography.bodyMedium, color = valueColor ?: Hc.colors.text, modifier = Modifier.weight(1f))
    }
}

@Composable
fun Avatar(name: String, modifier: Modifier = Modifier, size: Dp = 44.dp) {
    Box(
        modifier.size(size).clip(CircleShape).background(Hc.colors.infoBg),
        contentAlignment = Alignment.Center
    ) {
        Text(initials(name), color = Hc.colors.accent, style = MaterialTheme.typography.titleMedium)
    }
}

/** Identity of the patient on every clinical screen, with allergies always in view. */
@Composable
fun PatientHeader(
    name: String,
    mrn: String,
    meta: List<String>,
    allergies: List<String>,
    modifier: Modifier = Modifier,
    extra: @Composable ColumnScope.() -> Unit = {}
) {
    GlassCard(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Avatar(name)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(name, style = MaterialTheme.typography.titleLarge, color = Hc.colors.text)
                Text(
                    (meta.filter { it.isNotBlank() } + "\u2068$mrn\u2069").joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary
                )
            }
        }
        Spacer(Modifier.height(10.dp))
        if (allergies.isEmpty()) {
            Text(stringResource(R.string.no_allergies), style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary)
        } else {
            ChipRow(stringResource(R.string.allergies), allergies, Tone.Danger)
        }
        extra()
    }
}

@Composable
fun LoadingBox(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().padding(48.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
}

@Composable
fun MessageBox(icon: ImageVector, title: String, body: String? = null, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null) {
    Column(modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 40.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(icon, null, tint = Hc.colors.textSecondary, modifier = Modifier.size(40.dp))
        Spacer(Modifier.height(12.dp))
        Text(title, style = MaterialTheme.typography.titleMedium, color = Hc.colors.text, textAlign = TextAlign.Center)
        if (body != null) {
            Spacer(Modifier.height(4.dp))
            Text(body, style = MaterialTheme.typography.bodyMedium, color = Hc.colors.textSecondary, textAlign = TextAlign.Center)
        }
        if (action != null) { Spacer(Modifier.height(16.dp)); action() }
    }
}

@Composable
fun EmptyBox(text: String, modifier: Modifier = Modifier, body: String? = null) =
    MessageBox(Icons.Outlined.Inbox, text, body, modifier)

@Composable
fun ErrorBox(error: ApiException, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    MessageBox(
        if (error is ApiException.Network) Icons.Outlined.CloudOff else Icons.Outlined.WarningAmber,
        error.toUiText().resolve(ctx), null, modifier
    ) { OutlinedButton(onClick = onRetry) { Text(stringResource(R.string.retry)) } }
}

/** Standard rendering of a [Loadable]: spinner, error with retry, or the content. */
@Composable
fun <T> LoadableContent(state: Loadable<T>, onRetry: () -> Unit, content: @Composable (T) -> Unit) {
    when (state) {
        is Loadable.Loading -> LoadingBox()
        is Loadable.Failed -> ErrorBox(state.error, onRetry)
        is Loadable.Ready -> Column {
            if (state.refreshing) LinearProgressIndicator(Modifier.fillMaxWidth())
            content(state.data)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppTopBar(title: String, onBack: (() -> Unit)? = null, subtitle: String? = null, actions: @Composable RowScope.() -> Unit = {}) {
    CenterAlignedTopAppBar(
        title = {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.labelSmall, color = Hc.colors.textSecondary, maxLines = 1)
            }
        },
        navigationIcon = {
            if (onBack != null) IconButton(onClick = onBack) {
                // AutoMirrored: points right in Arabic, left in English.
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
            }
        },
        actions = actions,
        colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Hc.colors.glass, scrolledContainerColor = Hc.colors.glass)
    )
}

/** macOS-style segmented control. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T> Segmented(options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
    SingleChoiceSegmentedButtonRow(modifier.fillMaxWidth()) {
        options.forEachIndexed { i, (value, label) ->
            SegmentedButton(
                selected = value == selected,
                onClick = { onSelect(value) },
                shape = SegmentedButtonDefaults.itemShape(i, options.size, RoundedCornerShape(8.dp)),
                icon = {},
                label = { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelLarge) }
            )
        }
    }
}

/** Text field for codes, numbers and Latin drug names: always left-to-right, even in Arabic. */
@Composable
fun LtrField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    keyboardOptions: androidx.compose.foundation.text.KeyboardOptions = androidx.compose.foundation.text.KeyboardOptions.Default,
    isError: Boolean = false,
    supportingText: String? = null,
    trailingIcon: (@Composable () -> Unit)? = null,
    singleLine: Boolean = true
) {
    OutlinedTextField(
        value = value, onValueChange = onValueChange, label = { Text(label) }, modifier = modifier,
        singleLine = singleLine, keyboardOptions = keyboardOptions, isError = isError,
        supportingText = supportingText?.let { { Text(it) } }, trailingIcon = trailingIcon,
        textStyle = MaterialTheme.typography.bodyLarge.copy(textDirection = TextDirection.Ltr),
        shape = RoundedCornerShape(8.dp)
    )
}

@Composable
fun Field(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    minLines: Int = 1,
    singleLine: Boolean = minLines == 1,
    keyboardOptions: androidx.compose.foundation.text.KeyboardOptions = androidx.compose.foundation.text.KeyboardOptions.Default,
    isError: Boolean = false,
    supportingText: String? = null,
    placeholder: String? = null
) {
    OutlinedTextField(
        value = value, onValueChange = onValueChange, label = { Text(label) }, modifier = modifier.fillMaxWidth(),
        minLines = minLines, singleLine = singleLine, keyboardOptions = keyboardOptions, isError = isError,
        supportingText = supportingText?.let { { Text(it) } }, placeholder = placeholder?.let { { Text(it) } },
        textStyle = MaterialTheme.typography.bodyLarge.copy(textDirection = TextDirection.Content),
        shape = RoundedCornerShape(8.dp)
    )
}

/** Asks for a reason before an action that the audit log records (cancel, decline, hold a dose). */
@Composable
fun ReasonDialog(
    title: String,
    label: String,
    confirmLabel: String,
    minLength: Int = 3,
    initial: String = "",
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit
) {
    var text by rememberSaveable { mutableStateOf(initial) }
    val ok = text.trim().length >= minLength
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Field(text, { text = it }, label, minLines = 2, supportingText = if (!ok && text.isNotEmpty()) stringResource(R.string.reason_too_short, minLength) else null) },
        confirmButton = { Button(onClick = { onConfirm(text.trim()) }, enabled = ok) { Text(confirmLabel) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } }
    )
}

@Composable
fun ConfirmDialog(title: String, body: String, confirmLabel: String, onDismiss: () -> Unit, onConfirm: () -> Unit, danger: Boolean = false) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(body) },
        confirmButton = {
            Button(onClick = onConfirm, colors = if (danger) androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = Hc.colors.danger) else androidx.compose.material3.ButtonDefaults.buttonColors()) {
                Text(confirmLabel)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } }
    )
}

/** A small line of real readings, oldest to newest. Drawn left-to-right in both directions (time runs that way on charts). */
@Composable
fun Sparkline(values: List<Double>, modifier: Modifier = Modifier, color: Color = Hc.colors.accent) {
    if (values.size < 2) return
    val ltr = LocalLayoutDirection.current == LayoutDirection.Ltr
    Canvas(modifier.width(72.dp).height(24.dp)) {
        val min = values.min(); val span = (values.max() - min).takeIf { it > 0 } ?: 1.0
        val step = size.width / (values.size - 1)
        val path = Path()
        values.forEachIndexed { i, v ->
            val x = if (ltr) i * step else size.width - i * step
            val y = size.height - ((v - min) / span * size.height).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(path, color, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round))
        val lastX = if (ltr) size.width else 0f
        val lastY = size.height - ((values.last() - min) / span * size.height).toFloat()
        drawCircle(color, 3.dp.toPx(), Offset(lastX, lastY))
    }
}

/** Big number tile for the home screen. */
@Composable
fun StatTile(label: String, value: String, icon: ImageVector, modifier: Modifier = Modifier, tone: Tone = Tone.Info, onClick: (() -> Unit)? = null) {
    val (fg, bg) = toneColors(tone)
    GlassCard(modifier, onClick = onClick, contentPadding = 14.dp) {
        Box(Modifier.size(34.dp).clip(RoundedCornerShape(8.dp)).background(bg), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = fg, modifier = Modifier.size(20.dp))
        }
        Spacer(Modifier.height(10.dp))
        Text(value, style = MaterialTheme.typography.headlineMedium, color = Hc.colors.text, fontWeight = FontWeight.SemiBold)
        Text(label, style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary, maxLines = 2)
    }
}

/** A plain list row inside a card: title, subtitle, optional leading and trailing content. */
@Composable
fun ListRow(
    title: String,
    subtitle: String? = null,
    modifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null
) {
    Row(
        modifier.fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(vertical = 10.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (leading != null) { leading(); Spacer(Modifier.width(12.dp)) }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = Hc.colors.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (!subtitle.isNullOrBlank()) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = Hc.colors.textSecondary, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
        if (trailing != null) { Spacer(Modifier.width(8.dp)); trailing() }
    }
}

/** Remembers a one-shot dialog flag. */
@Composable
fun rememberFlag(initial: Boolean = false) = remember { mutableStateOf(initial) }
