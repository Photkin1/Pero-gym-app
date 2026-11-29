package expo.modules.resttimer

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

// Будильник конца отдыха. goAsync держит процесс живым, пока играет звонок (~5 с).
class RestEndReceiver : BroadcastReceiver() {
  companion object {
    const val STOP = "expo.modules.resttimer.STOP"
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == STOP) {
      RestTimer.stopFromNotification(context.applicationContext)
      return
    }
    val pending = goAsync()
    var finished = false
    RestTimer.onEnd(context.applicationContext) {
      if (!finished) {
        finished = true
        pending.finish()
      }
    }
  }
}
