package app.raygun.audio

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Handler
import android.text.InputType
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.PopupWindow
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** One of the site's bookmarks (M46.59); Raygun keeps them, the browser its own copy. */
internal class Bookmark(val url: String, var title: String) {
    val host: String get() = Uri.parse(url).host ?: url
}

/** The request's (or a kept) list: `[{url, title}]`. */
internal fun parseBookmarks(list: JSONArray?): MutableList<Bookmark> {
    val read = mutableListOf<Bookmark>()
    if (list == null) return read
    for (index in 0 until list.length()) {
        val item = list.optJSONObject(index) ?: continue
        val url = item.text("url") ?: continue
        if (read.none { it.url == url }) read += Bookmark(url, item.text("title") ?: Uri.parse(url).host ?: url)
    }
    return read
}

internal fun List<Bookmark>.json(): JSONArray = JSONArray().apply {
    forEach { put(org.json.JSONObject().put("url", it.url).put("title", it.title)) }
}

/** A site's icon, or its name's first letter in a round tile while there's none. */
internal fun Context.siteIcon(name: String, icon: Bitmap?, size: Int): View {
    if (icon != null) {
        return ImageView(this).apply {
            setImageBitmap(icon)
            scaleType = ImageView.ScaleType.FIT_CENTER
            layoutParams = LinearLayout.LayoutParams(dp(size), dp(size))
        }
    }
    return TextView(this).apply {
        text = name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "?"
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_PX, dp(size) * 0.5f)
        typeface = Typeface.DEFAULT_BOLD
        gravity = Gravity.CENTER
        includeFontPadding = false
        background = rounded(0x33FFFFFF, dp(size / 2).toFloat())
        layoutParams = LinearLayout.LayoutParams(dp(size), dp(size))
    }
}

/**
 * What shows from the tap until the first page paints: the site's icon, "Opening <name>…" and a
 * spinner. `iconUrl` is the site's icon through Raygun's cover cache (on this device's loopback),
 * read off the main thread; the name's letter shows until then.
 */
internal fun Context.loadingView(name: String, iconUrl: String?, main: Handler): FrameLayout {
    val root = FrameLayout(this).apply {
        setBackgroundColor(LOADING_BACKGROUND)
        isClickable = true
    }
    val column = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
    }
    val iconSlot = FrameLayout(this)
    iconSlot.addView(siteIcon(name, null, 64), FrameLayout.LayoutParams(dp(64), dp(64)))
    column.addView(iconSlot, LinearLayout.LayoutParams(dp(64), dp(64)))
    column.addView(TextView(this).apply {
        text = "Opening $name…"
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        typeface = Typeface.DEFAULT_BOLD
        gravity = Gravity.CENTER
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        setPadding(dp(24), dp(20), dp(24), dp(16))
    })
    column.addView(ProgressBar(this).apply {
        isIndeterminate = true
        indeterminateTintList = android.content.res.ColorStateList.valueOf(ACCENT)
    }, LinearLayout.LayoutParams(dp(32), dp(32)))
    root.addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    val address = iconUrl?.takeIf { isLoopback(it) }
    if (address != null) {
        thread(name = "raygun-site-icon") {
            val icon = fetchIcon(address) ?: return@thread
            main.post {
                if (root.parent == null && !root.isAttachedToWindow) return@post
                iconSlot.removeAllViews()
                iconSlot.addView(siteIcon(name, icon, 64), FrameLayout.LayoutParams(dp(64), dp(64)))
            }
        }
    }
    return root
}

/** The loading screen's colour: the bar's, opaque. */
internal const val LOADING_BACKGROUND = 0xFF202124.toInt()

private fun isLoopback(address: String): Boolean {
    val host = Uri.parse(address).host ?: return false
    return host == "127.0.0.1" || host == "localhost"
}

