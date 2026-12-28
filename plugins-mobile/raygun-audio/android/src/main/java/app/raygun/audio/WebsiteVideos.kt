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
import androidx.webkit.JavaScriptReplyProxy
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
internal class VideoSource(val url: String, val label: String, val mime: String, val bytes: Long? = null)

/**
 * A video on a page, as the page's script describes it (`page_videos.js`), checked: only web
 * addresses, cut to lengths that can be shown. Raygun looks at the addresses itself.
 */
internal data class PageVideo(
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
    val preview: String? = null,
    val version: Int = 0,
    val tracks: List<VideoSource> = emptyList(),
    val record: String? = null,
    val muted: Boolean = false,
    val image: Boolean = false,
    val inline: Boolean = false,
    val imageType: String? = null,
) {
    /** Whether there's something Raygun can look at; without it a hold stays the page's own. */
    val reachable: Boolean
        get() = !protected && (sources.isNotEmpty() || streams.isNotEmpty() || tracks.isNotEmpty() || blob != null || record != null)

    /** This video with playlists the browser itself saw the tab load, when the page knew of nothing. */
    fun with(noted: List<String>): PageVideo = if (noted.isEmpty() || image || live || waiting || protected ||
        sources.isNotEmpty() || streams.isNotEmpty() || blob != null || tracks.isNotEmpty()
    ) this else copy(streams = noted.take(MAX_VIDEO_STREAMS))

    /** Whether it's a file the page made and nothing Raygun can ask for itself. */
    val madeByPage: Boolean
        get() = blob != null && sources.isEmpty() && streams.isEmpty()

    /** What a list says under its title: "720p · 12:34 · example.org". */
    val details: String
        get() = listOfNotNull(
            if (playing) "Playing" else null,
            if (image && imageType == "image/gif") "GIF" else null,
            if (image && width > 0 && height > 0) "${width}×$height" else if (height > 0) "${minOf(width, height).takeIf { it > 0 } ?: height}p" else null,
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
            .put("tracks", JSONArray(tracks.map { address(it.url, "", it.mime).put("bytes", it.bytes) }))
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

    /** Chromium's full-screen controls may consume the page's own touch event. */
    fun fullScreen(videos: List<PageVideo>): List<PageVideo> =
        videos.filter { it.playing }.takeIf { it.size == 1 } ?: videos

    /** A site may reuse a player for the next clip mid-gesture. Only presentation metadata
     * such as current playback state, preview and dimensions may change under the finger. */
    fun sameSelection(before: List<PageVideo>, after: List<PageVideo>): Boolean =
        before.isNotEmpty() && before.size == after.size && before.all { old ->
            after.any { fresh ->
                old.frame == fresh.frame && old.id == fresh.id && old.version == fresh.version &&
                    old.page.substringBefore('#') == fresh.page.substringBefore('#') &&
                    old.protected == fresh.protected && old.blob == fresh.blob &&
                    old.sources.map { it.url } == fresh.sources.map { it.url }
            }
        }

    /** A native hit can only select a player already reported by the page. */
    fun atPoint(videos: List<PageVideo>, hit: JSONObject): List<PageVideo> {
        hit.webAddress("inFrame")?.let { return inFrame(videos, it) }
        val frame = hit.text("frame") ?: return emptyList()
        val id = hit.optInt("id", -1)
        return videos.filter { it.frame == frame && it.id == id }
    }

    /** Prefer the actual clip in a list of frames sharing one embed URL with different queries. */
    fun inFrame(videos: List<PageVideo>, frame: String): List<PageVideo> {
        val candidates = videos.filter { samePage(it.page, frame) }
        return candidates.filter { it.page.substringBefore('#') == frame.substringBefore('#') }.ifEmpty { candidates }
    }
}

private fun JSONObject.count(key: String): Int = optInt(key, 0).coerceIn(0, 20_000)

/** Only media links that can be sent to the native HTTP downloader. */
private fun mediaAddress(value: String): Boolean {
    if (value.length > MAX_VIDEO_ADDRESS || !(value.startsWith("https://") || value.startsWith("http://"))) return false
    val uri = runCatching { java.net.URI(value) }.getOrNull() ?: return false
    return !uri.host.isNullOrEmpty() && uri.rawUserInfo == null
}

private fun JSONObject.webAddress(key: String): String? = text(key)?.trim()?.takeIf(::mediaAddress)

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
    val tracks = item.optJSONArray("tracks")
    val complete = (0 until (tracks?.length() ?: 0).coerceAtMost(2)).mapNotNull { index ->
        val track = tracks?.optJSONObject(index) ?: return@mapNotNull null
        val url = track.webAddress("url") ?: return@mapNotNull null
        val bytes = track.optLong("bytes").takeIf { it >= 512 } ?: return@mapNotNull null
        VideoSource(url, "", track.text("mime").orEmpty(), bytes)
    }
    val protected = item.optBoolean("protected")
    val image = item.optBoolean("image")
    if (image && sources.isEmpty() && !item.optBoolean("inline")) return null
    return PageVideo(
        frame = frame,
        version = item.optInt("version"),
        muted = item.optBoolean("muted"),
        record = item.text("record")?.takeIf { !image && !protected && it in listOf("mp4", "webm") },
        tracks = complete.takeIf { !protected && it.size == tracks?.length() }.orEmpty(),
        image = image,
        inline = item.optBoolean("inline"),
        imageType = item.text("imageType")?.takeIf { it.startsWith("image/") && it.length <= 32 && it.none(Char::isISOControl) },
        id = item.optInt("id"),
        page = page,
        title = item.text("title")?.trim()?.take(200).orEmpty(),
        sources = sources,
        streams = item.optJSONArray("streams").strings(MAX_VIDEO_STREAMS)
            .filter(::mediaAddress),
        blob = item.text("blob")?.takeIf { !image && !protected && it.startsWith("blob:") && it.length <= MAX_VIDEO_ADDRESS },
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
        preview = item.text("preview")?.takeIf { it.length == 48 * 27 * 4 && !item.optBoolean("protected") },
    )
}

