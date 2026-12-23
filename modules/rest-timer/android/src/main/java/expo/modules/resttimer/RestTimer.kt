package expo.modules.resttimer

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Log
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat

// Таймер отдыха как у системных часов:
// - постоянное уведомление с крупным отсчётом (шторка, строка состояния, экран блокировки);
// - точный будильник на момент конца: звонок ~5 с и второе уведомление со счётом «+0:01, +0:02…» и «Стоп».
//   Оно всплывает сверху экрана и держится там, пока его не остановят или не смахнут.
// Всё делает система, поэтому работает и когда приложение свернуто или телефон заблокирован.
object RestTimer {
  const val TAG = "PeroRestTimer"
  private const val ID = 4207
  private const val RING_ID = 4208
  private const val CHANNEL = "rest-ongoing"
  // Важность канала после создания не меняется, поэтому для всплывающего уведомления канал отдельный
  private const val RING_CHANNEL = "rest-ring"
  private const val PREFS = "pero_rest_timer"
  private val ACCENT = Color.parseColor("#FF6B4A")
  // Цвет счёта «+» — как у таймера в приложении (зависит от темы)
  private fun overColor(ctx: Context): Int = try {
    Color.parseColor(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("endColor", null) ?: "#E8B04B")
  } catch (e: Exception) {
    Color.parseColor("#E8B04B")
  }

  fun show(ctx: Context, endsAt: Long, title: String, body: String, endTitle: String, endBody: String, endColor: String) {
    val overtime = System.currentTimeMillis() >= endsAt
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putLong("endsAt", endsAt).putString("endTitle", endTitle).putString("endBody", endBody).putString("endColor", endColor).apply()
    if (overtime) {
      cancelAlarm(ctx)
      post(ctx, endsAt, endTitle, endBody, true)
    } else {
      post(ctx, endsAt, title, body, false)
      scheduleAlarm(ctx, endsAt)
    }
  }

  /** Слушатель кнопки «Стоп» в уведомлении (ставит модуль, чтобы сообщить приложению) */
  @Volatile var onStop: (() -> Unit)? = null
  private val main = Handler(Looper.getMainLooper())
  private var backup: Runnable? = null
  private var player: MediaPlayer? = null
  // Отпускает будильник, когда звонок закончился или его остановили
  private var ringDone: (() -> Unit)? = null

  fun stopFromNotification(ctx: Context) {
    Log.i(TAG, "stop pressed")
    hide(ctx)
    onStop?.invoke()
  }

  fun endsAt(ctx: Context): Long = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong("endsAt", 0L)

  fun hide(ctx: Context) {
    cancelAlarm(ctx)
    stopRinging(ctx)
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    nm(ctx).cancel(ID)
    nm(ctx).cancel(RING_ID)
    Log.i(TAG, "hide")
  }

  private fun stopRinging(ctx: Context) {
    try {
      player?.stop()
      player?.release()
    } catch (_: Exception) {}
    player = null
    try {
      @Suppress("DEPRECATION")
      (ctx.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator).cancel()
    } catch (_: Exception) {}
    ringDone?.invoke()
    ringDone = null
  }

  /** Срабатывание будильника: звонок и переход на счёт в плюс */
  fun onEnd(ctx: Context, done: () -> Unit) {
    val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val endsAt = p.getLong("endsAt", 0L)
    if (endsAt == 0L) return done()
    // Срабатывает и системный будильник, и запасной таймер в процессе: звоним один раз
    if (p.getLong("firedFor", 0L) == endsAt) return done()
    p.edit().putLong("firedFor", endsAt).apply()
    Log.i(TAG, "alarm fired, late by ${System.currentTimeMillis() - endsAt} ms")
    post(ctx, endsAt, p.getString("endTitle", "Отдых закончился")!!, p.getString("endBody", "")!!, true)
    vibrate(ctx)
    playChime(ctx, done)
  }