/** A small picture from Raygun's cover cache, as PNG/JPEG (never JPEG XL, which Android can't read). */
private fun fetchIcon(address: String): Bitmap? = runCatching {
    val connection = URL(address).openConnection() as HttpURLConnection
    connection.connectTimeout = 1500
    connection.readTimeout = 2000
    connection.setRequestProperty("Accept", "image/png,image/jpeg,image/gif,image/x-icon")
    try {
        if (connection.responseCode !in 200..299) return@runCatching null
        connection.inputStream.use { BitmapFactory.decodeStream(it) }
    } finally {
        connection.disconnect()
    }
}.getOrNull()

/**
 * The site's bookmarks in a small list under the menu button, like the tab list: each one's icon,
 * title and address; a tap opens it in the tab shown, a long press or its ⋮ offers Open in new tab,
 * Rename and Remove. Then "Bookmark this page" (or Edit) for the page shown.
 */
internal class BookmarkListPopup(
    private val context: Context,
    private val bookmarks: () -> List<Bookmark>,
    private val icon: (String) -> Bitmap?,
    private val currentMarked: () -> Boolean,
    private val onOpen: (Bookmark) -> Unit,
    private val onOpenNew: (Bookmark) -> Unit,
    private val onRename: (Bookmark) -> Unit,
    private val onRemove: (Bookmark) -> Unit,
    private val onMarkCurrent: () -> Unit,
) {
    private val rows = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private val scroll = object : ScrollView(context) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val most = minOf((context.resources.displayMetrics.heightPixels * 0.55f).toInt(), context.dp(60 * 7))
            super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(most, MeasureSpec.AT_MOST))
        }
    }.apply { addView(rows) }
    private val footer = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private val window: PopupWindow
    var onDismiss: (() -> Unit)? = null

    init {
        val panel = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(PANEL, context.dp(14).toFloat())
            setPadding(0, context.dp(6), 0, context.dp(6))
            addView(label(13f, bold = true).apply {
                text = "Bookmarks"
                alpha = 0.7f
                setPadding(context.dp(14), context.dp(6), context.dp(14), context.dp(6))
            })
            addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(View(context).apply { setBackgroundColor(0x22FFFFFF) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1).apply {
                topMargin = context.dp(4)
                bottomMargin = context.dp(4)
            })
            addView(footer, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        val width = minOf(context.resources.displayMetrics.widthPixels - context.dp(16), context.dp(340))
        window = PopupWindow(panel, width, ViewGroup.LayoutParams.WRAP_CONTENT, true).apply {
            elevation = context.dp(12).toFloat()
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            isOutsideTouchable = true
            setOnDismissListener { onDismiss?.invoke() }
        }
        fill()
    }

    fun show(anchor: View) {
        window.showAsDropDown(anchor, 0, 0, Gravity.END)
    }

    fun dismiss() {
        if (window.isShowing) window.dismiss()
    }

    fun refresh() = fill()

    private fun fill() {
        rows.removeAllViews()
        val list = bookmarks()
        if (list.isEmpty()) {
            rows.addView(label(14f).apply {
                text = "No bookmarks yet"
                alpha = 0.7f
                setPadding(context.dp(14), context.dp(12), context.dp(14), context.dp(12))
            })
        }
        list.forEach { bookmark ->
            rows.addView(row(bookmark), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        footer.removeAllViews()
        footer.addView(action(if (currentMarked()) "Edit bookmark for this page" else "Bookmark this page") {
            dismiss()
            onMarkCurrent()
        })
    }

    private fun label(size: Float, bold: Boolean = false): TextView = TextView(context).apply {
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        if (bold) typeface = Typeface.DEFAULT_BOLD
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
    }

    private fun ripple(view: View) {
        val ripple = TypedValue()
        context.theme.resolveAttribute(android.R.attr.selectableItemBackground, ripple, true)
        view.setBackgroundResource(ripple.resourceId)
        view.isClickable = true
        view.isFocusable = true
    }

    private fun row(bookmark: Bookmark): View {
        val line = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = context.dp(56)
            setPadding(context.dp(14), context.dp(2), context.dp(4), context.dp(2))
            contentDescription = bookmark.title
        }
        ripple(line)
        line.setOnClickListener {
            dismiss()
            onOpen(bookmark)
        }
        line.addView(context.siteIcon(bookmark.title, icon(bookmark.host), 24))
        val texts = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(context.dp(12), 0, 0, 0)
        }
        texts.addView(label(14f, bold = true).apply { text = bookmark.title })
        texts.addView(label(12f).apply {
            text = bookmark.url.removePrefix("https://").removePrefix("http://")
            alpha = 0.7f
        })
        line.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        lateinit var more: View
        more = context.iconButton(R.drawable.raygun_ic_more, "More for ${bookmark.title}", size = 40) { menu(more, bookmark) }
        line.addView(more)
        line.setOnLongClickListener {
            menu(more, bookmark)
            true
        }
        return line
    }

    private fun menu(anchor: View, bookmark: Bookmark) {
        val menu = PopupMenu(context, anchor)
        menu.menu.add(0, 1, 0, "Open in new tab")
        menu.menu.add(0, 2, 1, "Rename")
        menu.menu.add(0, 3, 2, "Remove")
        menu.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> {
                    dismiss()
                    onOpenNew(bookmark)
                }
                2 -> {
                    dismiss()
                    onRename(bookmark)
                }
                3 -> {
                    onRemove(bookmark)
                    fill()
                }
            }
            true
        }
        menu.show()
    }

    private fun action(text: String, onClick: () -> Unit): View = label(14f, bold = true).apply {
        this.text = text
        minimumHeight = context.dp(48)
        gravity = Gravity.CENTER_VERTICAL
        setPadding(context.dp(14), 0, context.dp(14), 0)
        ripple(this)
        setOnClickListener { onClick() }
    }
}

