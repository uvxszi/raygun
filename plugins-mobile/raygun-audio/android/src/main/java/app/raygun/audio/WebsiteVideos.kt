package app.raygun.audio

import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.InputType
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/** Videos kept of one frame, at most, and addresses of one video. */
private const val MAX_VIDEOS = 20
private const val MAX_VIDEO_SOURCES = 8
private const val MAX_VIDEO_STREAMS = 8

/** Signed addresses of videos are long. */
private const val MAX_VIDEO_ADDRESS = 4096

/** Raygun looks at a video for about this long at most, ms; without a word by then it isn't running. */
private const val LOOK_MOST_MS = 40_000L

/** An address a video plays from. */
internal class VideoSource(val url: String, val label: String, val mime: String)

/**
 * A video on a page, as the page's script describes it (`page_videos.js`), checked: only web
 * addresses, cut to lengths that can be shown. Raygun looks at the addresses itself.
 */
internal class PageVideo(
    /** The frame it's in, and its number there. */
    val frame: String,
    val id: Int,
    /** The frame's address. */
    val page: String,
    val title: String,
    val sources: List<VideoSource>,
    /** Playlists the frame loaded, the newest first. */
    val streams: List<String>,
    /** A whole file the page made itself: its `blob:` address, type and size. */
    val blob: String?,
    val blobType: String,
    val blobSize: Double,
    val width: Int,
    val height: Int,
    val seconds: Double?,
    val live: Boolean,
    val protected: Boolean,
    val playing: Boolean,
    val area: Double,
    /** The site has no address for it until it's played. */
    val waiting: Boolean = false,
) {
    /** Whether there's something Raygun can look at; without it a hold stays the page's own. */
    val reachable: Boolean
        get() = !protected && (sources.isNotEmpty() || streams.isNotEmpty() || blob != null)

    /** This video with playlists the browser itself saw the tab load, when the page knew of nothing. */
    fun with(noted: List<String>): PageVideo = if (noted.isEmpty() || live || waiting || sources.isNotEmpty() || streams.isNotEmpty() || blob != null) {
        this
    } else {
        PageVideo(
            frame, id, page, title, sources, noted.take(MAX_VIDEO_STREAMS), blob, blobType, blobSize,
            width, height, seconds, live, protected, playing, area,
        )
    }

    /** Whether it's a file the page made and nothing Raygun can ask for itself. */
    val madeByPage: Boolean
        get() = blob != null && sources.isEmpty() && streams.isEmpty()

    /** What a list says under its title: "720p · 12:34 · example.org". */
    val details: String
        get() = listOfNotNull(
            if (height > 0) "${minOf(width, height).takeIf { it > 0 } ?: height}p" else null,
            if (live) "Live" else seconds?.let(VideoWords::length),
            Uri.parse(page).host,
        ).joinToString(" · ")

    /** The question to Raygun ("what can it be saved as"), each address with its cookies. */
    fun ask(ticket: String, userAgent: String, cookies: (String) -> String?): JSONObject {
        val address = { url: String, label: String, mime: String ->
            JSONObject().put("url", url).put("label", label).put("mime", mime).put("cookies", cookies(url) ?: JSONObject.NULL)
        }
        return JSONObject()
            .put("ticket", ticket)
            .put("page", page)
            .put("userAgent", userAgent)
            .put("sources", JSONArray(sources.map { address(it.url, it.label, it.mime) }))
            .put("streams", JSONArray(streams.map { address(it, "", "") }))
            .put("seconds", seconds ?: JSONObject.NULL)
            .put("width", width)
            .put("height", height)
            .put("live", live)
            .put("protected", protected)
    }
}

/** Words and names, apart from views (tested on the JVM). */
internal object VideoWords {
    /** For a player that has no address for its video until it's played. */
    const val PLAY_FIRST = "Play a video on the page first, then you can download it"
    const val PROTECTED = "This video is protected, so it can't be downloaded"

    /** `1:02:03`, `4:05`. */
    fun length(seconds: Double): String {
        val whole = Math.round(seconds)
        val hours = whole / 3600
        val minutes = whole / 60 % 60
        val rest = whole % 60
        return if (hours > 0) {
            String.format(Locale.ROOT, "%d:%02d:%02d", hours, minutes, rest)
        } else {
            String.format(Locale.ROOT, "%d:%02d", minutes, rest)
        }
    }