  private fun nm(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun views(ctx: Context, layout: Int, endsAt: Long, title: String, body: String, overtime: Boolean): RemoteViews {
    val v = RemoteViews(ctx.packageName, layout)
    // Хронометр считает от elapsedRealtime: переводим момент конца из обычного времени
    val base = SystemClock.elapsedRealtime() + (endsAt - System.currentTimeMillis())
    v.setChronometer(R.id.rt_time, base, if (overtime) "+%s" else null, true)
    v.setChronometerCountDown(R.id.rt_time, !overtime)
    if (overtime) v.setTextColor(R.id.rt_time, overColor(ctx))
    v.setTextViewText(R.id.rt_title, title)
    v.setTextViewText(R.id.rt_body, body)
    // Кнопка прямо в уведомлении: realme/ColorOS не показывают обычные кнопки действий
    // у свёрнутого уведомления, а наше обычно свёрнуто.
    v.setOnClickPendingIntent(R.id.rt_stop, stopIntent(ctx))
    return v
  }

  private fun post(ctx: Context, endsAt: Long, title: String, body: String, overtime: Boolean) {
    if (Build.VERSION.SDK_INT >= 26) {
      // Звук и вибрацию даём сами, поэтому оба канала без них
      val ch = (if (overtime) NotificationChannel(RING_CHANNEL, "Отдых закончился", NotificationManager.IMPORTANCE_HIGH)
      else NotificationChannel(CHANNEL, "Таймер отдыха", NotificationManager.IMPORTANCE_LOW)).apply {
        setShowBadge(false)
        setSound(null, null)
        enableVibration(false)
        lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
      }
      nm(ctx).createNotificationChannel(ch)
    }
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
    val pi = launch?.let { PendingIntent.getActivity(ctx, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
    val icon = ctx.resources.getIdentifier("notification_icon", "drawable", ctx.packageName).takeIf { it != 0 }
      ?: ctx.applicationInfo.icon
    val n = NotificationCompat.Builder(ctx, if (overtime) RING_CHANNEL else CHANNEL)
      .setSmallIcon(icon)
      .setColor(ACCENT)
      .setContentTitle(title)
      .setContentText(body)
      .setCustomContentView(views(ctx, R.layout.rest_timer_small, endsAt, title, body, overtime))
      .setCustomBigContentView(views(ctx, R.layout.rest_timer_big, endsAt, title, body, overtime))
      .setStyle(NotificationCompat.DecoratedCustomViewStyle())
      .setWhen(endsAt)
      .setShowWhen(false)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .apply {
        if (pi != null) setContentIntent(pi)
        if (overtime) {
          setCustomHeadsUpContentView(views(ctx, R.layout.rest_timer_small, endsAt, title, body, true))
          setCategory(NotificationCompat.CATEGORY_ALARM)
          setPriority(NotificationCompat.PRIORITY_MAX)
          // С fullScreenIntent система не прячет всплывшее уведомление через несколько секунд,
          // а на заблокированном телефоне включает экран
          if (pi != null) setFullScreenIntent(pi, true)
        } else {
          setSilent(true)
          setCategory(NotificationCompat.CATEGORY_STOPWATCH)
          setPriority(NotificationCompat.PRIORITY_LOW)
        }
      }
      .build()
    nm(ctx).notify(if (overtime) RING_ID else ID, n)
    nm(ctx).cancel(if (overtime) ID else RING_ID)
    Log.i(TAG, "notify overtime=$overtime in=${endsAt - System.currentTimeMillis()}ms title=$title")
  }

  private fun stopIntent(ctx: Context) = PendingIntent.getBroadcast(
    ctx, ID + 1, Intent(ctx, RestEndReceiver::class.java).setAction(RestEndReceiver.STOP),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )

  private fun alarmIntent(ctx: Context) = PendingIntent.getBroadcast(
    ctx, ID, Intent(ctx, RestEndReceiver::class.java),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )

  private fun scheduleAlarm(ctx: Context, endsAt: Long) {
    val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val pi = alarmIntent(ctx)
    val exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()
    if (exact) {
      // Будильник уровня «Часов»: его не откладывают ни Doze, ни экономия батареи прошивок (ColorOS, MIUI)
      val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
      val show = launch?.let { PendingIntent.getActivity(ctx, ID + 2, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
      am.setAlarmClock(AlarmManager.AlarmClockInfo(endsAt, show), pi)
    } else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endsAt, pi)
    // Запасной путь: пока процесс жив, обычный таймер в нём срабатывает точно в срок
    backup?.let { main.removeCallbacks(it) }
    val app = ctx.applicationContext
    backup = Runnable { onEnd(app) {} }.also { main.postDelayed(it, maxOf(0L, endsAt - System.currentTimeMillis())) }
    Log.i(TAG, "alarm scheduled exact=$exact in=${endsAt - System.currentTimeMillis()}ms")
  }

  private fun cancelAlarm(ctx: Context) {
    backup?.let { main.removeCallbacks(it) }
    backup = null
    (ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(alarmIntent(ctx))
  }

  private fun vibrate(ctx: Context) {
    try {
      @Suppress("DEPRECATION")
      val vib = ctx.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
      vib.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 400, 200, 400, 200, 400), -1))
    } catch (e: Exception) {
      Log.w(TAG, "vibrate failed", e)
    }
  }

  private fun playChime(ctx: Context, done: () -> Unit) {
    ringDone = done
    try {
      val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ALARM)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      val mp = MediaPlayer.create(ctx, R.raw.rest_timer_end, attrs, 0)
      if (mp == null) {
        Log.w(TAG, "chime: MediaPlayer.create returned null")
        ringDone = null
        return done()
      }
      player?.release()
      player = mp
      mp.setOnCompletionListener {
        Log.i(TAG, "chime done")
        it.release()
        if (player === it) player = null
        ringDone = null
        done()
      }
      mp.start()
      Log.i(TAG, "chime started duration=${mp.duration}ms")
    } catch (e: Exception) {
      Log.w(TAG, "chime failed", e)
      ringDone = null
      done()
    }
  }
}
