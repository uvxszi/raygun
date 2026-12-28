package app.raygun.audio

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewGroupOverlay
import android.webkit.WebView
import android.widget.ImageView
import org.json.JSONObject
import kotlin.math.hypot
import kotlin.math.roundToInt

/** Keep the target on-screen, preferring above and to the right of the finger. */
internal class VideoSlide(val x: Float, val y: Float, private val slop: Int) {
    class Target(val x: Float, val y: Float, val radius: Int) {
        fun contains(px: Float, py: Float) = hypot(px - x, py - y) <= radius
    }

    var target: Target? = null
        private set
    var dragging = false
        private set

    fun arm(width: Int, height: Int, density: Float): Target? {
        val radius = (24 * density).roundToInt()
        val edge = radius + 6 * density
        if (width < 2 * edge || height < 2 * edge) return null
        val step = 58 * density
        val cx = (if (x + step <= width - edge) x + step else x - step).coerceIn(edge, width - edge)
        val cy = (if (y - step >= edge) y - step else y + step).coerceIn(edge, height - edge)
        if (hypot(cx - x, cy - y) <= radius + slop) return null
        return Target(cx, cy, radius).also { target = it }
    }

    /** Return false to abandon this gesture and let the original page handle a scroll or seek. */
    fun move(px: Float, py: Float): Boolean {
        if (dragging || hypot(px - x, py - y) <= slop) return true
        val aim = target ?: return false
        // Only claim a deliberate slide toward the icon. Ordinary horizontal and vertical
        // gestures still go to the player, even after a stationary hold.
        val dx = px - x
        val dy = py - y
        val ax = aim.x - x
        val ay = aim.y - y
        val along = dx * ax + dy * ay
        val across = kotlin.math.abs(dx * ay - dy * ax)
        dragging = aim.contains(px, py) || (along > 0 && across <= 0.70f * along)
        return dragging
    }

    fun accepts(px: Float, py: Float) = dragging && target?.contains(px, py) == true
}

/**
 * A hint over the page, never a popup or a touch receiver. The page keeps the original
 * press until the user actually starts dragging toward the hint. The full-screen frame
 * and the regular WebView use the same gesture.
 */
internal class VideoHold(private val view: ViewGroup, private val cancelTouch: (MotionEvent) -> Unit) {
    var enabled: () -> Boolean = { false }

    /** Resolve the press without interacting with the page. Only release invokes the result. */
    var onHold: ((Long) -> (() -> Unit)?)? = null
    var downAt = 0L
        private set
    var taken = false
        private set

    private val slop = ViewConfiguration.get(view.context).scaledTouchSlop
    private var slide: VideoSlide? = null
    private var release: (() -> Unit)? = null
    private class Hint(val layer: ViewGroupOverlay, val icon: ImageView)
    private var hint: Hint? = null
    private val canShow: Boolean
        get() = enabled() && view.isShown && view.hasWindowFocus()

    // Native controls can swallow touch events. Only look up a player already known to the tab.
    private val checkPlayer = Runnable {
        val page = view as? PageWebView ?: return@Runnable
        val current = slide ?: return@Runnable
        if (!canShow || page.width <= 0 || page.height <= 0) return@Runnable
        val press = downAt
        val x = current.x / page.width
        val y = current.y / page.height
        page.evaluateJavascript("window[Symbol.for('raygun.video.hit')]?.($x, $y)") { value ->
            if (slide === current && value != null && value.length in 2..8192) {
                val point = runCatching { JSONObject(value) }.getOrNull()
                if (point != null) page.page.videos.playerAt(press, point)
            }
        }
    }

    private val held = Runnable {
        val current = slide ?: return@Runnable
        if (!canShow) return@Runnable
        val action = onHold?.invoke(downAt) ?: return@Runnable
        // A WebView draws its own overlay in scrolled document coordinates. The surrounding
        // FrameLayout stays fixed to the viewport even when the page has scrolled.
        val layer = (view.parent as? ViewGroup)?.overlay ?: return@Runnable
        val target = current.arm(view.width, view.height, view.resources.displayMetrics.density) ?: return@Runnable
        release = action
        val radius = target.radius
        val iconX = (view.x + target.x).roundToInt() - radius
        val iconY = (view.y + target.y).roundToInt() - radius
        val icon = ImageView(view.context).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            setImageResource(R.drawable.raygun_ic_download)
            scaleType = ImageView.ScaleType.CENTER
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(PANEL)
                setStroke(context.dp(1), Color.WHITE)
            }
            alpha = 0f
            layout(iconX, iconY, iconX + 2 * radius, iconY + 2 * radius)
        }
        hint = Hint(layer, icon)
        layer.add(icon)
        icon.animate().alpha(0.63f).setDuration(100).start()
    }

    // Let the native image/link menu win when it has a legitimate target.
    private val timeout = Runnable {
        if (!canShow) return@Runnable
        val page = view as? PageWebView ?: return@Runnable held.run()
        val hit = page.hitTestResult
        val waitForMenu = when (hit.type) {
            WebView.HitTestResult.SRC_ANCHOR_TYPE -> !page.page.videos.staleLink(hit.extra, page.url, downAt)
            WebView.HitTestResult.IMAGE_TYPE, WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> true
            else -> false
        }
        if (waitForMenu) view.postDelayed(held, 150L) else held.run()
    }

    fun take(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            cancel()
            taken = false
            downAt = event.downTime
            if (!enabled() || event.pointerCount != 1 || event.getToolType(0) == MotionEvent.TOOL_TYPE_MOUSE) return false
            slide = VideoSlide(event.x, event.y, slop)
            if (view is PageWebView) view.handler?.postAtTime(checkPlayer, downAt + ViewConfiguration.getTapTimeout())
            view.handler?.postAtTime(timeout, downAt + ViewConfiguration.getLongPressTimeout())
            return false
        }
        val current = slide ?: return taken
        if (event.pointerCount != 1 || event.downTime != downAt || !canShow) {
            cancel()
            return taken
        }
        when (event.actionMasked) {
            MotionEvent.ACTION_MOVE -> {
                if (!current.move(event.x, event.y)) {
                    cancel()
                    return false
                }
                if (current.dragging && !taken) {
                    taken = true
                    val cancel = MotionEvent.obtain(event)
                    cancel.action = MotionEvent.ACTION_CANCEL
                    try {
                        cancelTouch(cancel)
                    } finally {
                        cancel.recycle()
                    }
                }
                hint?.icon?.let { icon ->
                    val inside = current.accepts(event.x, event.y)
                    if (icon.isActivated != inside) {
                        icon.isActivated = inside
                        (icon.background as GradientDrawable).setColor(if (inside) ACCENT else PANEL)
                        icon.animate().alpha(if (inside) 1f else 0.63f).setDuration(80).start()
                    }
                }
            }
            MotionEvent.ACTION_UP -> {
                val action = release?.takeIf { current.accepts(event.x, event.y) }
                cancel()
                action?.invoke()
            }
            else -> cancel()
        }
        // After a synthetic cancel the page must not receive a stray UP or a second finger.
        return taken
    }

    fun cancel() {
        view.removeCallbacks(checkPlayer)
        view.removeCallbacks(timeout)
        view.removeCallbacks(held)
        slide = null
        release = null
        val shown = hint ?: return
        hint = null
        val icon = shown.icon
        if (!view.isShown || !view.isAttachedToWindow) {
            icon.animate().cancel()
            shown.layer.remove(icon)
        } else {
            icon.animate().alpha(0f).setDuration(150).withEndAction { shown.layer.remove(icon) }.start()
        }
    }
}