    /** Whether an address names a playlist (HLS, DASH) in its path. */
    fun playlist(address: String): Boolean {
        val path = address.substringBefore('#').substringBefore('?').lowercase()
        return PLAYLISTS.any { ending -> path.contains(ending) && !path.substringAfterLast(ending).take(1).any(Char::isLetterOrDigit) }
    }

    /**
     * What a file the page made itself can be saved as, in the words Raygun uses for the others:
     * its extension, then (id, label, extension, sound only) of each format, the file as it is first.
     */
    fun madeFormats(mime: String): List<Format> {
        val own = when (mime.substringBefore(';').trim().lowercase()) {
            "video/webm" -> "webm"
            "video/x-matroska" -> "mkv"
            "video/quicktime" -> "mov"
            else -> "mp4"
        }
        val first = Format("original", if (own == "webm") "WebM" else own.uppercase(), own, false)
        return listOf(first) + listOf(
            Format("mp4", "MP4", "mp4", false),
            Format("mkv", "MKV", "mkv", false),
            Format("m4a", "M4A", "m4a", true),
            Format("mp3", "MP3", "mp3", true),
        ).filter { it.extension != own }
    }

    class Format(val id: String, val label: String, val extension: String, val sound: Boolean)

    private val PLAYLISTS = listOf(".m3u8", ".mpd")

    /** Two addresses of one page, whatever follows `?` or `#`. */
    fun samePage(a: String, b: String): Boolean =
        a.substringBefore('#').substringBefore('?') == b.substringBefore('#').substringBefore('?')
}

private fun JSONObject.count(key: String): Int = optInt(key, 0).coerceIn(0, 20_000)

private fun JSONObject.webAddress(key: String): String? =
    text(key)?.trim()?.takeIf { it.length <= MAX_VIDEO_ADDRESS && isWebAddress(it) }

/** One video of a page's message; null for one that says nothing usable. */
internal fun parseVideo(item: JSONObject?, frame: String, page: String): PageVideo? {
    if (item == null) return null
    val sources = ArrayList<VideoSource>()
    val listed = item.optJSONArray("sources")
    for (index in 0 until minOf(listed?.length() ?: 0, MAX_VIDEO_SOURCES)) {
        val source = listed?.optJSONObject(index) ?: continue
        val url = source.webAddress("url") ?: continue
        sources.add(VideoSource(url, source.text("label")?.take(40).orEmpty(), source.text("mime")?.take(100).orEmpty()))
    }
    return PageVideo(
        frame = frame,
        id = item.optInt("id"),
        page = page,
        title = item.text("title")?.trim()?.take(200).orEmpty(),
        sources = sources,
        streams = item.optJSONArray("streams").strings(MAX_VIDEO_STREAMS)
            .filter { it.length <= MAX_VIDEO_ADDRESS && isWebAddress(it) },
        blob = item.text("blob")?.takeIf { it.startsWith("blob:") && it.length <= MAX_VIDEO_ADDRESS },
        blobType = item.text("blobType")?.take(100).orEmpty(),
        blobSize = item.optDouble("blobSize", 0.0).takeIf { it.isFinite() && it > 0 } ?: 0.0,
        width = item.count("width"),
        height = item.count("height"),
        seconds = if (item.isNull("seconds")) null else item.optDouble("seconds").takeIf { it.isFinite() && it > 0 },
        live = item.optBoolean("live"),
        protected = item.optBoolean("protected"),
        playing = item.optBoolean("playing"),
        area = item.optDouble("area", 0.0).takeIf { it.isFinite() } ?: 0.0,
        waiting = item.optBoolean("waiting") && sources.isEmpty(),
    )
}

/** The videos a tab's page has, by frame, and the one under the last finger that came down. */
internal class PageVideos {
    private val frames = LinkedHashMap<String, List<PageVideo>>()

    /** Frames with a video that has no address until it's played. */
    private val waitingIn = HashSet<String>()

