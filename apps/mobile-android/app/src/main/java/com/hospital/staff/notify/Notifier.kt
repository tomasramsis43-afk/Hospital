package com.hospital.staff.notify

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.hospital.staff.MainActivity
import com.hospital.staff.R

/** Notification channels and posting. Texts carry no diagnosis: a locked phone shows only the alert kind. */
object Notifier {
    const val CH_CRITICAL = "critical_results"
    const val CH_QUEUE = "clinic_queue"
    const val CH_WARD = "ward"
    const val CH_ER = "emergency"
    const val EXTRA_ROUTE = "route"

    fun createChannels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannels(listOf(
            NotificationChannel(CH_CRITICAL, context.getString(R.string.channel_critical), NotificationManager.IMPORTANCE_HIGH).apply {
                description = context.getString(R.string.channel_critical_desc); enableVibration(true)
            },
            NotificationChannel(CH_QUEUE, context.getString(R.string.channel_queue), NotificationManager.IMPORTANCE_DEFAULT),
            NotificationChannel(CH_WARD, context.getString(R.string.channel_ward), NotificationManager.IMPORTANCE_DEFAULT),
            NotificationChannel(CH_ER, context.getString(R.string.channel_er), NotificationManager.IMPORTANCE_HIGH)
        ))
    }

    fun canPost(context: Context): Boolean =
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            NotificationManagerCompat.from(context).areNotificationsEnabled()

    @Suppress("MissingPermission") // checked by canPost
    fun post(context: Context, channel: String, id: Int, title: String, text: String, route: String) {
        if (!canPost(context)) return
        val intent = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(EXTRA_ROUTE, route)
        val pending = PendingIntent.getActivity(context, id, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(if (channel == CH_CRITICAL || channel == CH_ER) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(if (channel == CH_CRITICAL) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, channel).setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title).build()
            )
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        NotificationManagerCompat.from(context).notify(id, n)
    }
}
