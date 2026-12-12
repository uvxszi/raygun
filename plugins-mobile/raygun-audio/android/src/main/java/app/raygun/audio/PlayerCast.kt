package app.raygun.audio

import android.Manifest
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.thread

/** The volume bar's steps: 5 % each. */
private const val VOLUME_STEPS = 20

/**
 * Play on TV: the devices sheet (⋮ More → Play on TV), adding a TV by its address, and the remote
 * that shows while a TV plays the video. Finding devices and playing on them is Rust's (`cast` in
 * raygun-app): this asks with `cast*` requests and follows the `castDevices`, `cast` and
 * `castError` updates. While a TV plays, the player's own copy is stopped and isn't reported.
 */
internal class PlayerCast(private val host: VideoPlayerActivity) {
    private fun label(key: String, fallback: String, value: String? = null) = host.label(key, fallback, value)

    /** What plays on the TV, as Rust last said; null when nothing does. */
    private var status: JSONObject? = null
    val active: Boolean get() = status != null
    private var devices = JSONArray()
    private var searching = false
    private var devicesSheet: PlayerSheet? = null
    private var seeking = false
    private var volumeDragging = false

    private val title = TextView(host).apply {
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        typeface = Typeface.DEFAULT_BOLD
        maxLines = 2
    }
    private val headline = TextView(host).apply {
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
        typeface = Typeface.DEFAULT_BOLD
        gravity = Gravity.CENTER
        maxLines = 3
    }
    private val device = TextView(host).apply {
        setTextColor(0xE6FFFFFF.toInt())
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        gravity = Gravity.CENTER
    }
    private val state = TextView(host).apply {
        setTextColor(0xB3FFFFFF.toInt())
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        gravity = Gravity.CENTER
    }
    private val note = TextView(host).apply {
        setTextColor(0xE6FFFFFF.toInt())
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        gravity = Gravity.CENTER
        visibility = View.GONE
    }
    private val position = TextView(host).apply {
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
    }
    private val duration = TextView(host).apply {
        setTextColor(0xB3FFFFFF.toInt())
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        gravity = Gravity.END
    }

    /** The poster as the screen's backdrop, under a shade that keeps the controls readable. */
    private val backdrop = ImageView(host).apply {
        scaleType = ImageView.ScaleType.CENTER_CROP
        alpha = 0f
    }
    private var backdropUrl: String? = null
    private val seekBar = SeekBar(host).apply {
        max = 1000
        progressTintList = ColorStateList.valueOf(playerAccent)
        thumbTintList = ColorStateList.valueOf(playerAccent)
        setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) {
                if (fromUser) position.text = formatTime(progress * durationMs() / 1000)
            }

            override fun onStartTrackingTouch(bar: SeekBar) {
                seeking = true
            }

