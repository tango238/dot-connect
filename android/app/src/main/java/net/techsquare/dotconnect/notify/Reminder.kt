package net.techsquare.dotconnect.notify

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.edit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import net.techsquare.dotconnect.MainActivity
import net.techsquare.dotconnect.R
import net.techsquare.dotconnect.data.Store
import net.techsquare.dotconnect.firebaseReady
import net.techsquare.dotconnect.model.DueSummary
import net.techsquare.dotconnect.model.dueSummary
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZonedDateTime

data class ReminderSettings(val enabled: Boolean, val time: LocalTime)

/** 毎朝の期限の通知。端末の中の予約だけで動き、サーバーからは送らない。 */
object Reminder {
    private const val PREFS = "reminder"
    private const val CHANNEL = "due"
    private const val NOTIFICATION_ID = 1
    private val DEFAULT_TIME = LocalTime.of(8, 0)

    fun settings(context: Context): ReminderSettings {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val minutes = prefs.getInt("minutes", DEFAULT_TIME.toSecondOfDay() / 60)
        return ReminderSettings(prefs.getBoolean("enabled", true), LocalTime.of(minutes / 60, minutes % 60))
    }

    fun save(context: Context, settings: ReminderSettings) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit {
            putBoolean("enabled", settings.enabled)
            putInt("minutes", settings.time.toSecondOfDay() / 60)
        }
        schedule(context)
    }

    fun next(now: ZonedDateTime, time: LocalTime): ZonedDateTime {
        val today = now.with(time)
        return if (today.isAfter(now)) today else now.plusDays(1).with(time)
    }

    /** 次の1回を予約する(同じ予約は置き換わる)。 */
    fun schedule(context: Context) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        val intent = PendingIntent.getBroadcast(
            context, 0, Intent(context, ReminderReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val settings = settings(context)
        if (!settings.enabled) {
            alarms.cancel(intent)
            return
        }
        // 正確なアラームは特別な許可が要る。朝のまとめは数分ずれても困らない。
        alarms.setAndAllowWhileIdle(
            AlarmManager.RTC_WAKEUP, next(ZonedDateTime.now(), settings.time).toInstant().toEpochMilli(), intent,
        )
    }

    fun show(context: Context, summary: DueSummary) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (summary.isEmpty) {
            manager.cancel(NOTIFICATION_ID)
            return
        }
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "期限のお知らせ", NotificationManager.IMPORTANCE_DEFAULT))
        val titles = (summary.overdue + summary.today).map { it.title }
        val style = Notification.InboxStyle()
        titles.take(6).forEach(style::addLine)
        if (titles.size > 6) style.setSummaryText("ほか ${titles.size - 6}件")
        val open = PendingIntent.getActivity(
            context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        // 許可されていなければ OS が黙って捨てる。
        manager.notify(
            NOTIFICATION_ID,
            Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(summary.headline)
                .setContentText(titles.joinToString("、"))
                .setStyle(style)
                .setContentIntent(open)
                .setAutoCancel(true)
                // ロック画面には件数だけ。
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(
                    Notification.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_notification).setContentTitle(summary.headline).build(),
                )
                .build(),
        )
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // 先に次を予約する: この後が失敗しても、明日は鳴るように。
        Reminder.schedule(context)
        val store = if (firebaseReady(context)) Store.current() else null
        if (store == null) return
        val result = goAsync()
        CoroutineScope(Dispatchers.Default).launch {
            try {
                val today = LocalDate.now()
                Reminder.show(context, dueSummary(store.load(today, fresh = true).todos, today))
            } finally {
                result.finish()
            }
        }
    }
}

class RescheduleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Reminder.schedule(context)
}
