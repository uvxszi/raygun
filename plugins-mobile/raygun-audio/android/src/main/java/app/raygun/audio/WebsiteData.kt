package app.raygun.audio

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ResultReceiver
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.core.content.IntentCompat
import androidx.core.content.edit
import androidx.webkit.ProfileStore
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.tauri.plugin.Invoke
import java.security.MessageDigest

private const val PROFILE_PREFIX = "raygun-site-"
private const val NEED_UPDATE = "Update Android System WebView to clear data for one website."

private fun profileName(id: String): String {
    val bytes = MessageDigest.getInstance("SHA-256").digest(id.toByteArray())
    return bytes.joinToString("", prefix = PROFILE_PREFIX) { "%02x".format(it) }
}

/**
 * A new saved site can keep a separate profile, including data from its embedded frames and
 * redirects. Keep older sites signed in until cleared. A device with an older WebView may have
 * had to use the shared store even for a new site. Remember that until a successful clear.
 */
internal fun siteProfileName(id: String, isolated: Boolean): String? =
    if (isolated && id.isNotBlank() && !id.startsWith("source-")) profileName(id) else null

private fun sharedSites(context: Context) = context.getSharedPreferences("web-shared-sites", Context.MODE_PRIVATE)

internal class WebsiteProfile(context: Context, id: String, isolated: Boolean) {
    private val name: String?
    val cookies: CookieManager

    init {
        val shared = sharedSites(context)
        val key = siteProfileName(id, isolated)
        if (key != null && !shared.getBoolean(key, false) && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            name = key
            cookies = ProfileStore.getInstance().getOrCreateProfile(key).cookieManager
        } else {
            name = null
            cookies = CookieManager.getInstance()
        }
        if (key != null && !shared.contains(key)) shared.edit { putBoolean(key, name == null) }
    }

    /** Must come before any navigation, history restoration, WebView settings or script setup. */
    fun attach(view: WebView) {
        if (name != null && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            WebViewCompat.setProfile(view, name)
        }
    }
}

/**
 * Only the browser process can reach its WebView storage. A service stays alive until the
 * asynchronous callback, even if no browser window exists. Its caller waits for that answer
 * before removing the site's database record or allowing it to reopen.
 */
class WebsiteDataService : Service() {
    companion object {
        private const val OK = 1
        private const val ERROR = 2
        private const val TIMEOUT = "The browser didn't finish clearing website data. Please try again."

        internal fun clear(context: Context, invoke: Invoke, all: Boolean) {
            val main = Handler(Looper.getMainLooper())
            var finished = false
            fun finish(error: String?) {
                if (finished) return
                finished = true
                main.removeCallbacksAndMessages(null)
                if (error == null) invoke.resolve() else invoke.reject(error)
            }
            val reply = object : ResultReceiver(main) {
                override fun onReceiveResult(code: Int, data: Bundle?) {
                    finish(if (code == OK) null else data?.getString("error") ?: TIMEOUT)
                }
            }
            val request = Intent(context, WebsiteDataService::class.java)
                .putExtra("reply", reply)
                .putExtra("all", all)
            if (!all) {
                val args = invoke.getArgs()
                request.putExtra("id", args.optString("id"))
                    .putExtra("url", args.optString("url"))
                    .putExtra("browser", args.optBoolean("browser"))
                    .putExtra("isolated", args.optBoolean("isolatedProfile"))
            }
            main.postDelayed({ finish(TIMEOUT) }, 35_000)
            runCatching { checkNotNull(context.startService(request)) }
                .onFailure { finish("Couldn't start the browser to clear website data.") }
        }
    }

    private var pending = 0

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val reply = intent?.let { IntentCompat.getParcelableExtra(it, "reply", ResultReceiver::class.java) }
        if (intent == null || reply == null) {
            if (pending == 0) stopSelf(startId)
            return START_NOT_STICKY
        }
        pending++
        val main = Handler(Looper.getMainLooper())
        var finished = false
        fun finish(error: String?) {
            if (finished) return
            finished = true
            main.removeCallbacksAndMessages(null)
            if (error == null) reply.send(OK, null)
            else reply.send(ERROR, Bundle().apply { putString("error", error) })
            if (--pending == 0) stopSelf()
        }
        main.postDelayed({ finish(TIMEOUT) }, 30_000)
        runCatching {
            WebProcess.init()
            erase(intent) { finish(null) }
        }.onFailure { finish(it.message ?: "Couldn't clear website data.") }
        return START_NOT_STICKY
    }

    private fun erase(intent: Intent, done: () -> Unit) {
        val all = intent.getBooleanExtra("all", false)
        val id = intent.getStringExtra("id").orEmpty()
        require(all || (id.isNotBlank() && !id.startsWith("source-"))) { "No saved site selected." }
        if (!all && !intent.getBooleanExtra("browser", false)) {
            WebsiteActivity.closeForClear(id)
            done()
            return
        }
        val shared = sharedSites(this)
        val key = profileName(id)
        val isolated = !all && intent.getBooleanExtra("isolated", false) && !shared.getBoolean(key, false)
        // A new, unopened site has no profile to delete. If WebView was downgraded, require
        // an update before claiming that an existing named profile has been cleared.
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            if (isolated) check(!shared.contains(key)) { NEED_UPDATE }
            if (all) check(!shared.all.containsValue(false)) { NEED_UPDATE }
        }
        check(all || isolated || WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) { NEED_UPDATE }
        val target = if (all) null else id
        val url = intent.getStringExtra("url").orEmpty()
        WebsiteActivity.closeForClear(target)
        clearPendingCookies(this, target, url)
        var remaining = if (all) 2 else 1
        fun cleared() {
            if (--remaining != 0) return
            shared.edit { if (all) clear() else remove(key) }
            done()
        }
        if (all || isolated) eraseProfiles(if (all) null else key, ::cleared)
        if (!isolated) eraseShared(if (all) null else url, ::cleared)
    }

    private fun eraseProfiles(target: String?, done: () -> Unit) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return done()
        val profiles = ProfileStore.getInstance()
        val names = if (target != null) listOf(target) else profiles.allProfileNames.filter { it.startsWith(PROFILE_PREFIX) }
        if (names.isEmpty()) return done()
        var remaining = names.size
        fun cleared() {
            if (--remaining == 0) done()
        }
        for (name in names) {
            // WebView allows deleting unloaded profiles. If already loaded, erase the
            // entire profile's contents instead and wait until WebView confirms.
            try {
                profiles.deleteProfile(name)
            } catch (_: IllegalStateException) {
                if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
                    val profile = checkNotNull(profiles.getProfile(name))
                    WebStorageCompat.deleteBrowsingData(profile.webStorage, ::cleared)
                    continue
                }
                error("Restart Raygun and clear this site before reopening it, or update Android System WebView.")
            }
            cleared()
        }
    }

    private fun eraseShared(url: String?, done: () -> Unit) {
        val storage = WebStorage.getInstance()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
            if (url == null) WebStorageCompat.deleteBrowsingData(storage, done)
            // WebView selects the registrable site, covering www, cookies, storage and cache.
            else WebStorageCompat.deleteBrowsingDataForSite(storage, url, done)
            return
        }
        // Only the separate, global clear command may ever use this fallback.
        check(url == null) { NEED_UPDATE }
        storage.deleteAllData()
        WebView(this).apply {
            clearCache(true)
            clearHistory()
            destroy()
        }
        val cookies = CookieManager.getInstance()
        cookies.removeAllCookies {
            cookies.flush()
            done()
        }
    }
}