/**
 * A bookmark's sheet: its name to edit, Save, and Remove (Cancel for one being added). The
 * keyboard opens on the name.
 */
internal fun Context.bookmarkPanel(
    bookmark: Bookmark,
    onSave: (String) -> Unit,
    onRemove: () -> Unit,
    onCancel: () -> Unit,
): LinearLayout {
    val panel = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded(PANEL, dp(20).toFloat())
        setPadding(dp(20), dp(20), dp(20), dp(16))
        isClickable = true
    }
    panel.addView(TextView(this).apply {
        text = "Bookmark"
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        alpha = 0.7f
    })
    panel.addView(TextView(this).apply {
        text = bookmark.url
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        alpha = 0.7f
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, dp(4), 0, dp(10))
    })
    val name = EditText(this).apply {
        setText(bookmark.title)
        setSelection(text.length)
        setTextColor(Color.WHITE)
        setHintTextColor(0x99FFFFFF.toInt())
        hint = "Name"
        isSingleLine = true
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        imeOptions = EditorInfo.IME_ACTION_DONE
        backgroundTintList = android.content.res.ColorStateList.valueOf(ACCENT)
        setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_DONE) {
                onSave(text.toString())
                true
            } else {
                false
            }
        }
    }
    panel.addView(name, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    val buttons = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.END
        setPadding(0, dp(14), 0, 0)
    }
    buttons.addView(pill("Remove") { onRemove() }.apply { background = rounded(0x22FFFFFF, dp(20).toFloat()) })
    buttons.addView(pill(getString(android.R.string.cancel)) { onCancel() }.apply { background = rounded(0x22FFFFFF, dp(20).toFloat()) })
    buttons.addView(pill("Save", filled = true) { onSave(name.text.toString()) })
    panel.addView(buttons)
    name.post {
        name.requestFocus()
        val keyboard = getSystemService(android.view.inputmethod.InputMethodManager::class.java)
        keyboard?.showSoftInput(name, 0)
    }
    return panel
}