            override fun onStopTrackingTouch(bar: SeekBar) {
                seeking = false
                val duration = durationMs()
                if (duration > 0) seekTo(bar.progress * duration / 1000)
            }
        })
    }
    private val timeRow = LinearLayout(host).apply {
        orientation = LinearLayout.HORIZONTAL
        setPadding(host.dp(16), 0, host.dp(16), 0)
        addView(position, LinearLayout.LayoutParams(0, -2, 1f))
        addView(duration, LinearLayout.LayoutParams(0, -2, 1f))
    }
    private val playButton: ImageButton = host.iconButton(R.drawable.raygun_ic_play, label("play", "Play"), 64) { toggle() }
    private val previousButton: ImageButton = host.iconButton(R.drawable.raygun_ic_previous, label("castPrevious", "Previous episode"), 48) {
        control(JSONObject().put("type", "previous"))
    }
    private val nextButton: ImageButton = host.iconButton(R.drawable.raygun_ic_next, label("castNext", "Next episode"), 48) {
        control(JSONObject().put("type", "next"))
    }
    private val rewindButton: ImageButton =
        host.iconButton(R.drawable.raygun_ic_rewind, label("seekBack", "Back {n} s", (host.seekStepMs / 1000).toString()), 52) {
            seekTo(positionMs() - host.seekStepMs)
        }
    private val forwardButton: ImageButton =
        host.iconButton(R.drawable.raygun_ic_forward, label("seekForward", "Forward {n} s", (host.seekStepMs / 1000).toString()), 52) {
            seekTo(positionMs() + host.seekStepMs)
        }
    private val muteButton: ImageButton = host.iconButton(R.drawable.raygun_ic_volume, label("castMute", "Mute the TV")) {
        val muted = status?.optBoolean("muted") == true
        control(JSONObject().put("type", "mute").put("muted", !muted))
    }
    private val volumeBar = SeekBar(host).apply {
        max = VOLUME_STEPS
        progressTintList = ColorStateList.valueOf(playerAccent)
        thumbTintList = ColorStateList.valueOf(playerAccent)
        contentDescription = label("castTvVolume", "TV volume")
        setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) {}

            override fun onStartTrackingTouch(bar: SeekBar) {
                volumeDragging = true
            }

            override fun onStopTrackingTouch(bar: SeekBar) {
                volumeDragging = false
                setVolume(bar.progress.toDouble() / VOLUME_STEPS)
            }
        })
    }
    private val volumeRow = LinearLayout(host).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(host.dp(8), 0, host.dp(16), 0)
        addView(muteButton)
        addView(volumeBar, LinearLayout.LayoutParams(0, -2, 1f))
        visibility = View.GONE
    }

    /** Subtitles, Audio and Speed: only what the TV can change. */
    private val subtitlesChip = host.pill(label("castSubtitles", "Subtitles")) { showSubtitles() }
    private val audioChip = host.pill(label("castAudio", "Audio")) { showAudio() }
    private val speedChip = host.pill(label("castSpeed", "Speed")) { showSpeed() }
    private val chipRow = LinearLayout(host).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER
        setPadding(0, host.dp(4), host.dp(8), host.dp(4))
        addView(subtitlesChip)
        addView(audioChip)
        addView(speedChip)
    }

    /** The remote, over the whole player while a TV plays. */
    val root = FrameLayout(host).apply {
        setBackgroundColor(Color.BLACK)
        isClickable = true
        visibility = View.GONE
        addView(backdrop, FrameLayout.LayoutParams(-1, -1))
        addView(View(host).apply {
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(0x99000000.toInt(), 0x66000000, 0xE6000000.toInt()),
            )
        }, FrameLayout.LayoutParams(-1, -1))
        addView(LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(host.dp(8), host.dp(12), host.dp(16), 0)
            addView(host.iconButton(R.drawable.raygun_ic_back, label("back", "Back")) { host.leave() })
            addView(title, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = host.dp(8) })
        }, FrameLayout.LayoutParams(-1, -2, Gravity.TOP))
        addView(LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(host.dp(24), 0, host.dp(24), host.dp(120))
            addView(headline)
            addView(device, LinearLayout.LayoutParams(-2, -2).apply { topMargin = host.dp(10) })
            addView(state, LinearLayout.LayoutParams(-2, -2).apply { topMargin = host.dp(4) })
            addView(note, LinearLayout.LayoutParams(-2, -2).apply { topMargin = host.dp(6) })
        }, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER))
        addView(LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(host.dp(8), 0, host.dp(8), host.dp(16))
            addView(seekBar, LinearLayout.LayoutParams(-1, -2))
            addView(timeRow, LinearLayout.LayoutParams(-1, -2))
            addView(LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER
                addView(previousButton)
                addView(rewindButton)
                addView(playButton)
                addView(forwardButton)
                addView(nextButton)
            }, LinearLayout.LayoutParams(-1, -2))
            addView(volumeRow, LinearLayout.LayoutParams(-1, -2))
            addView(HorizontalScrollView(host).apply {
                isHorizontalScrollBarEnabled = false
                isFillViewport = true
                addView(chipRow)
            }, LinearLayout.LayoutParams(-1, -2))
            addView(LinearLayout(host).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER
                setPadding(0, host.dp(8), host.dp(8), 0)
                // Goes on here, from the TV's place.
                addView(host.pill(label("castPlayHere", "Play here")) {
                    host.request("castDisconnect", JSONObject().put("resume", true))
                })
                addView(host.pill(label("castStopCasting", "Stop casting"), filled = true) {
                    host.request("castDisconnect", JSONObject().put("resume", false))
                })
            }, LinearLayout.LayoutParams(-1, -2))
        }, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
    }

    // ---- Devices ----

    /** ⋮ More → Play on TV: asks for the local network first where Android wants it (17+). */
    fun open() {
        if (needsLocalNetwork()) {
            host.askLocalNetwork()
            return
        }
        searching = true
        host.request("castDevices")
        showDevices()
    }

    fun permissionAnswered(granted: Boolean) {
        if (granted) {
            open()
        } else {
            host.showHint(label("castDenied", "Allow local network access to play on a TV"), 3_500)
        }
    }

    private fun needsLocalNetwork(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.CINNAMON_BUN &&
            host.applicationInfo.targetSdkVersion >= Build.VERSION_CODES.CINNAMON_BUN &&
            ContextCompat.checkSelfPermission(host, Manifest.permission.ACCESS_LOCAL_NETWORK) !=
            PackageManager.PERMISSION_GRANTED

    private fun kindName(kind: String): String = when (kind) {
        "googleCast" -> label("castGoogleCast", "Google Cast")
        "dlna" -> label("castDlna", "DLNA")
        else -> label("castAirplay", "AirPlay")
    }

    private fun showDevices() {
        val sheet = PlayerSheet(host, label("playOnTv", "Play on TV"))
        for (index in 0 until devices.length()) {
            val entry = devices.optJSONObject(index) ?: continue
            val detail = listOfNotNull(
                kindName(entry.optString("kind")),
                entry.text("model"),
                label("castAdded", "Added by address").takeIf { entry.optBoolean("added") },
            ).joinToString(" · ")
            sheet.row(entry.optString("name"), detail) {
                sheet.dismiss()
                start(entry.optString("id"))
            }
        }
        when {
            searching -> sheet.row(label("castSearching", "Looking for TVs…"), onClick = null)
            devices.length() == 0 -> sheet.row(label("castNothingFound", "No TVs found on this network"), onClick = null)
        }
        sheet.row(label("castAddByAddress", "Add by address")) { addByAddress() }
        devicesSheet = sheet
        sheet.show()
    }

    private fun addByAddress() {
        val sheet = PlayerSheet(host, label("castAddByAddress", "Add by address"))
        val field = EditText(host).apply {
            hint = "192.168.1.20"
            contentDescription = label("castAddress", "TV's address")
            setTextColor(Color.WHITE)
            setHintTextColor(0x80FFFFFF.toInt())
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_DONE
            isSingleLine = true
            backgroundTintList = ColorStateList.valueOf(playerAccent)
        }
        val add = {
            val address = field.text.toString().trim()
            if (address.isNotEmpty()) {
                sheet.dismiss()
                host.showHint(label("castConnecting", "Connecting…"))
                host.request(
                    "castAdd",
                    JSONObject()
                        .put("address", address)
                        .put("subtitle", host.chosenSubtitleIndex() ?: JSONObject.NULL),
                )
            }
        }
        field.setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_DONE) add()
            action == EditorInfo.IME_ACTION_DONE
        }
        sheet.custom(LinearLayout(host).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(host.dp(20), host.dp(4), host.dp(16), host.dp(8))
            addView(field, LinearLayout.LayoutParams(0, -2, 1f))
            addView(host.pill(label("castAdd", "Add"), filled = true) { add() })
        })
        sheet.show()
        field.requestFocus()
    }

    private fun start(id: String) {
        val extra = JSONObject()
            .put("device", id)
            .put("positionMs", host.player.currentPosition.coerceAtLeast(0))
            .put("subtitle", host.chosenSubtitleIndex() ?: JSONObject.NULL)
        host.showHint(label("castConnecting", "Connecting…"))
        host.request("castStart", extra)
    }

    // ---- Updates from Rust ----

    fun onUpdate(update: JSONObject) {
        when (update.optString("type")) {
            "castDevices" -> {
                devices = update.optJSONArray("devices") ?: JSONArray()
                searching = update.optBoolean("searching")
                if (host.sheetShown(devicesSheet)) showDevices()
            }
            "cast" -> show(update.optJSONObject("status"))
            "castError" -> {
                host.hideHint()
                if (active) {
                    note.text = update.optString("text")
                    note.visibility = View.VISIBLE
                } else {
                    host.showHint(update.optString("text"), 4_000)
                }
            }
        }
    }

    /** A TV's status: the remote shows while there is one. */
    fun show(next: JSONObject?) {
        val was = active
        status = next
        if (next == null) {
            root.visibility = View.GONE
            return
        }
        if (!was) {
            host.hideHint()
            host.castStarted()
        }
        root.visibility = View.VISIBLE
        render()
    }

    private fun render() {
        val status = status ?: return
        val name = status.optJSONObject("device")?.optString("name").orEmpty()
        val subtitle = status.text("subtitle")
        title.show(subtitle ?: "")
        headline.show(status.optString("title"))
        device.show(label("castPlayingOn", "Playing on {n}", name))
        val current = status.optString("state")
        state.show(
            when (current) {
                "connecting" -> label("castConnecting", "Connecting…")
                "loading" -> label("castLoading", "Loading on the TV…")
                "playing" -> label("castPlaying", "Playing")
                "paused" -> label("castPaused", "Paused")
                "buffering" -> label("castBuffering", "Buffering…")
                "stopped" -> label("castStopped", "Stopped")
                "finished" -> label("castFinished", "Finished")
                else -> label("castFailed", "Couldn't play on the TV")
            },
        )
        val error = status.text("error")
        note.text = error.orEmpty()
        note.visibility = if (error == null) View.GONE else View.VISIBLE
        val playing = current == "playing" || current == "buffering"
        playButton.setImageResource(if (playing) R.drawable.raygun_ic_pause else R.drawable.raygun_ic_play)
        playButton.contentDescription = if (playing) label("pause", "Pause") else label("play", "Play")
        previousButton.visibility = if (status.optBoolean("hasPrevious")) View.VISIBLE else View.GONE
        nextButton.visibility = if (status.optBoolean("hasNext")) View.VISIBLE else View.GONE
        val seekable = durationMs() > 0
        seekBar.isEnabled = seekable
        rewindButton.isEnabled = seekable
        forwardButton.isEnabled = seekable
        rewindButton.alpha = if (seekable) 1f else 0.4f
        forwardButton.alpha = if (seekable) 1f else 0.4f
        val hasVolume = !status.isNull("volume") && status.has("volume")
        volumeRow.visibility = if (hasVolume) View.VISIBLE else View.GONE
        if (hasVolume && !volumeDragging) {
            volumeBar.progress = (status.optDouble("volume", 0.0) * VOLUME_STEPS).toInt()
        }
        val muted = status.optBoolean("muted")
        muteButton.alpha = if (muted) 0.45f else 1f
        muteButton.contentDescription = if (muted) label("castUnmute", "Unmute the TV") else label("castMute", "Mute the TV")
        val subtitleTracks = status.optJSONArray("subtitleTracks")?.length() ?: 0
        subtitlesChip.visibility = if (subtitleTracks > 0) View.VISIBLE else View.GONE
        subtitlesChip.text = subtitleTrack()?.let { status.optJSONArray("subtitleTracks")?.optString(it) }
            ?.let { "${label("castSubtitles", "Subtitles")} · $it" } ?: label("castSubtitles", "Subtitles")
        audioChip.visibility = if ((status.optJSONArray("audioTracks")?.length() ?: 0) > 1) View.VISIBLE else View.GONE
        speedChip.visibility = if (status.optBoolean("canRate")) View.VISIBLE else View.GONE
        speedChip.text = "${label("castSpeed", "Speed")} · ${formatSpeed(rate().toFloat())}"
        chipRow.visibility = if (listOf(subtitlesChip, audioChip, speedChip).any { it.visibility == View.VISIBLE }) View.VISIBLE else View.GONE
        showBackdrop(status.text("poster"))
        tick()
    }

    /** The poster behind the remote, fetched once per address. */
    private fun showBackdrop(url: String?) {
        if (url == backdropUrl) return
        backdropUrl = url
        backdrop.animate().cancel()
        backdrop.alpha = 0f
        backdrop.setImageDrawable(null)
        if (url == null) return
        thread(name = "cast-backdrop") {
            val picture = fetchPicture(url, 1280) ?: return@thread
            backdrop.post {
                if (backdropUrl != url) return@post
                backdrop.setImageBitmap(picture)
                backdrop.animate().alpha(0.55f).setDuration(400).start()
            }
        }
    }

    private fun subtitleTrack(): Int? = status?.let { if (it.isNull("subtitleTrack") || !it.has("subtitleTrack")) null else it.optInt("subtitleTrack") }

    private fun rate(): Double = status?.optDouble("rate", 1.0)?.takeIf { it > 0 } ?: 1.0

    // ---- Subtitles, audio, speed ----

    private fun showSubtitles() {
        val status = status ?: return
        val tracks = status.optJSONArray("subtitleTracks") ?: JSONArray()
        val chosen = subtitleTrack()
        val sheet = PlayerSheet(host, label("castSubtitles", "Subtitles"))
        sheet.row(label("castSubtitlesOff", "Off"), selected = chosen == null) {
            sheet.dismiss()
            control(JSONObject().put("type", "subtitles").put("track", JSONObject.NULL))
        }
        for (index in 0 until tracks.length()) {
            sheet.row(tracks.optString(index), selected = chosen == index) {
                sheet.dismiss()
                control(JSONObject().put("type", "subtitles").put("track", index))
            }
        }
        if (chosen != null) {
            sheet.header(label("castSubtitleDelay", "Delay"))
            sheet.delayField(host, status.optDouble("subtitleDelayMs", 0.0).toLong()) { delay ->
                control(JSONObject().put("type", "subtitleDelay").put("delayMs", delay))
            }
        }
        sheet.show()
    }

    private fun showAudio() {
        val status = status ?: return
        val tracks = status.optJSONArray("audioTracks") ?: return
        val chosen = if (status.isNull("audioTrack") || !status.has("audioTrack")) null else status.optInt("audioTrack")
        val sheet = PlayerSheet(host, label("castAudio", "Audio"))
        for (index in 0 until tracks.length()) {
            val track = tracks.optJSONObject(index) ?: continue
            val id = track.optInt("id")
            sheet.row(track.optString("label"), selected = chosen == id) {
                sheet.dismiss()
                control(JSONObject().put("type", "audioTrack").put("id", id))
            }
        }
        sheet.show()
    }

    private fun showSpeed() {
        val speeds = listOf(0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0)
        val sheet = PlayerSheet(host, label("castSpeed", "Speed"))
        val current = speeds.indexOfFirst { kotlin.math.abs(it - rate()) < 0.01 }
        sheet.chips(speeds.map { formatSpeed(it.toFloat()) }, current) { index ->
            sheet.dismiss()
            control(JSONObject().put("type", "rate").put("rate", speeds[index]))
        }
        sheet.show()
    }

    /** The moving position, each tick of the player. */
    fun tick() {
        if (!active || seeking) return
        val at = positionMs()
        val total = durationMs()
        position.show(formatTime(at))
        duration.show(if (total > 0) formatTime(total) else "")
        seekBar.progress = if (total > 0) (at * 1000 / total).toInt() else 0
    }

    private fun durationMs(): Long = status?.let { if (it.isNull("durationMs")) 0L else it.optDouble("durationMs", 0.0).toLong() } ?: 0L

    /** Where the TV is: it moves on from its last report while playing. */
    private fun positionMs(): Long {
        val status = status ?: return 0
        val reported = status.optDouble("positionMs", 0.0)
        val moved = if (status.optString("state") == "playing") {
            (System.currentTimeMillis() - status.optDouble("atMs", System.currentTimeMillis().toDouble())).coerceAtLeast(0.0)
        } else {
            0.0
        }
        val position = (reported + moved).toLong()
        val duration = durationMs()
        return if (duration > 0) position.coerceAtMost(duration) else position
    }

    // ---- The remote's buttons ----

    private fun control(control: JSONObject) {
        note.visibility = View.GONE
        host.request("castControl", JSONObject().put("control", control))
    }

    fun toggle() {
        val playing = status?.optString("state").let { it == "playing" || it == "buffering" }
        control(JSONObject().put("type", if (playing) "pause" else "play"))
    }

    private fun seekTo(position: Long) {
        val duration = durationMs()
        val target = if (duration > 0) position.coerceIn(0, duration) else position.coerceAtLeast(0)
        control(JSONObject().put("type", "seek").put("positionMs", target))
    }

    private fun setVolume(level: Double) {
        control(JSONObject().put("type", "volume").put("level", level.coerceIn(0.0, 1.0)))
    }

    /** The phone's keys work the TV while it plays: volume and play/pause. */
    fun onKey(keyCode: Int): Boolean {
        if (!active) return false
        when (keyCode) {
            KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN -> {
                val status = status ?: return false
                if (status.isNull("volume") || !status.has("volume")) return false
                val step = if (keyCode == KeyEvent.KEYCODE_VOLUME_UP) 1 else -1
                val level = ((status.optDouble("volume", 0.0) * VOLUME_STEPS).toInt() + step).coerceIn(0, VOLUME_STEPS)
                volumeBar.progress = level
                setVolume(level.toDouble() / VOLUME_STEPS)
            }
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.KEYCODE_SPACE -> toggle()
            KeyEvent.KEYCODE_MEDIA_PLAY -> control(JSONObject().put("type", "play"))
            KeyEvent.KEYCODE_MEDIA_PAUSE -> control(JSONObject().put("type", "pause"))
            else -> return false
        }
        return true
    }
}
