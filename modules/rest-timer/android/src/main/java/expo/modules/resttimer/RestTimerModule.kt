package expo.modules.resttimer

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RestTimerModule : Module() {
  private val ctx: Context
    get() = appContext.reactContext?.applicationContext ?: throw IllegalStateException("No context")

  override fun definition() = ModuleDefinition {
    Name("RestTimer")
    Events("onStop")

    OnCreate {
      RestTimer.onStop = { sendEvent("onStop", mapOf<String, Any>()) }
    }
    OnDestroy {
      RestTimer.onStop = null
    }

    // До endsAt: отсчёт вниз с title/body. С endsAt: звонок (будильник) и счёт «+» с endTitle/endBody.
    Function("show") { endsAt: Double, title: String, body: String, endTitle: String, endBody: String, endColor: String ->
      RestTimer.show(ctx, endsAt.toLong(), title, body, endTitle, endBody, endColor)
    }

    Function("hide") {
      RestTimer.hide(ctx)
    }
  }
}
