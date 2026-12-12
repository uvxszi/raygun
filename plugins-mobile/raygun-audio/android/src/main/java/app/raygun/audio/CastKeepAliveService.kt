package app.raygun.audio

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.media.MediaMetadata
import android.media.VolumeProvider
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread
import kotlin.math.roundToInt

/**
 * Keeps Raygun running while a TV plays a video from it (Play on TV): the TV reads the stream
 * through Raygun's proxy, so an app Android froze in the background would stop it there. Its
 * notification and media session are the TV's remote, also with the player closed: the title,
 * "Playing on <TV>", the poster, the position, previous and next episode, play and pause, seeking
 * (lock screen and system media controls), Stop casting, and the phone's volume keys move the TV's
 * volume. Rust shows and updates it with the cast's status (`notice`) and stops it; its buttons go
 * back to Rust as the player's `castControl` and `castDisconnect` requests.
 */
class CastKeepAliveService : Service() {
    companion object {
        private const val CHANNEL = "raygun-cast"

        /** Its own: the recording service's is 7_301, and one would replace the other. */
        private const val NOTIFICATION_ID = 7_302
        private const val ACTION_PLAY = "app.raygun.audio.cast.PLAY"
        private const val ACTION_PAUSE = "app.raygun.audio.cast.PAUSE"
        private const val ACTION_PREVIOUS = "app.raygun.audio.cast.PREVIOUS"
        private const val ACTION_NEXT = "app.raygun.audio.cast.NEXT"
        private const val ACTION_STOP = "app.raygun.audio.cast.STOP"

        /** The volume keys' steps: 5 % each, as the player's volume bar. */
        private const val VOLUME_STEPS = 20

        /** What the notification shows (the cast's status with its words), set before the service hears of it. */
        @Volatile
        private var notice = JSONObject()

        @Volatile
        private var running: CastKeepAliveService? = null

        /** Starts the service, or shows a new status. */
        fun update(context: Context, json: String) {
            notice = runCatching { JSONObject(json) }.getOrDefault(JSONObject())
            val service = running
            if (service != null) {
                Handler(Looper.getMainLooper()).post { service.refresh() }
                return
            }
            try {
                ContextCompat.startForegroundService(context, Intent(context, CastKeepAliveService::class.java))
            } catch (error: Exception) {
                // Android refuses foreground services started from the background; the cast goes
                // on while Raygun is open.
                Log.w("RaygunAudio", "casting can't keep Raygun running", error)
            }
        }

        fun stop(context: Context) {
            val service = running
            if (service != null) {
                Handler(Looper.getMainLooper()).post { service.finish() }
            } else {
                context.stopService(Intent(context, CastKeepAliveService::class.java))
            }
        }

        /** A request as the player sends it, about what the TV plays. */
        private fun request(action: String, extra: JSONObject = JSONObject()) {
            val json = JSONObject()
                .put("id", notice.optString("key"))
                .put("state", "request")
                .put("action", action)
            extra.keys().forEach { key -> json.put(key, extra.get(key)) }
            NativeBridge.video(json.toString())
        }

        private fun control(control: JSONObject) = request("castControl", JSONObject().put("control", control))

        private fun control(type: String) = control(JSONObject().put("type", type))
    }

    private lateinit var session: MediaSession
    private var foreground = false
    private var ended = false
    private var posterUrl: String? = null
    private var poster: Bitmap? = null
    private var volume: TvVolume? = null

    /** The TV's volume as the phone's volume keys and the system's volume panel move it. */
    private inner class TvVolume(level: Int) : VolumeProvider(VOLUME_CONTROL_ABSOLUTE, VOLUME_STEPS, level) {
        override fun onSetVolumeTo(volume: Int) {
            val level = volume.coerceIn(0, VOLUME_STEPS)
            currentVolume = level
            control(JSONObject().put("type", "volume").put("level", level.toDouble() / VOLUME_STEPS))
        }

        override fun onAdjustVolume(direction: Int) {
            if (direction == 0) return
            onSetVolumeTo(currentVolume + direction)
        }
    }