/** The videos a tab's page has, by frame, and the one under the last finger that came down. */
internal class PageVideos {
    private val frames = LinkedHashMap<String, List<PageVideo>>()
    private val pictures = LinkedHashMap<String, List<PageVideo>>()
    private val ports = LinkedHashMap<String, JavaScriptReplyProxy>()

    fun port(frame: String): JavaScriptReplyProxy? = ports[frame]

    fun remember(message: JSONObject, reply: JavaScriptReplyProxy) {
        val frame = message.text("frame")?.take(64) ?: return
        ports.remove(frame)
        ports[frame] = reply
        while (ports.size > 32) ports.remove(ports.keys.first())
    }

    fun images(): List<PageVideo> = pictures.values.toList().asReversed().flatten()
        .distinctBy { it.sources.firstOrNull()?.url ?: "${it.frame}:${it.id}" }.take(24)

    /** Frames with a video that has no address until it's played. */
    private val waitingIn = HashSet<String>()

    /** Whether the page has a video that must be played before there's anything to download. */
    val waiting: Boolean
        get() = waitingIn.isNotEmpty()

    /** Playlists the tab asked for, the newest first (heard off the main thread). */
    private val noted = ArrayList<String>()

    private var touched: PageVideo? = null
    private var touchedFrame: String? = null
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
        val images = message.optString("type") == "images"
        val list = message.optJSONArray(if (images) "images" else "videos")
        val videos = (0 until minOf(list?.length() ?: 0, if (images) 24 else MAX_VIDEOS))
            .mapNotNull { parseVideo(list?.optJSONObject(it), frame, page) }
            .filter { it.image == images }
        if (images) {
            pictures.remove(frame)
            if (videos.isNotEmpty()) pictures[frame] = videos
            while (pictures.size > 32) pictures.remove(pictures.keys.first())
            return
        }
        // A direct touch carries a snapshot. Drop it if the frame no longer has that clip.
        touched?.takeIf { it.frame == frame }?.let { old ->
            touched = videos.firstOrNull { it.id == old.id && it.version == old.version }
        }
        frames.remove(frame)
        if (videos.isNotEmpty()) frames[frame] = videos
        while (frames.size > 32) frames.remove(frames.keys.first())
        if (!message.optBoolean("waiting")) waitingIn.remove(frame) else if (waitingIn.size < 32) waitingIn.add(frame)
    }

    private var pointAt = 0L
    private var point: JSONObject? = null

    fun playerAt(press: Long, hit: JSONObject) {
        pointAt = press
        point = hit
    }

    private fun atPoint(since: Long): List<PageVideo> {
        val hit = point?.takeIf { pointAt == since } ?: return emptyList()
        return VideoWords.atPoint(list(), hit)
    }

    /** A real link never produces a player hit. WebView may still remember the previous link. */
    fun staleLink(link: String?, top: String?, since: Long): Boolean =
        link != null && link == top && atPoint(since).isNotEmpty()

    /** A finger came down on a video (`videoTouch`), or on a cover over a frame with one. */
    fun touch(message: JSONObject, origin: Uri, shown: String) {
        val frame = message.text("frame")?.take(64) ?: return
        touchedFrame = message.webAddress("inFrame")
        touched = parseVideo(message.optJSONObject("video"), frame, pageOf(message, origin, shown))
            ?.takeUnless { it.image }
        touchedAt = SystemClock.uptimeMillis()
    }

    /** Resolve an embedded player at hold time. The frame may have just reported its videos.
     * Distinguish two embeds that select different clips via the query string. */
    fun held(since: Long): List<PageVideo> {
        if (touchedAt < since) return atPoint(since)
        touched?.let { return listOf(filled(it)) }
        val frame = touchedFrame ?: return emptyList()
        return VideoWords.inFrame(list(), frame)
    }

    /** The one playing first, then the largest. */
    fun list(): List<PageVideo> =
        frames.values.flatten().map(::filled).sortedWith(compareByDescending<PageVideo> { it.playing }.thenByDescending { it.area })

    fun clear() {
        frames.clear()
        pictures.clear()
        ports.clear()
        waitingIn.clear()
        touched = null
        touchedFrame = null
        touchedAt = 0L
        pointAt = 0L
        point = null
        synchronized(noted) { noted.clear() }
    }
}