    /** Whether the page has a video that must be played before there's anything to download. */
    val waiting: Boolean
        get() = waitingIn.isNotEmpty()

    /** Playlists the tab asked for, the newest first (heard off the main thread). */
    private val noted = ArrayList<String>()

    var touched: PageVideo? = null
        private set
    private var touchedAt = 0L

    /** An address the tab asked for: a playlist is kept, for players whose page didn't say. */
    fun note(address: String) {
        if (address.length > MAX_VIDEO_ADDRESS || !VideoWords.playlist(address)) return
        synchronized(noted) {
            noted.remove(address)
            noted.add(0, address)
            if (noted.size > MAX_VIDEOS) noted.removeAt(noted.size - 1)
        }
    }

    private fun filled(video: PageVideo): PageVideo = video.with(synchronized(noted) { noted.toList() })

    /** The frame's address when its origin is the message's own, else that origin. */
    private fun pageOf(message: JSONObject, origin: Uri, shown: String): String {
        val said = message.webAddress("page")
        if (said != null && originOf(Uri.parse(said)) == originOf(origin)) return said
        return origin.toString().takeIf { isWebAddress(it) } ?: shown
    }

    /** A frame's videos (`videos`), said again whenever they change; none takes the frame out. */
    fun report(message: JSONObject, origin: Uri, shown: String) {
        val frame = message.text("frame")?.take(64) ?: return
        val page = pageOf(message, origin, shown)
        val list = message.optJSONArray("videos")
        val videos = (0 until minOf(list?.length() ?: 0, MAX_VIDEOS)).mapNotNull { parseVideo(list?.optJSONObject(it), frame, page) }
        frames.remove(frame)
        if (videos.isNotEmpty()) frames[frame] = videos
        while (frames.size > 32) frames.remove(frames.keys.first())
        if (!message.optBoolean("waiting")) waitingIn.remove(frame) else if (waitingIn.size < 32) waitingIn.add(frame)
    }

    /** A finger came down on a video (`videoTouch`), or on a cover over a frame with one. */
    fun touch(message: JSONObject, origin: Uri, shown: String) {
        val frame = message.text("frame")?.take(64) ?: return
        val inFrame = message.webAddress("inFrame")
        touched = if (inFrame != null) {
            list().firstOrNull { VideoWords.samePage(it.page, inFrame) }
        } else {
            parseVideo(message.optJSONObject("video"), frame, pageOf(message, origin, shown))
        }
        touchedAt = SystemClock.uptimeMillis()
    }

    /** The video the finger that came down at `since` is on, when there's something to download. */
    fun held(since: Long): PageVideo? = touched?.takeIf { touchedAt >= since }?.let(::filled)?.takeIf { it.reachable }

    /** Whether that finger is on a video that has to be played first. */
    fun heldWaiting(since: Long): Boolean = touchedAt >= since && touched?.waiting == true

    /** Whether that finger is on a video its site protects (DRM): it's never downloaded. */
    fun heldProtected(since: Long): Boolean = touchedAt >= since && touched?.protected == true

    /** The one playing first, then the largest. */
    fun list(): List<PageVideo> =
        frames.values.flatten().map(::filled).sortedWith(compareByDescending<PageVideo> { it.playing }.thenByDescending { it.area })

    fun clear() {
        frames.clear()
        waitingIn.clear()
        touched = null
        synchronized(noted) { noted.clear() }
    }
}

/** A row of the Downloads panel for a video on the page: its title, what it is, Download. */
internal fun Context.videoRow(video: PageVideo, onDownload: () -> Unit): View = LinearLayout(this).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = android.view.Gravity.CENTER_VERTICAL
    setPadding(0, dp(8), dp(8), dp(8))
    val name = video.title.ifBlank { "Video" }
    addView(
        LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            addView(sheetText(15f, bold = true).apply { text = name })
            addView(sheetText(13f).apply {
                text = video.details
                alpha = 0.75f
            })
        },
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    addView(pill("Download", filled = true) { onDownload() }.apply { contentDescription = "Download $name" })
}

/**
 * The sheet for one video: its name (to change), length and site, the qualities Raygun found and
 * the formats each can be saved in, and where it goes. It opens at once and fills in when Raygun
 * answers ([answer]); `onDownload` gets the request and whether to pick a folder.
 */