    private val callback = object : MediaSession.Callback() {
        override fun onPlay() = control("play")

        override fun onPause() = control("pause")

        override fun onStop() = request("castDisconnect", JSONObject().put("resume", false))

        override fun onSkipToNext() = control("next")

        override fun onSkipToPrevious() = control("previous")

        override fun onSeekTo(pos: Long) = control(JSONObject().put("type", "seek").put("positionMs", pos.coerceAtLeast(0)))
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        CrashLog.install(this)
        session = MediaSession(this, "RaygunCast").apply {
            setCallback(callback, Handler(Looper.getMainLooper()))
            openApp()?.let { setSessionActivity(it) }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) handleButtons(this)
            isActive = true
        }
        running = this
    }

    /** Before Android 8 a session handles buttons and transport controls only when it says so. */
    @Suppress("DEPRECATION")
    private fun handleButtons(session: MediaSession) {
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (ended) {
            stopSelf()
            return START_NOT_STICKY
        }
        // Started as a foreground service: in the foreground at once, whatever comes next.
        if (!foreground && !goForeground()) {
            finish()
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACTION_PLAY -> control("play")
            ACTION_PAUSE -> control("pause")
            ACTION_PREVIOUS -> control("previous")
            ACTION_NEXT -> control("next")
            ACTION_STOP -> request("castDisconnect", JSONObject().put("resume", false))
        }
        refresh()
        return START_NOT_STICKY
    }

    private fun goForeground(): Boolean {
        NotificationManagerCompat.from(this).createNotificationChannel(
            NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
                .setName(firstText(labels().optString("channel")) ?: "Play on TV")
                .setDescription("While a TV plays a video from Raygun")
                .setShowBadge(false)
                .build(),
        )
        return try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification(),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0,
            )
            foreground = true
            true
        } catch (error: Exception) {
            Log.w("RaygunAudio", "casting couldn't run in the foreground", error)
            false
        }
    }

    private fun labels(): JSONObject = notice.optJSONObject("labels") ?: JSONObject()

    private fun label(key: String, fallback: String): String = firstText(labels().optString(key)) ?: fallback

    private fun state(): String = notice.optString("state")

    private fun playing(): Boolean = state() == "playing" || state() == "buffering"

    private fun durationMs(): Long = if (notice.isNull("durationMs")) 0L else notice.optDouble("durationMs", 0.0).toLong()

    /** Where the TV is now: it moves on from its last report while playing. */
    private fun positionMs(): Long {
        val reported = notice.optDouble("positionMs", 0.0)
        val moved = if (state() == "playing") {
            (System.currentTimeMillis() - notice.optDouble("atMs", System.currentTimeMillis().toDouble())).coerceAtLeast(0.0)
        } else {
            0.0
        }
        val position = (reported + moved).toLong().coerceAtLeast(0)
        val duration = durationMs()
        return if (duration > 0) position.coerceAtMost(duration) else position
    }

    /** Shows the TV's status: the session, its volume, the notification, the poster. */
    internal fun refresh() {
        if (ended) return
        loadPoster(notice.text("poster"))
        val metadata = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, firstText(notice.optString("title")) ?: "Raygun")
            .putString(MediaMetadata.METADATA_KEY_ARTIST, firstText(notice.optString("text")) ?: "Playing on a TV")
            .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs())
        poster?.let { metadata.putBitmap(MediaMetadata.METADATA_KEY_ART, it) }
        session.setMetadata(metadata.build())
        var actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_STOP
        if (durationMs() > 0) actions = actions or PlaybackState.ACTION_SEEK_TO
        if (notice.optBoolean("hasNext")) actions = actions or PlaybackState.ACTION_SKIP_TO_NEXT
        if (notice.optBoolean("hasPrevious")) actions = actions or PlaybackState.ACTION_SKIP_TO_PREVIOUS
        val shown = when (state()) {
            "playing" -> PlaybackState.STATE_PLAYING
            "buffering", "loading", "connecting" -> PlaybackState.STATE_BUFFERING
            "failed" -> PlaybackState.STATE_ERROR
            "stopped", "finished" -> PlaybackState.STATE_STOPPED
            else -> PlaybackState.STATE_PAUSED
        }
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(actions)
                .setState(shown, positionMs(), if (state() == "playing") 1f else 0f, SystemClock.elapsedRealtime())
                .build(),
        )
        followVolume()
        if (foreground) {
            try {
                NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, notification())
            } catch (error: SecurityException) {
                Log.w("RaygunAudio", "notifications aren't allowed", error)
            }
        }
    }

    /** The TV's volume, when it says, goes to the phone's volume keys. */
    private fun followVolume() {
        if (notice.isNull("volume") || !notice.has("volume")) {
            if (volume != null) {
                session.setPlaybackToLocal(
                    android.media.AudioAttributes.Builder()
                        .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                        .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MOVIE)
                        .build(),
                )
                volume = null
            }
            return
        }
        val level = (notice.optDouble("volume", 0.0) * VOLUME_STEPS).roundToInt().coerceIn(0, VOLUME_STEPS)
        val provider = volume
        if (provider == null) {
            volume = TvVolume(level).also { session.setPlaybackToRemote(it) }
        } else if (provider.currentVolume != level) {
            provider.currentVolume = level
        }
    }

    /** The poster, fetched once per address off the main thread; the notification shows it once here. */
    private fun loadPoster(url: String?) {
        if (url == posterUrl) return
        posterUrl = url
        poster = null
        if (url == null) return
        thread(name = "cast-poster") {
            val bitmap = fetchPicture(url, 512) ?: return@thread
            Handler(Looper.getMainLooper()).post {
                if (!ended && posterUrl == url) {
                    poster = bitmap
                    refresh()
                }
            }
        }
    }

    /** Stops: the notification goes, and media buttons go back to other apps. */
    internal fun finish() {
        if (ended) return
        letGo()
        if (foreground) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            foreground = false
        }
        stopSelf()
    }

    private fun letGo() {
        ended = true
        if (running === this) running = null
        session.isActive = false
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        finish()
    }

    override fun onDestroy() {
        if (!ended) letGo()
        session.release()
        super.onDestroy()
    }

    @Suppress("DEPRECATION")
    private fun builder(): Notification.Builder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL) else Notification.Builder(this)

    /** Previous episode, Play or Pause, Next episode, Stop casting; the poster beside. */
    private fun notification(): Notification {
        val builder = builder()
        val actions = mutableListOf<Notification.Action>()
        val compact = mutableListOf<Int>()
        if (notice.optBoolean("hasPrevious")) actions += action(R.drawable.raygun_ic_previous, label("previous", "Previous episode"), ACTION_PREVIOUS)
        compact += actions.size
        actions += if (playing()) {
            action(R.drawable.raygun_ic_pause, label("pause", "Pause"), ACTION_PAUSE)
        } else {
            action(R.drawable.raygun_ic_play, label("play", "Play"), ACTION_PLAY)
        }
        if (notice.optBoolean("hasNext")) {
            compact += actions.size
            actions += action(R.drawable.raygun_ic_next, label("next", "Next episode"), ACTION_NEXT)
        }
        compact += actions.size
        actions += action(R.drawable.raygun_ic_close, label("stop", "Stop casting"), ACTION_STOP)
        actions.forEach { builder.addAction(it) }
        builder
            .setSmallIcon(R.drawable.ic_stat_raygun)
            // A TV without a name or a video without a title still says what runs.
            .setContentTitle(firstText(notice.optString("title")) ?: "Playing on a TV")
            .setContentText(firstText(notice.optString("text")) ?: "Raygun keeps the video going")
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(session.sessionToken)
                    .setShowActionsInCompactView(*compact.take(3).toIntArray()),
            )
        poster?.let { builder.setLargeIcon(it) }
        openApp()?.let { builder.setContentIntent(it) }
        return builder.build()
    }

    private fun pending(command: String): PendingIntent = PendingIntent.getService(
        this,
        command.hashCode(),
        Intent(this, CastKeepAliveService::class.java).setAction(command),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun action(icon: Int, title: String, command: String): Notification.Action =
        Notification.Action.Builder(Icon.createWithResource(this, icon), title, pending(command)).build()

    /** Raygun as it was, where its casting bar opens the TV's remote again. */
    private fun openApp(): PendingIntent? {
        val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return null
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        return PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}

/** A picture from `url`, decoded no larger than about `max` px on its longer side; null when it fails. Not on the main thread. */
internal fun fetchPicture(url: String, max: Int): Bitmap? = runCatching {
    val connection = URL(url).openConnection() as HttpURLConnection
    connection.connectTimeout = 8_000
    connection.readTimeout = 8_000
    connection.instanceFollowRedirects = true
    try {
        connection.inputStream.use { stream ->
            val bytes = stream.readBytes()
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= max) sample *= 2
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
        }
    } finally {
        connection.disconnect()
    }
}.getOrNull()