/** A row of the Downloads panel for a video on the page: its title, what it is, Download. */
internal fun Context.videoRow(video: PageVideo, onDownload: () -> Unit): View = LinearLayout(this).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = android.view.Gravity.CENTER_VERTICAL
    setPadding(0, dp(8), dp(8), dp(8))
    val name = video.title.ifBlank { if (video.image) "Image" else "Video" }
    video.preview?.let { encoded ->
        val bytes = runCatching { android.util.Base64.decode(encoded, android.util.Base64.NO_WRAP) }.getOrNull()
        if (bytes != null && bytes.size == 48 * 27 * 3) {
            val pixels = IntArray(48 * 27) { i ->
                val p = i * 3
                android.graphics.Color.rgb(bytes[p].toInt() and 255, bytes[p + 1].toInt() and 255, bytes[p + 2].toInt() and 255)
            }
            addView(android.widget.ImageView(context).apply {
                setImageBitmap(android.graphics.Bitmap.createBitmap(pixels, 48, 27, android.graphics.Bitmap.Config.ARGB_8888))
            }, LinearLayout.LayoutParams(dp(64), dp(36)).apply { marginEnd = dp(8) })
        }
    }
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
    private var allowRecording = false
    private var recordMode: String? = null
    private var recordingAudio = if (video.muted) "silent" else "player"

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
        // On a short phone or in landscape, the extra recording controls and
        // folder actions need to scroll together so every button is reachable.
        column.addView(buttons, wide(8))
        addView(android.widget.ScrollView(activity).apply { addView(column) }, wide(0))
    }

    init {
        details.text = video.details
        when {
            video.protected -> refuse(VideoWords.PROTECTED)
            video.madeByPage -> answer(madeByPage())
            video.sources.isEmpty() && video.streams.isEmpty() && video.tracks.isEmpty() && video.record != null -> {
                allowRecording = true
                answer = JSONObject()
                recordOptions()
            }
            else -> looking()
        }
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
        allowRecording = video.record != null && !video.protected && !said.optBoolean("recordBlocked")
        said.text("error")?.let {
            if (!allowRecording) return refuse(it)
            answer = said
            return recordOptions()
        }
        val qualities = said.optJSONArray("qualities")
        if (qualities == null || qualities.length() == 0) return refuse("Raygun found nothing to download here")
        answer = said
        quality = said.optInt("chosen").coerceIn(0, qualities.length() - 1)
        format = said.text("lastFormat")?.takeIf { last -> formats().any { it.text("id") == last } }
            ?: formats().firstOrNull()?.text("id") ?: "mp4"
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
            val audioOnly = formats().any { it.text("id") == format && it.optBoolean("sound") }
            val words = listOfNotNull(item.text("label"), item.text("size")?.takeUnless { audioOnly }).joinToString(" · ")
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

    private fun recordOptions() {
        val extension = video.record ?: return
        if (!allowRecording) return
        val canRestart = !video.live && video.seconds != null
        recordMode = recordMode ?: if (canRestart) "start" else "here"
        details.text = video.details
        options.removeAllViews()
        group("Record playback · " + if (extension == "mp4") "MP4" else "WebM")
        options.addView(activity.sheetText(14f).apply {
            text = "Keep the page open to record in real time. Recording ends with the clip, or tap Stop and save in Downloads."
            maxLines = 8
        }, wide(8))
        val positions = PillRows(activity)
        if (canRestart) positions.addView(option("From start", recordMode == "start") {
            recordMode = "start"
            recordOptions()
        })
        positions.addView(option("From here", recordMode == "here") {
            recordMode = "here"
            recordOptions()
        })
        options.addView(positions, wide(8))
        if (video.muted) {
            group("The player is muted")
            val sound = PillRows(activity)
            sound.addView(option("Video only", recordingAudio == "silent") {
                recordingAudio = "silent"
                recordOptions()
            })
            sound.addView(option("Turn on player sound", recordingAudio == "unmute") {
                recordingAudio = "unmute"
                recordOptions()
            })
            options.addView(sound, wide(8))
            if (recordingAudio == "unmute") options.addView(activity.sheetText(13f).apply {
                text = "The player will be audible while recording. It will mute again afterwards."
                maxLines = 4
            }, wide(4))
        }
        showButtons(ready = true)
    }

    private fun recording(mode: String): JSONObject? {
        val extension = video.record ?: return null
        val title = name.text.toString().trim().ifBlank { video.title.ifBlank { "Video" } }
        val url = "blob:raygun-player"
        val pick = JSONObject().put("kind", "file").put("url", url).put("extension", extension)
        return JSONObject().put("url", url).put("referer", video.page).put("name", title)
            .put("shownName", "$title.$extension").put("recordMode", mode).put("recordAudio", recordingAudio)
            .put("video", JSONObject().put("pick", pick).put("quality", "Recorded playback").put("format", "original"))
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
        if (ready && recordMode != null) {
            button("Record to Download/Raygun", true) { request()?.let { onDownload(it, false) } }
            button("Choose folder…", false) { request()?.let { onDownload(it, true) } }
            if (chosen() != null) button("Back to download options", false) {
                recordMode = null
                showOptions()
                showButtons(ready = true)
            }
        } else if (ready) {
            val last = answer?.optJSONObject("destination")?.takeIf { it.text("kind") == "folder" }
            if (last != null) {
                button("Download to ${last.text("name")} · last used", true) {
                    request()?.let { onDownload(it.put("destination", last), false) }
                }
            }
            button("Download to Download/Raygun", last == null) { request()?.let { onDownload(it, false) } }
            button("Choose folder…", false) { request()?.let { onDownload(it, true) } }
        }
        if (allowRecording && recordMode == null) button("Record playback…", false) { recordOptions() }
        button(activity.let { if (ready) it.getString(android.R.string.cancel) else "Close" }, false) { onClose() }
    }

    /** The download as Raygun takes it. */
    private fun request(): JSONObject? {
        recordMode?.let { return recording(it) }
        val picked = chosen() ?: return null
        val pick = picked.optJSONObject("pick") ?: return null
        val extension = formats().firstOrNull { it.text("id") == format }?.text("extension") ?: "mp4"
        val title = name.text.toString().trim().ifBlank { video.title.ifBlank { "Video" } }
        val sent = JSONObject()
        val addresses = listOfNotNull(pick.text("url"), pick.text("audio")) + video.streams + (video.sources + video.tracks).map { it.url }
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
            .put("video", JSONObject().put("pick", pick).put("quality", picked.text("label")).put("format", format).put("cookies", sent))
    }

    /** The sheet went: nothing waits any more. */
    fun closed() {
        main.removeCallbacksAndMessages(null)
    }
}