internal class VideoSheet(
    private val activity: Activity,
    val video: PageVideo,
    val ticket: String,
    private val userAgent: String,
    private val cookies: (String) -> String?,
    private val onDownload: (request: JSONObject, pickFolder: Boolean) -> Unit,
    private val onClose: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var answer: JSONObject? = null
    private var quality = 0
    private var format = "mp4"

    private val name = EditText(activity).apply {
        setText(video.title.ifBlank { "Video" })
        setTextColor(android.graphics.Color.WHITE)
        setHintTextColor(0x99FFFFFF.toInt())
        hint = "Name"
        contentDescription = "Name"
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        imeOptions = EditorInfo.IME_ACTION_DONE
        background = rounded(0x22FFFFFF, activity.dp(12).toFloat())
        setPadding(activity.dp(12), activity.dp(10), activity.dp(12), activity.dp(10))
        setSelectAllOnFocus(true)
    }
    private val details = activity.sheetText(13f).apply { alpha = 0.7f }
    private val options = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private val buttons = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }

    val panel: View = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded(PANEL, activity.dp(20).toFloat())
        setPadding(activity.dp(20), activity.dp(20), activity.dp(20), activity.dp(16))
        isClickable = true
        val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        column.addView(activity.sheetText(13f).apply {
            text = "Download video"
            alpha = 0.7f
        })
        column.addView(name, wide(8))
        column.addView(details, wide(8))
        column.addView(options, wide(4))
        val most = { (resources.displayMetrics.heightPixels * 0.5f).toInt() }
        addView(ShortScroll(activity, most).apply { addView(column) }, wide(0))
        addView(buttons, wide(8))
    }

    init {
        details.text = video.details
        if (video.madeByPage) answer(madeByPage()) else looking()
        main.postDelayed({
            if (answer == null) refuse("Raygun didn't answer. Open Raygun, then try again")
        }, LOOK_MOST_MS)
    }

    /** The answer for a file the page made itself: only this page can read it. */
    private fun madeByPage(): JSONObject {
        val formats = VideoWords.madeFormats(video.blobType)
        val height = minOf(video.width, video.height)
        val quality = JSONObject()
            .put("label", if (height > 0) "${height}p" else "Original quality")
            .put("size", if (video.blobSize > 0) android.text.format.Formatter.formatShortFileSize(activity, video.blobSize.toLong()) else JSONObject.NULL)
            .put("bytes", if (video.blobSize > 0) video.blobSize else JSONObject.NULL)
            .put("pick", JSONObject().put("kind", "file").put("url", video.blob).put("extension", formats.first().extension))
            .put(
                "formats",
                JSONArray(formats.map {
                    JSONObject().put("id", it.id).put("label", it.label).put("extension", it.extension).put("sound", it.sound)
                }),
            )
        return JSONObject().put("qualities", JSONArray(listOf(quality))).put("chosen", 0)
    }

    private fun wide(top: Int): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = activity.dp(top)
        }

    private fun looking() {
        options.removeAllViews()
        options.addView(
            LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = android.view.Gravity.CENTER_VERTICAL
                addView(ProgressBar(activity).apply {
                    indeterminateTintList = ColorStateList.valueOf(ACCENT)
                }, LinearLayout.LayoutParams(activity.dp(24), activity.dp(24)))
                addView(activity.sheetText(14f).apply { text = "Looking at the video…" }, wide(0).apply { marginStart = activity.dp(12) })
            },
            wide(12),
        )
        showButtons(ready = false)
    }

    private fun refuse(reason: String) {
        answer = JSONObject()
        options.removeAllViews()
        options.addView(activity.sheetText(15f).apply {
            text = reason
            maxLines = 6
        }, wide(12))
        showButtons(ready = false)
    }

    /** Raygun's word on this video. */
    fun answer(said: JSONObject) {
        main.removeCallbacksAndMessages(null)
        said.text("error")?.let { return refuse(it) }
        val qualities = said.optJSONArray("qualities")
        if (qualities == null || qualities.length() == 0) return refuse("Raygun found nothing to download here")
        answer = said
        quality = said.optInt("chosen").coerceIn(0, qualities.length() - 1)
        format = formats().firstOrNull()?.text("id") ?: "mp4"
        val seconds = said.optDouble("seconds").takeIf { it.isFinite() && it > 0 } ?: video.seconds
        details.text = listOfNotNull(seconds?.let(VideoWords::length), Uri.parse(video.page).host).joinToString(" · ")
        showOptions()
        showButtons(ready = true)
    }

    private fun chosen(): JSONObject? = answer?.optJSONArray("qualities")?.optJSONObject(quality)

    private fun formats(): List<JSONObject> {
        val list = chosen()?.optJSONArray("formats") ?: return emptyList()
        return (0 until list.length()).mapNotNull { list.optJSONObject(it) }
    }

    private fun showOptions() {
        options.removeAllViews()
        val qualities = answer?.optJSONArray("qualities") ?: return
        group("Quality")
        val pills = PillRows(activity)
        for (index in 0 until qualities.length()) {
            val item = qualities.optJSONObject(index) ?: continue
            val words = listOfNotNull(item.text("label"), item.text("size")).joinToString(" · ")
            pills.addView(option(words, index == quality) {
                val before = format
                quality = index
                // The format stays when the other quality has it too.
                val offered = formats().mapNotNull { it.text("id") }
                format = if (before in offered) before else offered.firstOrNull() ?: "mp4"
                showOptions()
            })
        }
        options.addView(pills, wide(8))
        group("Save as")
        val kinds = PillRows(activity)
        formats().forEach { item ->
            val id = item.text("id") ?: return@forEach
            val label = item.text("label").orEmpty()
            kinds.addView(option(if (item.optBoolean("sound")) "$label · sound only" else label, id == format) {
                format = id
                showOptions()
            })
        }
        options.addView(kinds, wide(8))
    }

    private fun group(text: String) {
        options.addView(activity.sheetText(13f, bold = true).apply { this.text = text }, wide(14))
    }

    private fun option(text: String, on: Boolean, onClick: () -> Unit): TextView = activity.pill(text, filled = on) { onClick() }.apply {
        if (!on) background = rounded(0x22FFFFFF, activity.dp(20).toFloat())
        isSelected = on
    }

    private fun showButtons(ready: Boolean) {
        buttons.removeAllViews()
        val button = { text: String, filled: Boolean, action: () -> Unit ->
            buttons.addView(
                activity.pill(text, filled) { action() }.apply {
                    if (!filled) background = rounded(0x22FFFFFF, activity.dp(24).toFloat())
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, activity.dp(48)).apply { topMargin = activity.dp(10) },
            )
        }
        if (ready) {
            button("Download to Download/Raygun", true) { request()?.let { onDownload(it, false) } }
            button("Choose folder…", false) { request()?.let { onDownload(it, true) } }
        }
        button(activity.let { if (ready) it.getString(android.R.string.cancel) else "Close" }, false) { onClose() }
    }

    /** The download as Raygun takes it. */
    private fun request(): JSONObject? {
        val picked = chosen() ?: return null
        val pick = picked.optJSONObject("pick") ?: return null
        val extension = formats().firstOrNull { it.text("id") == format }?.text("extension") ?: "mp4"
        val title = name.text.toString().trim().ifBlank { video.title.ifBlank { "Video" } }
        val sent = JSONObject()
        val addresses = listOfNotNull(pick.text("url"), pick.text("audio")) + video.streams + video.sources.map { it.url }
        addresses.forEach { address ->
            val host = Uri.parse(address).host ?: return@forEach
            if (!sent.has(host)) cookies(address)?.let { sent.put(host, it) }
        }
        return JSONObject()
            .put("url", pick.text("url"))
            .put("userAgent", userAgent)
            .put("referer", video.page)
            .put("name", title)
            .put("shownName", "$title.$extension")
            .put("size", picked.opt("bytes") ?: JSONObject.NULL)
            .put("video", JSONObject().put("pick", pick).put("format", format).put("cookies", sent))
    }

    /** The sheet went: nothing waits any more. */
    fun closed() {
        main.removeCallbacksAndMessages(null)
    }
}
