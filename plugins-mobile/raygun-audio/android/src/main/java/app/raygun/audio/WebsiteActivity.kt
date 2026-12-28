package app.raygun.audio

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.util.Log
import android.util.TypedValue
import android.view.ContextMenu
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.provider.DocumentsContract
import android.text.format.Formatter
import android.webkit.URLUtil
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.os.BundleCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.UUID
import kotlin.concurrent.thread

/** The browser's own process keeps its cookies, storage and cache apart from Raygun's webview. */
internal object WebProcess {
    private var ready = false

    fun init() {
        if (ready) return
        ready = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching { WebView.setDataDirectorySuffix("web") }
        }
    }
}

/**
 * Raygun's built-in browser for websites the user added (M46.3), in its own process (`:web`).
 * Plain WebViews with no bridge to Raygun, plus a blocker: listed ad and tracker domains,
 * popups to other sites, and script-driven jumps to other sites (held, with a notice to go). On pause and close it
 * reports where it was and whether its blocker is on, in a broadcast the plugin passes to Rust.
 *
 * Tabs: a link the person taps that's meant for a new window opens a tab, and so do New tab and
 * a long press's Open in new tab; the bar's tab button then lists them. Popups and windows that
 * scripts open never make one (see [newWindowAction]).
 *
 * Nothing leaves for another app on its own: downloads open a sheet here (Download/Raygun or a
 * picked folder) and go to Raygun's downloads in the same broadcast, with the page's cookies,
 * User-Agent and Referer (`blob:` and `data:` files are read here first, [PageFiles]); Raygun's
 * word on them comes back to the toolbar's Downloads button and its panel ([DownloadList]). While
 * the browser is open it holds Raygun's process ([BrowserLink]), which Android would otherwise
 * freeze or end with only the browser on screen. A long press on a link or picture offers what
 * browsers do (open in a tab, copy, download, share). Links to apps are held. Only "Open in
 * another browser" hands a page over.
 *
 * Site scripts: extensions may add scripts to pages of the sites they name. Raygun composes each
 * one's into a bundle and names the files in the request; every tab registers Raygun's page bridge
 * (`raygunBridge`, every frame) and then each bundle that's on, for its origins. Through the bridge
 * pages say hello, report what plays and offer videos, songs and playlists to Raygun (the bar's
 * "In Raygun" sheet); the browser tells them when it leaves the screen and passes on controls. The
 * menu switches each extension's scripts and offers to install suggested ones.
 *
 * Background play (`backgroundPlay`, on unless the request says otherwise): a page that plays goes
 * on when the browser leaves the screen ([PageWebView]), shown in a media notification
 * ([WebMediaService]) whose controls go to the frame that plays.
 */
class WebsiteActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_REQUEST = "app.raygun.audio.WEBSITE"
        const val ACTION_REPORT = "app.raygun.audio.WEBSITE_REPORT"
        /** Raygun's word on the downloads this browser started, to the browser's process. */
        const val ACTION_DOWNLOADS = "app.raygun.audio.WEBSITE_DOWNLOADS"
        /** Raygun's word on the site scripts (the list after an install, or a failed one), to the browser's process. */
        const val ACTION_SCRIPTS = "app.raygun.audio.WEBSITE_SCRIPTS"
        const val EXTRA_REPORT = "json"
        /** How often pages hear how things stand while the browser is off screen, ms. */
        private const val STATE_EVERY_MS = 3_000L
        /** Off screen, how long nothing may play before the notification goes and pages rest, ms. */
        private const val QUIET_REST_MS = 15_000L
        /** A main frame's hello this soon before its page start is that page's own, ms. */
        private const val HELLO_RACE_MS = 500L
        /** Offers the sheet lists, at most (the newest). */
        private const val SHEET_OFFERS = 5
        /** The menu's items for site scripts and for suggested ones start at these ids. */
        private const val SCRIPT_ITEMS = 100
        private const val SUGGESTION_ITEMS = 200
        private const val DESKTOP_AGENT =
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
        private val EMPTY = ByteArray(0)
        /** Tabs open at once, at most. Only a few hold a WebView ([LIVE_TABS]). */
        private const val MAX_TABS = 100
        /** Tabs holding a WebView, the one shown included; the others are made again when shown. */
        private const val LIVE_TABS = 4
        private const val LIVE_TABS_LOW_RAM = 2
        /** The loading screen goes by now even when the first page hasn't painted, ms. */
        private const val LOADING_MOST_MS = 8_000L
        /** Set when Raygun's own loading page shows behind the browser. */
        const val EXTRA_OVER_LOADING = "overLoading"
        /** Whether the status bar's icons are dark over that page. */
        const val EXTRA_DARK_ICONS = "darkIcons"
        /** Out of sight, but still drawn. */
        private const val BARELY_THERE = 0.01f
        /** To every frame of a tab leaving the screen: it goes quiet (the page bridge's `hide`). */
        private const val HIDE_MESSAGE = "{\"type\":\"hide\"}"
        /** To every frame of a tab shown again: animations and pictures come back, sound doesn't. */
        private const val SHOW_MESSAGE = "{\"type\":\"show\"}"
        /**
         * Tabs whose history is kept when the browser is made again; the others keep their page.
         * Few, as all of it goes through one Binder call when the browser leaves the screen.
         */
        private const val KEPT_HISTORIES = 2

        // All on :web's main thread. Stop the pages before clearing their storage, including any
        // background player that might otherwise write cookies or report old tabs again.
        private val windows = mutableSetOf<WebsiteActivity>()

        internal fun closeForClear(id: String?) {
            val closing = windows.filter { id == null || it.siteId == id }
            check(closing.none { it.built && (it.playerSave.busy || it.pageFiles.busy) }) {
                "Finish saving the media in this browser before clearing its data."
            }
            closing.forEach {
                it.finish()
                it.releaseBrowser()
            }
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val tabs = mutableListOf<BrowserTab>()
    /** The tab shown. */
    private lateinit var tab: BrowserTab
    private var nextTabId = 1
    /** The tabs' WebViews, one shown. */
    private lateinit var pages: FrameLayout
    private lateinit var titleView: TextView
    private lateinit var hostView: TextView
    private lateinit var shieldView: TextView
    private lateinit var tabsButton: View
    private lateinit var tabsCount: TextView
    /** "In Raygun": shown while the tab shown offers something. */
    private lateinit var offersButton: View
    private lateinit var progress: ProgressBar
    private lateinit var fullScreen: KeptVisibleFrame
    private lateinit var notice: TextView
    private lateinit var downloads: DownloadList
    /** `blob:` files read from pages for downloads. */
    private val pageFiles by lazy { PageFiles(this) }
    private val playerSave by lazy {
        WebsitePlayer(this, { downloads.videosChanged() }, { showNotice(it) }, ::startDownload)
    }
    /** Raygun's process kept as important as the browser while it's open. */
    private val link by lazy { BrowserLink(applicationContext) }
    private var tabList: TabListPopup? = null
    private var bookmarkList: BookmarkListPopup? = null
    /** The site's bookmarks (M46.59), as Raygun had them when the browser opened, then kept here. */
    private var bookmarks: MutableList<Bookmark> = mutableListOf()
    /** Pages' icons by host, for the bookmarks list. */
    private val icons = mutableMapOf<String, Bitmap>()
    private lateinit var moreButton: View
    /** The bar and the pages under it. */
    private var content: View? = null
    /**
     * Opened from Raygun, whose own loading page shows (websites/OpeningPage.tsx): this window
     * stays see-through over it until the first page paints ([appear]).
     */
    private var seeThrough = false
    /** Without one behind (Android 10 and older, or made again): shown until the first page paints. */
    private var loading: View? = null
    /** The last tab was closed by hand: the site opens at its address next time, with no tabs. */
    private var emptied = false
    private val recentlyClosed = mutableListOf<KeptTab>()
    private var keepTabs: Boolean? = null
    private val liveLimit by lazy {
        if (getSystemService(ActivityManager::class.java)?.isLowRamDevice == true) LIVE_TABS_LOW_RAM else LIVE_TABS
    }
    private var customView: View? = null
    private var customCallback: WebChromeClient.CustomViewCallback? = null
    /** The download sheet while it's shown, and the download it's about. */
    private var sheet: View? = null
    private var offered: JSONObject? = null
    /** The sheet for a video on the page while it's shown: Raygun's answer goes to it. */
    private var videoSheet: VideoSheet? = null

    /** The folder picker for "Choose folder…"; its grant is the app's, so Raygun's process can write there. */
    private val pickFolder = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        val download = offered ?: return@registerForActivityResult
        offered = null
        if (tree == null) return@registerForActivityResult
        runCatching {
            contentResolver.takePersistableUriPermission(
                tree,
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        }
        val name = runCatching {
            val folder = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
            contentResolver.query(folder, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
        }.getOrNull() ?: tree.lastPathSegment ?: "Folder"
        startDownload(download, JSONObject().put("kind", "folder").put("uri", tree.toString()).put("name", name))
    }

    /** Raygun's word on this browser's downloads, from its process. */
    private val downloadReports = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val json = intent.getStringExtra(EXTRA_REPORT) ?: return
            downloads.update(json)
            // What a video that was pressed can be saved as.
            val answer = runCatching { JSONObject(json) }.getOrNull()?.optJSONObject("video") ?: return
            videoSheet?.takeIf { it.ticket == answer.optString("ticket") }?.answer(answer)
        }
    }

    /** Raygun's word on the site scripts, from its process. */
    private val scriptReports = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            intent.getStringExtra(EXTRA_REPORT)?.let { scriptsReport(it) }
        }
    }

    private var siteId = ""
    private var session: String? = null
    private lateinit var profile: WebsiteProfile
    private val probes = mutableSetOf<WebView>()
    private var home = ""
    private var blockAds = true
    private var blockPopups = true
    private var videoDownloads = true
    private var videoDownloadGesture = true
    private var nextTabOnClose = true
    private var autoAddWebsites = false
    private var desktop = false
    private var mobileAgent = ""
    @Volatile private var blocklist: Blocklist = Blocklist.builtIn()
    @Volatile private var blockedRequests = 0
    private var blockedPopups = 0

    /** Pages that play go on off screen. */
    private var backgroundPlay = true
    /** Raygun's page bridge; null without one. */
    private var bridgeCode: String? = null
    private var siteScripts: MutableList<SiteScript> = mutableListOf()
    private var suggestions: List<SiteSuggestion> = emptyList()
    /** Suggestions said in a notice while the browser is open (once each), and ones being installed. */
    private val suggested = mutableSetOf<String>()
    private val installing = mutableSetOf<String>()
    /** Raygun's word on site scripts read so far: only the newest is used. */
    private var scriptsHeard = 0
    /** Between onStart and onStop. */
    private var onScreen = false
    /** The tab whose media the notification shows. */
    private var mediaTab: BrowserTab? = null
    /** Whether pages hear how things stand every few seconds (off screen). */
    private var ticking = false
    /** The views are made (not when the browser closed at once, with no request). */
    private var built = false

    override fun onCreate(savedInstanceState: Bundle?) {
        CrashLog.install(this)
        WebProcess.init()
        super.onCreate(savedInstanceState)
        val asked = intent.getStringExtra(EXTRA_REQUEST)
        if (asked == null && savedInstanceState == null) {
            // Only the playing notification opens the browser without a request: for one that's gone.
            finish()
            return
        }
        val request = runCatching { JSONObject(asked ?: "{}") }.getOrDefault(JSONObject())
        siteId = request.optString("id")
        session = request.text("session")
        windows.add(this)
        home = request.optString("home")
        blockAds = request.optBoolean("blockAds", true)
        if (request.has("keepTabs")) {
            keepTabs = savedInstanceState?.getBoolean("keepTabs", request.optBoolean("keepTabs")) ?: request.optBoolean("keepTabs")
        }
        savedInstanceState?.getString("recentlyClosed")?.let { json ->
            recentlyClosed.addAll(parseKeptTabs(JSONArray(json)).take(10))
        }
        blockPopups = request.optBoolean("blockPopups", true)
        fun preference(key: String, default: Boolean): Boolean {
            val initial = request.optBoolean(key, default)
            return savedInstanceState?.getBoolean(key, initial) ?: initial
        }
        videoDownloads = request.optBoolean("videoDownloads", true)
        videoDownloadGesture = videoDownloads && preference("videoDownloadGesture", true)
        nextTabOnClose = preference("nextTabOnClose", true)
        autoAddWebsites = preference("autoAddWebsites", false)
        desktop = request.optBoolean("desktop", false)
        val listPath = request.optString("blocklist").ifBlank { null }
        thread(name = "raygun-blocklist") { blocklist = Blocklist.load(listPath) }
        backgroundPlay = request.optBoolean("backgroundPlay", true)
        seeThrough = savedInstanceState == null &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            intent.getBooleanExtra(EXTRA_OVER_LOADING, false)
        if (seeThrough) {
            darkBarIcons(intent.getBooleanExtra(EXTRA_DARK_ICONS, false))
        } else {
            solidWindow()
            // The loading screen first (M46.59): the rest waits for its first frame.
            val name = request.text("name")
                ?: Uri.parse(request.optString("url").ifBlank { home }).host
                ?: "the site"
            loadingView(name, request.text("icon"), main).also {
                loading = it
                setContentView(it)
            }
        }
        // The page bridge and site scripts are read while the WebView loads.
        val keptScripts = savedInstanceState?.getString("siteScripts")?.let { runCatching { JSONArray(it) }.getOrNull() }
        val scriptList = keptScripts ?: request.optJSONArray("siteScripts")
        var readBridge: String? = null
        var readScripts = mutableListOf<SiteScript>()
        val reading = thread(name = "raygun-site-files") {
            readBridge = readScript(request.text("bridge"))
            readScripts = parseSiteScripts(scriptList)
        }
        suggestions = parseSuggestions(request.optJSONArray("suggestions"))
        bookmarks = parseBookmarks(
            savedInstanceState?.getString("bookmarks")?.let { runCatching { JSONArray(it) }.getOrNull() }
                ?: request.optJSONArray("bookmarks"),
        )
        savedInstanceState?.getStringArrayList("suggested")?.let { suggested.addAll(it) }
        afterFirstFrame {
            if (isFinishing || isDestroyed) return@afterFirstFrame
            // Loads the WebView itself, the slow part of opening.
            mobileAgent = runCatching { WebSettings.getDefaultUserAgent(this) }.getOrDefault("")
            reading.join()
            bridgeCode = readBridge
            siteScripts = readScripts
            build(request, savedInstanceState)
        }
    }

    /** Runs `then` once the window has drawn its first frame (the loading screen). */
    private fun afterFirstFrame(then: () -> Unit) {
        // See-through: once the window is up, so Back already closes it.
        val shown = loading ?: run {
            main.post(then)
            return
        }
        var done = false
        shown.viewTreeObserver.addOnDrawListener {
            if (done) return@addOnDrawListener
            done = true
            // After this frame is handed over, never within it.
            main.post(then)
        }
        // A window that never draws (off screen at once) still gets its browser.
        main.postDelayed({
            if (!done) {
                done = true
                then()
            }
        }, 1_000)
    }

    private fun build(request: JSONObject, savedInstanceState: Bundle?) {
        profile = WebsiteProfile(this, siteId, request.optBoolean("isolatedProfile"))
        profile.cookies.setAcceptCookie(true)
        link.hold()
        thread(name = "raygun-web-files") { forgetOldFiles() }
        buildViews()
        built = true
        ContextCompat.registerReceiver(
            this,
            downloadReports,
            IntentFilter(ACTION_DOWNLOADS),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        ContextCompat.registerReceiver(
            this,
            scriptReports,
            IntentFilter(ACTION_SCRIPTS),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = back()
        })
        val restored = if (savedInstanceState != null) restoreTabs(savedInstanceState) else openKeptTabs(request)
        if (savedInstanceState != null) {
            offered = savedInstanceState.getString("offered")?.let { runCatching { JSONObject(it) }.getOrNull() }
            downloads.restore(savedInstanceState)
        }
        if (!restored) openTab(request.optString("url").ifBlank { home }, opener = null)
        main.postDelayed({ hideLoading() }, LOADING_MOST_MS)
        // What onStart did before the browser was made.
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) started()
    }

    /** The loading screen fades out: the first page painted (or it took too long). */
    private fun hideLoading() {
        appear()
        val shown = loading ?: return
        loading = null
        shown.animate().alpha(0f).setDuration(180).withEndAction {
            (shown.parent as? ViewGroup)?.removeView(shown)
        }.start()
    }

    /** The browser fades in over Raygun's loading page, then covers it for good. */
    private fun appear() {
        if (!seeThrough) return
        seeThrough = false
        darkBarIcons(false)
        val root = content ?: return solidWindow()
        root.animate().alpha(1f).setDuration(180).withEndAction { solidWindow() }.start()
    }

    /** Dark over a light page, light over the browser's own dark bar. */
    private fun darkBarIcons(dark: Boolean) {
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = dark
            isAppearanceLightNavigationBars = dark
        }
    }

    /** An ordinary window: nothing shows through, and Raygun behind it rests. */
    private fun solidWindow() {
        window.setBackgroundDrawable(ColorDrawable(LOADING_BACKGROUND))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) setTranslucent(false)
    }

    /** Closed before it showed: nothing slides away. */
    override fun finish() {
        super.finish()
        @Suppress("DEPRECATION")
        if (seeThrough) overridePendingTransition(0, 0)
    }

    /**
     * The playing notification brings the browser back as it was: nothing new to open, and the
     * first request stays the one read when the browser is made again.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
    }

    private fun back() {
        when {
            sheet != null -> closeSheet()
            customView != null -> hideCustomView()
            tab.webView.canGoBack() -> tab.webView.goBack()
            // A tab a link opened goes, back to the page it came from.
            tabs.size > 1 && tab.opener != null -> closeTab(tab)
            else -> finish()
        }
    }

    private fun label(size: Float, bold: Boolean = false): TextView = TextView(this).apply {
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        if (bold) typeface = Typeface.DEFAULT_BOLD
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
    }

    private fun buildViews() {
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(PANEL)
            setPadding(dp(4), 0, dp(4), 0)
        }
        bar.addView(iconButton(R.drawable.raygun_ic_close, getString(android.R.string.cancel)) { finish() })
        val titles = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(4), 0, dp(4), 0)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleView = label(15f, bold = true)
        hostView = label(12f).apply { alpha = 0.7f }
        titles.addView(titleView)
        titles.addView(hostView)
        bar.addView(titles)
        shieldView = label(13f, bold = true).apply {
            setCompoundDrawablesRelativeWithIntrinsicBounds(R.drawable.raygun_ic_shield, 0, 0, 0)
            compoundDrawablePadding = dp(4)
            setPadding(dp(8), dp(8), dp(8), dp(8))
            contentDescription = "Blocked"
            setOnClickListener { showBlocked() }
        }
        bar.addView(shieldView)
        offersButton = iconButton(R.drawable.raygun_ic_play, "In Raygun") { showOffers() }.apply { visibility = View.GONE }
        bar.addView(offersButton)
        bar.addView(iconButton(R.drawable.raygun_ic_reload, "Reload") { tab.webView.reload() })
        val (button, count) = tabCountButton { showTabs() }
        // Always shown, with one tab too (M46.59).
        tabsButton = button
        tabsCount = count
        bar.addView(button)
        downloads = DownloadList(
            this,
            ask = { question -> send(JSONObject().put("downloadAsk", question)) },
            send = { request -> send(request) },
            host = { panel -> hostSheet(panel) },
            close = { closeSheet() },
            videos = { if (::tab.isInitialized) tab.page.videos.list() else emptyList() },
            videoWaits = { ::tab.isInitialized && tab.page.videos.waiting },
            slideEnabled = { videoDownloadGesture },
            onVideo = { video -> offerVideo(tab, video) },
            images = { if (::tab.isInitialized) tab.page.videos.images() else emptyList() },
            player = playerSave,
            onPage = { url -> openTab(url, tab) },
        )
        bar.addView(downloads.button)
        moreButton = iconButton(R.drawable.raygun_ic_more, "More") { showMenu(moreButton) }
        bar.addView(moreButton)
        column.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)))

        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progressTintList = android.content.res.ColorStateList.valueOf(ACCENT)
            visibility = View.GONE
        }
        column.addView(progress, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3)))

        // The page, with notices over its foot.
        val pageArea = FrameLayout(this)
        pages = FrameLayout(this)
        pageArea.addView(pages, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        notice = pill("") {}.apply {
            background = rounded(PANEL, dp(20).toFloat())
            visibility = View.GONE
        }
        pageArea.addView(
            notice,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
                bottomMargin = dp(16)
                leftMargin = dp(16)
                rightMargin = dp(16)
            },
        )
        column.addView(pageArea, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        // Edge to edge (always, from Android 15): the bars' space is padded, in the bar's colour.
        val root = FrameLayout(this).apply { setBackgroundColor(PANEL) }
        // A camera cutout too (at a side in landscape), and the keyboard below.
        SafeInsets.pad(root, keyboard = true)
        root.addView(column)
        // A page's video full screen: shown to the page while the browser is away and it plays.
        fullScreen = KeptVisibleFrame(this) { ::tab.isInitialized && tab.pageView.keepVisible }.apply {
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
            hold.enabled = { videoDownloadGesture }
            hold.onHold = { since -> prepareVideoSlide(tab, since, full = true) }
        }
        root.addView(fullScreen)
        // The loading screen stays over the page until it paints.
        loading?.let { shown ->
            (shown.parent as? ViewGroup)?.removeView(shown)
            root.addView(shown, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        // See-through until the first page paints; drawn all the same, or the page wouldn't paint.
        if (seeThrough) root.alpha = BARELY_THERE
        content = root
        setContentView(root)
        // The bar's icon buttons say their names when held.
        ControlTooltips.follow(root)
        updateShield()
    }

    // ---- Tabs ----

    /**
     * Opens a tab at `url` (or from a kept `state`), after `opener` when a link opened it. Shown
     * at once unless `show` is false (a long press's Open in new tab). A tab made `live` gets its
     * WebView now; others (tabs restored after the browser was made again) when they're shown.
     */
    private fun openTab(
        url: String?,
        opener: BrowserTab?,
        state: Bundle? = null,
        show: Boolean = true,
        referer: String? = null,
        live: Boolean = true,
    ): BrowserTab? {
        if (tabs.size >= MAX_TABS) {
            showNotice("Close a tab to open another")
            return null
        }
        val made = BrowserTab(nextTabId++, opener?.id)
        made.address = url.orEmpty()
        made.saved = state
        made.lastShown = SystemClock.uptimeMillis()
        tabs.add(made)
        if (show) {
            makeLive(made, referer)
            switchTo(made)
        } else {
            if (live) {
                makeLive(made, referer)
                // Behind the one shown: it loads, but rests like every hidden tab.
                made.webView.onPause()
                trimLive()
            }
            onTabsChanged()
        }
        return made
    }

    /** Gives a tab its WebView (again): from its kept history, else its address. */
    private fun makeLive(owner: BrowserTab, referer: String? = null) {
        if (owner.live) return
        val view = PageWebView(this)
        profile.attach(view)
        owner.attach(view)
        setUp(owner)
        view.visibility = View.GONE
        pages.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        val state = owner.saved
        owner.saved = null
        owner.restoreScroll = owner.scrollY > 0
        val restored = state != null && runCatching { view.restoreState(state) }.getOrNull() != null
        if (!restored && owner.address.isNotBlank()) {
            if (referer != null) view.loadUrl(owner.address, mapOf("Referer" to referer)) else view.loadUrl(owner.address)
        }
    }

    /**
     * A hidden tab lets go of its WebView: its history, address and scroll stay with the tab, and
     * what its page said through the bridge goes. Shown again, it's made anew ([makeLive]).
     */
    private fun release(owner: BrowserTab) {
        if (!owner.live || (::tab.isInitialized && owner === tab)) return
        val view = owner.webView
        val state = Bundle()
        owner.saved = if (runCatching { view.saveState(state) }.getOrNull() != null) state else null
        owner.scrollY = view.scrollY
        view.url?.let { owner.address = it }
        forgetPage(owner)
        owner.detach()
        pages.removeView(view)
        view.stopLoading()
        view.destroy()
    }

    /** Keeps WebViews for the tab shown and the most recently shown, `limit` in all. */
    private fun trimLive(limit: Int = liveLimit) {
        tabs.filter { it.live && !(::tab.isInitialized && it === tab) }
            .sortedByDescending { it.lastShown }
            .drop((limit - 1).coerceAtLeast(0))
            .forEach { release(it) }
    }

    /**
     * A tab leaving the screen goes quiet in every frame (the bridge's `hide`, and [quietScript]
     * for the main frame and same-origin frames): media and plugin media pause, Web Audio is
     * suspended, animations pause. Its WebView is already out of sight (`GONE`) and rests
     * (`onPause`), so Chromium counts the page hidden: rAF and animated pictures stop (the bridge
     * freezes pictures it can read if the page still counts as shown). Nothing plays again on its
     * own when it's shown ([wakeTab]).
     */
    private fun quietTab(owner: BrowserTab) {
        if (!owner.live) return
        owner.pageView.hold.cancel()
        val page = owner.page
        page.frames.forEach { it.tell(HIDE_MESSAGE) }
        runCatching { owner.webView.evaluateJavascript(quietScript(Quiet.HIDE), null) }
        setKeep(owner, false)
        if (page.media != null) {
            page.media = null
            mediaChanged(owner)
        }
        owner.webView.onPause()
        // What the page thinks of itself, for the log: `hidden` is what it should say.
        val view = owner.webView
        main.postDelayed({
            if (owner.live && owner.webView === view && owner !== tab) {
                view.evaluateJavascript("document.visibilityState") { state ->
                    Log.i("RaygunAudio", "a hidden tab's page says it's $state")
                }
            }
        }, 1_000)
    }

    /** A tab shown again: animations and frozen pictures come back; sound and media don't. */
    private fun wakeTab(owner: BrowserTab) {
        if (!owner.live) return
        owner.page.frames.forEach { it.tell(SHOW_MESSAGE) }
        runCatching { owner.webView.evaluateJavascript(quietScript(Quiet.SHOW), null) }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setUp(owner: BrowserTab) {
        val view = owner.webView
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            loadWithOverviewMode = true
            useWideViewPort = true
            builtInZoomControls = true
            displayZoomControls = false
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = !blockPopups
            mediaPlaybackRequiresUserGesture = true
            userAgentString = if (desktop) DESKTOP_AGENT else mobileAgent
        }
        profile.cookies.setAcceptThirdPartyCookies(view, true)
        view.webViewClient = Client(owner)
        view.webChromeClient = Chrome(owner)
        view.setDownloadListener { url, userAgent, disposition, mime, length ->
            offerDownload(owner, url, userAgent, disposition, mime, length)
        }
        // A long press on a link or a picture: what browsers offer ([onCreateContextMenu]).
        registerForContextMenu(view)
        owner.pageView.hold.enabled = { videoDownloadGesture }
        owner.pageView.hold.onHold = { since -> prepareVideoSlide(owner, since, full = false) }
        addFileReading(view)
        addPageScripts(owner)
    }

    /**
     * What `blob:` downloads need: the bytes' channel ([PageFiles]) and the hook that keeps each
     * blob (and a link's `download` name) a while ([FILES_HOOK]), in every frame before the page.
     */
    private fun addFileReading(view: WebView) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            runCatching { WebViewCompat.addWebMessageListener(view, FILES_NAME, setOf("*"), pageFiles) }
                .onFailure { Log.w("RaygunAudio", "pages can't hand over files", it) }
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            runCatching { WebViewCompat.addDocumentStartJavaScript(view, FILES_HOOK, setOf("*")) }
                .onFailure { Log.w("RaygunAudio", "the download hook couldn't be added", it) }
        }
    }

    /** Files read for downloads that were never taken (a sheet cancelled), after a day. */
    private fun forgetOldFiles() {
        val day = 24L * 60 * 60 * 1000
        val now = System.currentTimeMillis()
        filesFolder(this).listFiles()?.forEach { if (now - it.lastModified() > day) it.delete() }
    }

    private fun switchTo(next: BrowserTab) {
        val previous = if (::tab.isInitialized) tab else null
        tab = next
        makeLive(next)
        next.lastShown = SystemClock.uptimeMillis()
        if (previous != null && previous !== next && previous.live) {
            previous.webView.visibility = View.GONE
            quietTab(previous)
        }
        next.webView.visibility = View.VISIBLE
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) next.webView.onResume()
        if (previous != null && previous !== next) wakeTab(next)
        if (previous != null && previous !== next && customView != null) hideCustomView()
        titleView.text = next.title
        hostView.text = Uri.parse(next.shownAddress).host ?: next.shownAddress
        progress.progress = next.progress
        progress.visibility = if (next.progress < 100) View.VISIBLE else View.GONE
        onTabsChanged()
        updateOffersButton()
        next.heldJump?.let { held ->
            next.heldJump = null
            showHeldJump(next, held)
        }
        trimLive()
        if (previous != null && previous !== next) report()
    }

    // Back and automatically closed pages still return to their opener.
    private fun closeTab(closing: BrowserTab, policy: AfterTabClose = AfterTabClose.OPENER) {
        val index = tabs.indexOf(closing)
        if (index < 0) return
        val item = closing.kept()
        if (isWeb(item.url) && item.url.length <= 4096) {
            recentlyClosed.removeAll { it.url == item.url }
            recentlyClosed.add(0, item)
            if (recentlyClosed.size > 10) recentlyClosed.removeAt(10)
        }
        if (tabs.size == 1) {
            emptied = true
            finish()
            return
        }
        val next = replacementTab(tabs, index, tab, policy)
        tabs.removeAt(index)
        // Tabs it opened now count as opened from where it came from.
        tabs.forEach { if (it.opener == closing.id) it.opener = closing.opener }
        next?.let(::switchTo)
        if (closing.live) {
            forgetPage(closing)
            val view = closing.webView
            closing.detach()
            pages.removeView(view)
            view.stopLoading()
            view.destroy()
        }
        onTabsChanged()
    }

    private fun reopen(item: KeptTab) {
        if (!isWeb(item.url)) return
        val opened = openTab(item.url, opener = null, show = false, live = false) ?: return
        opened.title = item.title
        opened.scrollY = item.scrollY
        recentlyClosed.remove(item)
        switchTo(opened)
    }

    private fun newTab() {
        openTab(home, opener = null)
    }

    /** The tab button says how many tabs are open (from one on); the list follows changes. */
    private fun onTabsChanged() {
        val count = tabs.size
        tabsCount.setTextSize(TypedValue.COMPLEX_UNIT_SP, if (count > 99) 8f else 11f)
        tabsCount.show(count.toString())
        tabsButton.contentDescription = if (count == 1) "1 tab" else "$count tabs"
        tabList?.refresh()
    }

    private fun showTabs() {
        tabList?.dismiss()
        val list = TabListPopup(
            this,
            tabs = { tabs },
            current = { tab },
            onPick = { picked -> if (picked in tabs) switchTo(picked) },
            onClose = { closing ->
                closeTab(closing, if (nextTabOnClose) AfterTabClose.BELOW else AfterTabClose.FIRST)
            },
            onNew = { newTab() },
        )
        list.onDismiss = { if (tabList === list) tabList = null }
        tabList = list
        list.show(tabsButton)
    }

    /** The link the person last touched in `view`, when it was one (its full address). */
    private fun linkAt(view: WebView): String? {
        val hit = view.hitTestResult
        return when (hit.type) {
            WebView.HitTestResult.SRC_ANCHOR_TYPE -> hit.extra
            WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> {
                // A linked picture: `extra` is the picture; the link comes with the focused node.
                val message = main.obtainMessage()
                view.requestFocusNodeHref(message)
                message.data?.getString("url")
            }
            else -> null
        }?.takeIf { it.isNotBlank() }
    }

    /** The picture the person last touched in `view`, when it was one (its address). */
    private fun pictureAt(view: WebView): String? {
        val hit = view.hitTestResult
        return when (hit.type) {
            WebView.HitTestResult.IMAGE_TYPE, WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> hit.extra
            else -> null
        }?.takeIf { it.isNotBlank() }
    }

    /**
     * A long press on a link or a picture: what browsers offer. Links: Open in new tab, Open in
     * background tab, Copy link address, Download link, Share link. Pictures: Open image in new
     * tab, Download image, Copy image address, Share image. A linked picture gets both.
     */
    override fun onCreateContextMenu(menu: ContextMenu, view: View, menuInfo: ContextMenu.ContextMenuInfo?) {
        super.onCreateContextMenu(menu, view, menuInfo)
        val owner = tabs.firstOrNull { it.live && it.webView === view } ?: return
        val hold = if (customView != null) fullScreen.hold else owner.pageView.hold
        if (hold.taken || sheet != null) return
        val link = linkAt(owner.webView)?.takeIf { isWeb(it) }
        val picture = pictureAt(owner.webView)
        val items = contextItems(link, picture)
        if (items.isEmpty()) return
        if (picture == null && owner.page.videos.staleLink(link, owner.webView.url, hold.downAt)) return
        hold.cancel()
        menu.setHeaderTitle(link ?: picture?.takeIf { isWeb(it) } ?: "Image")
        items.forEachIndexed { index, item ->
            menu.add(0, index + 1, index, item.title).setOnMenuItemClickListener {
                when (item) {
                    ContextItem.OPEN_TAB -> openLinkTab(owner, link ?: return@setOnMenuItemClickListener true, show = true)
                    ContextItem.OPEN_BACKGROUND -> openLinkTab(owner, link ?: return@setOnMenuItemClickListener true, show = false)
                    ContextItem.COPY_LINK -> copyText("Link", link ?: "")
                    ContextItem.DOWNLOAD_LINK -> link?.let { downloadAddress(owner, it, null) }
                    ContextItem.SHARE_LINK -> link?.let { shareText(it) }
                    ContextItem.OPEN_IMAGE -> picture?.let { openLinkTab(owner, it, show = true) }
                    ContextItem.DOWNLOAD_IMAGE -> picture?.let { downloadAddress(owner, it, pictureType(it)) }
                    ContextItem.COPY_IMAGE -> copyText("Image address", picture ?: "")
                    ContextItem.SHARE_IMAGE -> picture?.let { sharePicture(owner, it) }
                }
                true
            }
        }
    }

    private fun isWeb(address: String): Boolean = Uri.parse(address).scheme?.lowercase().let { it == "http" || it == "https" }

    /** A link opened in a tab of its own, shown or behind this one (with a notice to switch). */
    private fun openLinkTab(owner: BrowserTab, address: String, show: Boolean) {
        val target = Uri.parse(address)
        val made = openTab(
            address,
            owner,
            show = show,
            referer = refererFor(owner.webView.url, target, sameSite(owner, target.host)),
        )
        if (made != null && !show) showNotice("Opened in a new tab", "Switch") { if (made in tabs) switchTo(made) }
    }

    /** A link or picture downloaded as if the page had started it. */
    private fun downloadAddress(owner: BrowserTab, address: String, mime: String?) {
        offerDownload(owner, address, owner.webView.settings.userAgentString, null, mime, -1)
    }

    private fun shareText(text: String) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
        runCatching { startActivity(Intent.createChooser(send, "Share")) }
    }

    /** Shares the picture itself: fetched as the page would (or read from it), then the share sheet. */
    private fun sharePicture(owner: BrowserTab, address: String) {
        val share = { file: java.io.File?, mime: String? ->
            if (file == null) {
                showNotice("The picture couldn't be shared")
            } else {
                runCatching {
                    startActivity(Storage(this).share(file.path, mime?.takeIf { it.startsWith("image/") } ?: "image/*", "Share image"))
                }.onFailure { showNotice("The picture couldn't be shared") }
            }
        }
        if (address.startsWith("blob:", ignoreCase = true)) {
            pageFiles.read(owner.webView, address) { read, _ -> share(read?.file, read?.mime) }
            return
        }
        val agent = owner.webView.settings.userAgentString
        val referer = owner.webView.url?.takeIf { isWeb(it) }
        val cookies = if (isWeb(address)) profile.cookies.getCookie(address) else null
        thread(name = "raygun-share-picture") {
            val fetched = fetchToCache(this, address, agent, referer, cookies)
            main.post { if (!isDestroyed) share(fetched?.first, fetched?.second) }
        }
    }

    private fun copyText(label: String, text: String) {
        if (text.isEmpty()) return
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        clipboard.setPrimaryClip(ClipData.newPlainText(label, text))
        // Android 13 and later say so themselves.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) showNotice("$label copied")
    }

    /**
     * A new window a page asked for ([newWindowAction]): a tab for a link the person tapped, a
     * held tab for one to another site, else the page in its own tab or a blocked popup.
     */
    private fun newWindow(owner: BrowserTab, target: Uri, userGesture: Boolean, tappedLink: Boolean) {
        if (owner !in tabs) return
        val address = target.toString()
        val scheme = target.scheme?.lowercase()
        val web = scheme == "http" || scheme == "https"
        if (!web && scheme != "blob" && scheme != "data") {
            if (scheme != "about") holdAppLink(owner, target)
            return
        }
        val sameSite = web && sameSite(owner, target.host)
        val referer = refererFor(owner.webView.url, target, sameSite)
        when (newWindowAction(blockPopups, userGesture, web && tappedLink, sameSite)) {
            NewWindow.TAB -> openTab(address, owner, referer = referer)
            NewWindow.HELD_TAB -> {
                blockedPopups += 1
                updateShield()
                showNotice("Link to ${target.host} held", "Open in new tab") {
                    if (owner in tabs) openTab(address, owner, referer = referer)
                }
            }
            NewWindow.HERE -> owner.webView.loadUrl(address)
            NewWindow.BLOCKED -> {
                blockedPopups += 1
                updateShield()
                if (owner === tab) {
                    showNotice("Popup blocked", "Open") { if (owner in tabs) owner.webView.loadUrl(address) }
                }
            }
        }
    }

    // ---- The bar, the blocker and notices ----

    private fun applyAgent() {
        val agent = if (desktop) DESKTOP_AGENT else mobileAgent
        tabs.forEach { if (it.live) it.webView.settings.userAgentString = agent }
    }

    private fun updateShield() {
        val total = blockedRequests + blockedPopups
        shieldView.text = if (blockAds || blockPopups) total.toString() else "off"
        shieldView.alpha = if (blockAds || blockPopups) 1f else 0.5f
    }

    private fun countRequest() {
        blockedRequests += 1
        main.post { updateShield() }
    }

    private fun showBlocked() {
        val text = if (!blockAds && !blockPopups) {
            "The blocker is off for this site"
        } else {
            val requests = if (blockedRequests == 1) "1 ad or tracker" else "$blockedRequests ads and trackers"
            val popups = if (blockedPopups == 1) "1 popup or redirect" else "$blockedPopups popups and redirects"
            "Blocked $requests and $popups · ${String.format(java.util.Locale.getDefault(), "%,d", blocklist.size)} sites listed"
        }
        Toast.makeText(this, text, Toast.LENGTH_LONG).show()
    }

    /** A short notice at the page's foot; `action` adds a button to it. */
    private fun showNotice(text: String, action: String? = null, onAction: () -> Unit = {}) {
        notice.text = if (action != null) "$text · $action" else text
        notice.setOnClickListener {
            notice.visibility = View.GONE
            onAction()
        }
        notice.visibility = View.VISIBLE
        main.removeCallbacksAndMessages(notice)
        main.postAtTime({ notice.visibility = View.GONE }, notice, android.os.SystemClock.uptimeMillis() + 4000)
    }

    private fun showBrowserSettings() {
        val options = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(8), dp(18), 0)
        }
        fun option(key: String, label: String, on: Boolean, enabled: Boolean = true) {
            options.addView(android.widget.CheckBox(this).apply {
                text = label
                isChecked = on
                isEnabled = enabled
                minHeight = dp(48)
                setOnCheckedChangeListener { _, checked ->
                    // These preferences apply to every site, including other open windows.
                    for (window in windows) {
                        when (key) {
                            "videoDownloadGesture" -> {
                                window.videoDownloadGesture = window.videoDownloads && checked
                                window.cancelVideoGesture()
                            }
                            "nextTabOnClose" -> window.nextTabOnClose = checked
                            "autoAddWebsites" -> window.autoAddWebsites = checked
                        }
                    }
                    val change = JSONObject().put("key", key).put("value", checked)
                    send(JSONObject().put("id", siteId).put("browserSetting", change))
                }
            })
        }
        option("videoDownloadGesture", "Slide to download videos", videoDownloadGesture, videoDownloads)
        if (!videoDownloads) {
            options.addView(TextView(this).apply { text = "Enable page downloads in Settings → Browse first." })
        }
        option("nextTabOnClose", "After closing a tab, select the tab below instead of the top tab", nextTabOnClose)
        option("autoAddWebsites", "Add new websites to Quick access", autoAddWebsites)
        android.app.AlertDialog.Builder(this)
            .setTitle("Browser settings")
            .setView(android.widget.ScrollView(this).apply { addView(options) })
            .setPositiveButton("Done", null)
            .show()
    }

    private fun showMenu(anchor: View) {
        val view = tab.webView
        val menu = PopupMenu(this, anchor)
        menu.menu.add(0, 7, 0, "New tab")
        val closed = recentlyClosed.toList()
        if (closed.isNotEmpty()) {
            val recent = menu.menu.addSubMenu("Recently closed")
            closed.forEachIndexed { index, item ->
                recent.add(0, 20 + index, index, item.title.ifBlank { item.url }.take(80))
            }
            recent.add(0, 30, 11, "Clear recently closed")
        }
        keepTabs?.let { enabled ->
            menu.menu.add(0, 11, 7, "Keep tabs for this site").apply {
                isCheckable = true
                isChecked = enabled
            }
        }
        if (canBookmark()) {
            val page = view.url?.takeIf { isWeb(it) }
            menu.menu.add(0, 8, 0, if (page != null && bookmarkOf(page) != null) "Edit bookmark" else "Add bookmark")
                .isEnabled = page != null
            menu.menu.add(0, 9, 0, "Bookmarks")
        }
        menu.menu.add(0, 1, 1, "Forward").isEnabled = view.canGoForward()
        menu.menu.add(0, 2, 2, "Home")
        val videos = tab.page.videos.list()
        if (videos.isNotEmpty()) menu.menu.add(0, 10, 3, if (videos.size == 1) "Download video…" else "Download videos…")
        if (tab.page.videos.images().isNotEmpty()) menu.menu.add(0, 12, 3, "Download images and GIFs…")
        menu.menu.add(0, 3, 3, "Share link")
        menu.menu.add(0, 4, 4, "Open in another browser")
        menu.menu.add(0, 5, 5, "Desktop site").apply {
            isCheckable = true
            isChecked = desktop
        }
        menu.menu.add(0, 6, 6, "Block ads on this site").apply {
            isCheckable = true
            isChecked = blockAds
        }
        menu.menu.add(0, 13, 8, "Browser settings")
        // Site scripts: each extension's switch, then the ones this page could use.
        val scripts = siteScripts.toList()
        scripts.forEachIndexed { index, script ->
            menu.menu.add(0, SCRIPT_ITEMS + index, 10 + index, script.name).apply {
                isCheckable = true
                isChecked = script.on
            }
        }
        val installable = suggestionsFor(Uri.parse(view.url ?: tab.address))
        installable.forEachIndexed { index, suggestion ->
            val busy = suggestion.id in installing
            menu.menu.add(
                0,
                SUGGESTION_ITEMS + index,
                80 + index,
                if (busy) "Installing ${suggestion.name}…" else "Install ${suggestion.name}…",
            ).isEnabled = !busy
        }
        menu.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                in SCRIPT_ITEMS until SCRIPT_ITEMS + scripts.size -> toggleScript(scripts[item.itemId - SCRIPT_ITEMS])
                in SUGGESTION_ITEMS until SUGGESTION_ITEMS + installable.size ->
                    install(installable[item.itemId - SUGGESTION_ITEMS])
                1 -> view.goForward()
                2 -> view.loadUrl(home)
                3 -> {
                    val send = Intent(Intent.ACTION_SEND)
                        .setType("text/plain")
                        .putExtra(Intent.EXTRA_TEXT, view.url ?: home)
                    startActivity(Intent.createChooser(send, "Share"))
                }
                4 -> openOutside(Uri.parse(view.url ?: home))
                5 -> {
                    desktop = !desktop
                    applyAgent()
                    view.reload()
                }
                6 -> {
                    blockAds = !blockAds
                    blockedRequests = 0
                    updateShield()
                    report()
                    view.reload()
                }
                7 -> newTab()
                13 -> showBrowserSettings()
                11 -> {
                    keepTabs = keepTabs != true
                    report(changedTabs = true)
                }
                in 20..29 -> closed.getOrNull(item.itemId - 20)?.let(::reopen)
                30 -> {
                    recentlyClosed.clear()
                    report()
                }
                8 -> markCurrent()
                9 -> showBookmarks()
                10 -> if (videos.size == 1) offerVideo(tab, videos.first()) else downloads.showPanel()
                12 -> downloads.showPanel(showImages = true)
            }
            true
        }
        menu.show()
    }

    // ---- Bookmarks (M46.59) ----

    /** The user's sites have bookmarks; pages opened for sources don't. */
    private fun canBookmark(): Boolean = siteId.isNotEmpty() && !siteId.startsWith("source-")

    private fun bookmarkOf(url: String): Bookmark? = bookmarks.firstOrNull { sameAddress(it.url, url) }

    /** To Raygun, which keeps the site's bookmarks. */
    private fun sendBookmark(action: String, bookmark: Bookmark) {
        val change = JSONObject().put("site", siteId).put("action", action).put("url", bookmark.url)
        if (action != "remove") change.put("title", bookmark.title)
        send(JSONObject().put("bookmark", change))
        bookmarkList?.refresh()
    }

    /** The page shown, bookmarked (with a notice offering to edit), or its bookmark's sheet. */
    private fun markCurrent() {
        val url = tab.webView.url?.takeIf { isWeb(it) } ?: return
        bookmarkOf(url)?.let { editBookmark(it) } ?: run {
            val host = Uri.parse(url).host ?: url
            val made = Bookmark(url, tab.title.trim().ifBlank { host })
            bookmarks.add(made)
            sendBookmark("add", made)
            showNotice("Bookmarked", "Edit") { if (made in bookmarks) editBookmark(made) }
        }
    }

    private fun editBookmark(bookmark: Bookmark) {
        hostSheet(
            bookmarkPanel(
                bookmark,
                onSave = { name ->
                    closeSheet()
                    val title = name.trim().ifBlank { bookmark.host }
                    if (title != bookmark.title && bookmark in bookmarks) {
                        bookmark.title = title
                        sendBookmark("rename", bookmark)
                    }
                },
                onRemove = {
                    closeSheet()
                    removeBookmark(bookmark)
                },
                onCancel = { closeSheet() },
            ),
        )
    }

    private fun removeBookmark(bookmark: Bookmark) {
        if (!bookmarks.remove(bookmark)) return
        sendBookmark("remove", bookmark)
        showNotice("Bookmark removed", "Undo") {
            if (bookmarks.none { it.url == bookmark.url }) {
                bookmarks.add(bookmark)
                sendBookmark("add", bookmark)
            }
        }
    }

    private fun showBookmarks() {
        bookmarkList?.dismiss()
        val list = BookmarkListPopup(
            this,
            bookmarks = { bookmarks },
            icon = { host -> icons[host] },
            currentMarked = { tab.webView.url?.let { bookmarkOf(it) } != null },
            onOpen = { picked -> tab.webView.loadUrl(picked.url) },
            onOpenNew = { picked -> openTab(picked.url, opener = null) },
            onRename = { picked -> editBookmark(picked) },
            onRemove = { picked -> removeBookmark(picked) },
            onMarkCurrent = { markCurrent() },
        )
        list.onDismiss = { if (bookmarkList === list) bookmarkList = null }
        bookmarkList = list
        list.show(moreButton)
    }

    // ---- Videos ----

    private fun cancelVideoGesture() {
        if (::tab.isInitialized && tab.live) tab.pageView.hold.cancel()
        if (::fullScreen.isInitialized) fullScreen.hold.cancel()
    }

    /** A hold only arms the hint. Resolve the same player again on release, since the site can
     * replace a clip in place. Native full-screen controls may swallow the page's touch event. */
    private fun prepareVideoSlide(owner: BrowserTab, since: Long, full: Boolean): (() -> Unit)? {
        fun valid() = videoDownloadGesture && owner === tab && owner.live && sheet == null &&
            full == (customView != null) && !isFinishing && !isDestroyed
        if (!valid()) return null
        val videos = owner.page.videos
        fun candidates() = videos.held(since).ifEmpty {
            if (full) VideoWords.fullScreen(videos.list()) else emptyList()
        }
        val held = candidates()
        if (held.isEmpty()) return null
        return release@{
            if (!valid()) return@release
            val current = candidates()
            if (!VideoWords.sameSelection(held, current)) return@release
            val video = current.singleOrNull()
            when {
                video == null || (full && video.waiting) -> downloads.showPanel()
                video.waiting -> showNotice(VideoWords.PLAY_FIRST)
                else -> offerVideo(owner, video)
            }
        }
    }

    /** The options for a video on the page: Raygun looks at it and the sheet shows what there is. */
    private fun offerVideo(owner: BrowserTab, video: PageVideo) {
        if (owner !in tabs || !owner.live) return
        if (video.image) return offerPicture(owner, video)
        val agent = owner.webView.settings.userAgentString
        val cookies = { address: String ->
            profile.cookies.getCookie(address)?.takeIf { it.isNotBlank() }
        }
        val shown = VideoSheet(
            this,
            video,
            UUID.randomUUID().toString(),
            agent,
            cookies,
            onDownload = { request, folder -> takeVideo(owner, video, request, folder) },
            onClose = { closeSheet() },
        )
        hostSheet(shown.panel)
        videoSheet = shown
        if (!video.protected && !video.madeByPage &&
            (video.record == null || video.tracks.isNotEmpty() || video.sources.isNotEmpty() || video.streams.isNotEmpty())
        ) {
            val ask = video.ask(shown.ticket, agent, cookies).put("pageUrl", owner.shownAddress)
            send(JSONObject().put("videoAsk", ask))
        }
    }

    /** A local save is authorized for this tab, frame, element and source revision only. */
    private fun localSave(owner: BrowserTab, item: PageVideo, mode: String): JSONObject =
        JSONObject().put("mode", mode).put("tab", owner.id).put("frame", item.frame)
            .put("id", item.id).put("version", item.version)
            .put("bytes", if (mode == "file" || mode == "image") item.blobSize.toLong() else 0)

    private fun offerPicture(owner: BrowserTab, image: PageVideo) {
        val address = image.sources.firstOrNull()?.url
        if (address == null && !image.inline) return
        val title = image.title.ifBlank { "Image" }
        val mime = image.imageType
        val request = JSONObject().put("url", address ?: "blob:raygun-image").put("name", title)
            .put("pageUrl", owner.shownAddress).put("referer", image.page).put("image", true)
            .put("userAgent", owner.webView.settings.userAgentString).put("mime", mime)
        if (address == null) request.put("player", localSave(owner, image, "image"))
        else request.put("cookies", profile.cookies.getCookie(address))
        showSheet(request, title, mime, image.blobSize.toLong(), Uri.parse(image.page).host)
    }

    /** Choose the folder before asking the selected frame to start work. */
    private fun takeVideo(owner: BrowserTab, video: PageVideo, request: JSONObject, folder: Boolean) {
        closeSheet()
        if (owner !in tabs || !owner.live || video.protected) return
        request.put("pageUrl", owner.shownAddress)
        val mode = request.remove("recordMode") as? String
        if (mode != null || video.madeByPage) {
            val spec = localSave(owner, video, mode ?: "file").put("audio", request.remove("recordAudio"))
            request.put("player", spec)
        }
        if (folder) chooseFolder(request)
        else startDownload(request, request.optJSONObject("destination") ?: JSONObject().put("kind", "downloads"))
    }

    /** Asks for a folder; the download goes on with it. */
    private fun chooseFolder(download: JSONObject) {
        offered = download
        runCatching { pickFolder.launch(null) }.onFailure {
            offered = null
            showNotice("No folder picker on this phone")
        }
    }

    // ---- Downloads ----

    /**
     * A download the page started (a link to a file, or a response sent as an attachment): the
     * sheet asks where it goes. Web addresses go to Raygun with the page's cookies, User-Agent
     * and Referer; `blob:` files are read from the page and `data:` ones decoded here first, into
     * the cache Raygun takes them from ([PageFiles], [writeDataUrl]).
     */
    private fun offerDownload(owner: BrowserTab, url: String, userAgent: String?, disposition: String?, mime: String?, length: Long) {
        val scheme = Uri.parse(url).scheme?.lowercase()
        val type = mime?.substringBefore(';')?.trim()?.takeIf { it.isNotEmpty() && it != "application/octet-stream" }
        val page = owner.webView.url?.takeIf { it.startsWith("http") }
        val download = JSONObject()
            .put("url", url)
            .put("userAgent", userAgent?.takeIf { it.isNotBlank() } ?: owner.webView.settings.userAgentString)
            .put("referer", page ?: tabs.firstOrNull { it.id == owner.opener }?.shownAddress ?: home)
            .put("contentDisposition", disposition)
            .put("mime", type)
            .put("size", if (length > 0) length.toDouble() else JSONObject.NULL)
        // A tab a link opened only for the file (nothing loaded in it) goes again, once its
        // WebView is out of this call.
        if (tabs.size > 1 && owner.opener != null && owner.webView.copyBackForwardList().size == 0) {
            main.post { if (owner in tabs) closeTab(owner) }
        }
        val from = Uri.parse(download.optString("referer")).host
        when (scheme) {
            "http", "https" -> {
                profile.cookies.getCookie(url)?.takeIf { it.isNotBlank() }?.let { download.put("cookies", it) }
                // A link's `download` name, when the page noted one (the hook in every page).
                owner.webView.evaluateJavascript(downloadNameScript(url)) { answer ->
                    val noted = runCatching { JSONArray("[$answer]").optString(0) }.getOrNull()
                    val name = fileNameFor(url, disposition, noted, type)
                    showSheet(download.put("name", name), name, type, length, from)
                }
            }
            "data" -> {
                val written = writeDataUrl(this, url)
                if (written == null) {
                    showNotice("This download can't be saved from here")
                    return
                }
                val (file, dataType) = written
                val kind = type ?: dataType
                download.put("url", "data:")
                    .put("mime", kind)
                    .put("localFile", file.path)
                    .put("size", file.length().toDouble())
                owner.webView.evaluateJavascript(downloadNameScript(url)) { answer ->
                    val noted = runCatching { JSONArray("[$answer]").optString(0) }.getOrNull()
                    val name = fileNameFor(url, disposition, noted, kind)
                    showSheet(download.put("name", name), name, kind, file.length(), from)
                }
            }
            "blob" -> {
                showNotice("Reading the file…")
                pageFiles.read(owner.webView, url) { read, error ->
                    if (read == null) {
                        showNotice(error ?: "This download can't be saved from here")
                        return@read
                    }
                    notice.visibility = View.GONE
                    val kind = read.mime.ifBlank { null } ?: type
                    val name = fileNameFor(url, disposition, read.name, kind)
                    download.put("mime", kind)
                        .put("localFile", read.file.path)
                        .put("size", read.written.toDouble())
                    showSheet(download.put("name", name), name, kind, read.written, from)
                }
            }
            else -> showNotice("This download can't be saved from here")
        }
    }

    /** The name a download is offered under: the server's, the link's `download` name, else a guess. */
    private fun fileNameFor(url: String, disposition: String?, noted: String?, type: String?): String =
        dispositionName(disposition)
            ?: noted?.trim()?.takeIf { it.isNotEmpty() }?.substringAfterLast('/')
            ?: if (url.startsWith("http", ignoreCase = true)) {
                URLUtil.guessFileName(url, disposition, type)
            } else {
                URLUtil.guessFileName("https://page/download", null, type)
            }

    private fun showSheet(download: JSONObject, name: String, type: String?, length: Long, from: String?) {
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(PANEL, dp(20).toFloat())
            setPadding(dp(20), dp(20), dp(20), dp(16))
            isClickable = true
        }
        panel.addView(label(13f).apply {
            text = when {
                !download.optBoolean("image") -> "Download file"
                type == "image/gif" -> "Download GIF"
                else -> "Download image"
            }
            alpha = 0.7f
        })
        panel.addView(label(17f, bold = true).apply {
            text = name
            maxLines = 3
            setPadding(0, dp(6), 0, dp(4))
        })
        val details = listOfNotNull(
            length.takeIf { it > 0 }?.let { Formatter.formatShortFileSize(this, it) },
            type,
        ).joinToString(" · ")
        if (details.isNotEmpty()) panel.addView(label(14f).apply { text = details })
        from?.let { host ->
            panel.addView(label(13f).apply {
                text = "From $host"
                alpha = 0.7f
            })
        }
        val choice = { text: String, filled: Boolean, action: () -> Unit ->
            pill(text, filled) { action() }.apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)).apply {
                    topMargin = dp(10)
                }
                if (!filled) background = rounded(0x22FFFFFF, dp(24).toFloat())
            }
        }
        panel.addView(choice("Download to Download/Raygun", true) {
            closeSheet()
            startDownload(download, JSONObject().put("kind", "downloads"))
        }.apply { (layoutParams as LinearLayout.LayoutParams).topMargin = dp(18) })
        panel.addView(choice("Choose folder…", false) {
            closeSheet()
            chooseFolder(download)
        })
        panel.addView(choice(getString(android.R.string.cancel), false) { closeSheet() })
        hostSheet(android.widget.ScrollView(this).apply { addView(panel) })
    }

    /** `panel` at the window's foot over the dimmed page; a tap outside or Back closes it. */
    private fun hostSheet(panel: View) {
        closeSheet()
        val root = window.decorView.findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as? FrameLayout ?: return
        val scrim = FrameLayout(this).apply {
            setBackgroundColor(SCRIM)
            isClickable = true
            setOnClickListener { closeSheet() }
        }
        scrim.addView(
            panel,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                gravity = Gravity.BOTTOM
                setMargins(dp(8), 0, dp(8), dp(8))
            },
        )
        root.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        sheet = scrim
    }

    private fun closeSheet() {
        if (::downloads.isInitialized) downloads.panelClosed()
        videoSheet?.closed()
        videoSheet = null
        val shown = sheet ?: return
        // A name typed in the sheet: its keyboard goes with it.
        shown.findFocus()?.let { field ->
            getSystemService(android.view.inputmethod.InputMethodManager::class.java)
                ?.hideSoftInputFromWindow(field.windowToken, 0)
        }
        (shown.parent as? ViewGroup)?.removeView(shown)
        sheet = null
    }

    /**
     * Hands the download to Raygun, which downloads it and shows it in its notifications; its
     * ticket names it in Raygun's word back, which the Downloads button and panel show (and the
     * request goes again until Raygun has heard it, [DownloadList]).
     */
    private fun startDownload(download: JSONObject, destination: JSONObject) {
        download.put("siteId", siteId)
        val spec = download.remove("player") as? JSONObject
        if (spec != null) {
            val owner = tabs.firstOrNull { it.id == spec.optInt("tab") && it.live }
            if (owner == null || owner !== tab) return showNotice("The tab changed. Try again.")
            return playerSave.start(owner, owner.page.videos, spec, download, destination)
        }
        val ticket = UUID.randomUUID().toString()
        download.put("destination", destination).put("ticket", ticket)
        send(JSONObject().put("download", download))
        val folder = if (destination.optString("kind") == "folder") destination.optString("name") else "Download/Raygun"
        downloads.add(ticket, download.text("shownName") ?: download.optString("name"), folder, download)
    }

    /** To Raygun's process: reports, downloads and questions about them. */
    private fun send(json: JSONObject) {
        session?.let { json.put("session", it) }
        sendBroadcast(Intent(ACTION_REPORT).setPackage(packageName).putExtra(EXTRA_REPORT, json.toString()))
    }

    // ---- Links ----

    /**
     * A link to another app. An `intent:` link's web fallback opens here; anything else stays,
     * with a notice: only the menu's "Open in another browser" leaves.
     */
    private fun holdAppLink(owner: BrowserTab, uri: Uri) {
        if (uri.scheme.equals("intent", ignoreCase = true)) {
            val fallback = runCatching {
                Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME).getStringExtra("browser_fallback_url")
            }.getOrNull()
            val scheme = fallback?.let { Uri.parse(it).scheme?.lowercase() }
            if (fallback != null && (scheme == "https" || scheme == "http")) {
                owner.webView.loadUrl(fallback)
                return
            }
        }
        blockedPopups += 1
        updateShield()
        if (owner === tab) showNotice("Link to another app held")
    }

    /** A jump to another site, held: said now when its tab is shown, else when it next is. */
    private fun showHeldJump(owner: BrowserTab, uri: Uri) {
        if (owner !== tab) {
            owner.heldJump = uri
            return
        }
        showNotice("Leaving for ${uri.host} held", "Go") { if (owner in tabs) owner.webView.loadUrl(uri.toString()) }
    }

    private fun openOutside(uri: Uri) {
        runCatching {
            startActivity(Intent.createChooser(Intent(Intent.ACTION_VIEW, uri), "Open with"))
        }
    }

    private fun sameSite(owner: BrowserTab, host: String?): Boolean = Blocklist.site(host) == owner.pageSite

    private inner class Client(private val owner: BrowserTab) : WebViewClient() {
        /** Kept here, as requests are heard of off the main thread. */
        private val notes = owner.page.videos

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (request.isForMainFrame) return null
            val host = request.url.host ?: return null
            if (!blockAds || sameSite(owner, host) || !blocklist.blocks(host)) {
                notes.note(request.url.toString())
                return null
            }
            countRequest()
            return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(EMPTY))
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") {
                if (scheme != "about" && scheme != "data" && scheme != "blob") holdAppLink(owner, uri)
                return scheme != "about"
            }
            // Leaving for another site: a tap doesn't prove much (the browser counts any navigation
            // within seconds of a tap as tapped, which is how tap-to-redirect ads work), so it's held
            // with a notice. Server redirects of a navigation already let through go on.
            val leaving = request.isForMainFrame && !request.isRedirect && owner.pageSite.isNotEmpty() &&
                !sameSite(owner, uri.host)
            if (blockPopups && leaving) {
                blockedPopups += 1
                updateShield()
                showHeldJump(owner, uri)
                return true
            }
            return false
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            owner.pageSite = Blocklist.site(Uri.parse(url).host)
            owner.address = url
            if (owner === tab) {
                hostView.text = Uri.parse(url).host ?: url
                progress.visibility = View.VISIBLE
            }
            pageStarted(owner, url)
        }

        override fun onPageCommitVisible(view: WebView, url: String) {
            if (owner === tab) hideLoading()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
            if (request.isForMainFrame && owner === tab) hideLoading()
        }

        override fun onPageFinished(view: WebView, url: String) {
            owner.address = url
            // A tab made again goes back to where it was scrolled once its page is laid out.
            if (owner.restoreScroll) {
                owner.restoreScroll = false
                val y = owner.scrollY
                view.postDelayed({ if (owner.live && owner.webView === view) view.scrollTo(view.scrollX, y) }, 300)
            }
            if (owner === tab) {
                progress.visibility = View.GONE
                report()
                suggestFor(owner, url)
            }
            tabList?.refresh()
        }
    }

    private inner class Chrome(private val owner: BrowserTab) : WebChromeClient() {
        override fun onProgressChanged(view: WebView, newProgress: Int) {
            owner.progress = newProgress
            if (owner === tab) {
                if (newProgress >= 80) hideLoading()
                progress.progress = newProgress
                progress.visibility = if (newProgress < 100) View.VISIBLE else View.GONE
            }
        }

        override fun onReceivedIcon(view: WebView, icon: Bitmap?) {
            if (icon == null) return
            owner.icon = icon
            Uri.parse(view.url ?: owner.address).host?.let { icons[it] = icon }
        }

        override fun onReceivedTitle(view: WebView, title: String?) {
            owner.title = title.orEmpty()
            if (owner === tab) titleView.text = owner.title
            tabList?.refresh()
        }

        /**
         * New windows get a throwaway WebView, so their address can be read before anything
         * loads; [newWindow] decides what it becomes. Whether a link was tapped is read now, from
         * what's under the finger.
         */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val tapped = if (isUserGesture) linkAt(view) else null
            val probe = WebView(this@WebsiteActivity)
            profile.attach(probe)
            probes.add(probe)
            val release = Runnable { if (probes.remove(probe)) runCatching { probe.destroy() } }
            var decided = false
            val decide = { target: Uri ->
                if (!decided) {
                    decided = true
                    newWindow(owner, target, isUserGesture, sameAddress(tapped, target.toString()))
                    main.post(release)
                }
            }
            probe.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(probeView: WebView, request: WebResourceRequest): Boolean {
                    decide(request.url)
                    return true
                }

                override fun onPageStarted(probeView: WebView, url: String, favicon: Bitmap?) {
                    // A window's first page may start without being asked about.
                    val target = Uri.parse(url)
                    val scheme = target.scheme?.lowercase()
                    if (scheme == "http" || scheme == "https") {
                        probeView.stopLoading()
                        decide(target)
                    }
                }
            }
            (resultMsg.obj as WebView.WebViewTransport).webView = probe
            resultMsg.sendToTarget()
            // A window that never navigates (written by script) is dropped too.
            main.postDelayed(release, 10_000)
            return true
        }

        /** A page closing its own window: a tab a link opened goes. */
        override fun onCloseWindow(window: WebView) {
            main.post { if (owner.opener != null && tabs.size > 1 && owner in tabs) closeTab(owner) }
        }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (customView != null || owner !== tab) {
                callback.onCustomViewHidden()
                return
            }
            // WebView applies its own orientation lock for full-screen video. Forcing
            // landscape here makes portrait clips cycle between entering and exiting
            // full screen, cancelling the hold before it can finish.
            cancelVideoGesture()
            customView = view
            customCallback = callback
            fullScreen.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            fullScreen.visibility = View.VISIBLE
            WindowInsetsControllerCompat(window, window.decorView).apply {
                hide(WindowInsetsCompat.Type.systemBars())
                systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        }

        override fun onHideCustomView() {
            hideCustomView()
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            request.deny()
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            callback.invoke(origin, false, false)
        }
    }

    private fun hideCustomView() {
        val view = customView ?: return
        fullScreen.hold.cancel()
        fullScreen.removeView(view)
        fullScreen.visibility = View.GONE
        customView = null
        customCallback?.onCustomViewHidden()
        customCallback = null
        WindowInsetsControllerCompat(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }

    // ---- Site scripts and the page bridge ----

    private val BrowserTab.pageView: PageWebView get() = webView as PageWebView

    /** What the tab's page said through the bridge; a tab without a WebView has said nothing. */
    private val BrowserTab.page: TabPage get() = if (live) pageView.page else TabPage()

    /**
     * What every page the tab loads gets: the bridge's listener and script (every frame), then
     * each extension's bundle that's on, for its origins. Without document-start scripts they run
     * as each page starts instead ([runScriptsLate]); without web message listeners pages have no
     * bridge (scripts still run).
     */
    private fun addPageScripts(owner: BrowserTab) {
        val view = owner.webView
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            runCatching { WebViewCompat.addWebMessageListener(view, BRIDGE_NAME, setOf("*"), Bridge(owner)) }
                .onFailure { Log.w("RaygunAudio", "pages have no bridge", it) }
        }
        val code = bridgeCode
        if (code != null && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            owner.page.bridge = runCatching { WebViewCompat.addDocumentStartJavaScript(view, code, setOf("*")) }
                .onFailure { Log.w("RaygunAudio", "the page bridge couldn't be added", it) }
                .getOrNull()
        }
        siteScripts.filter { it.on }.forEach { addScript(owner, it) }
    }

    private fun addScript(owner: BrowserTab, script: SiteScript) {
        val code = script.code ?: return
        if (script.origins.isEmpty()) return
        removeScript(owner, script.id)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            runCatching { WebViewCompat.addDocumentStartJavaScript(owner.webView, code, script.origins.toSet()) }
                .onSuccess { owner.page.scripts[script.id] = Registered(it, code) }
                .onFailure { Log.w("RaygunAudio", "${script.id}'s site scripts couldn't be added", it) }
        }
    }

    private fun removeScript(owner: BrowserTab, id: String) {
        val registered = owner.page.scripts.remove(id) ?: return
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            runCatching { registered.handler.remove() }
        }
    }

    /** The tab's scripts as the list has them now: gone, switched off or changed ones go, new ones come. */
    private fun syncScripts(owner: BrowserTab) {
        val registered = owner.page.scripts
        for (id in registered.keys.toList()) {
            val script = siteScripts.firstOrNull { it.id == id }
            if (script == null || !script.on || script.code != registered[id]?.code) removeScript(owner, id)
        }
        siteScripts.filter { it.on && it.id !in registered }.forEach { addScript(owner, it) }
    }

    /** Without document-start scripts: the bridge and the bundles for the page's origin, as it starts. */
    private fun runScriptsLate(owner: BrowserTab, url: String) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        val view = owner.webView
        bridgeCode?.let { view.evaluateJavascript(it, null) }
        val origin = Uri.parse(url)
        siteScripts.filter { it.on && it.runsOn(origin) }.forEach { script ->
            script.code?.let { view.evaluateJavascript(it, null) }
        }
    }

    /** A page started in the tab's main frame: what the one before said through the bridge goes. */
    private fun pageStarted(owner: BrowserTab, url: String) {
        // The new page's hello may arrive first: a main-frame hello just now was that page's own.
        if (SystemClock.uptimeMillis() - owner.page.mainHelloAt > HELLO_RACE_MS) newPage(owner)
        runScriptsLate(owner, url)
    }

    private fun newPage(owner: BrowserTab) {
        if (owner === tab) cancelVideoGesture()
        playerSave.leave(owner)
        val page = owner.page
        val hadMedia = page.media != null
        page.clear()
        if (owner === tab) updateOffersButton()
        if (hadMedia) mediaChanged(owner) else keepFor(owner)
    }

    /** A tab closed: its media and offers go with it. */
    private fun forgetPage(closing: BrowserTab) {
        playerSave.leave(closing)
        closing.page.clear()
        if (mediaTab === closing) {
            mediaTab = shownMediaTab()
            showMedia()
        }
    }

    /** Messages from a tab's pages (`raygunBridge.postMessage`), on the main thread. */
    private inner class Bridge(private val owner: BrowserTab) : WebViewCompat.WebMessageListener {
        override fun onPostMessage(
            view: WebView,
            message: WebMessageCompat,
            sourceOrigin: Uri,
            isMainFrame: Boolean,
            replyProxy: JavaScriptReplyProxy,
        ) {
            if (owner !in tabs || message.type != WebMessageCompat.TYPE_STRING) return
            val data = runCatching { message.data }.getOrNull() ?: return
            if (data.length > MAX_PAGE_MESSAGE) return
            val json = runCatching { JSONObject(data) }.getOrNull() ?: return
            when (json.optString("type")) {
                "hello" -> hello(owner, replyProxy, isMainFrame)
                "media" -> mediaReport(owner, json, replyProxy)
                "offer" -> parseOffer(json, sourceOrigin, siteScripts)?.let { offer ->
                    owner.page.addOffer(offer)
                    if (owner === tab) updateOffersButton()
                }
                "playerFile" -> playerSave.message(owner, replyProxy, json)
                "videos", "images" -> {
                    owner.page.videos.remember(json, replyProxy)
                    owner.page.videos.report(json, sourceOrigin, owner.shownAddress)
                    if (owner === tab) downloads.videosChanged()
                }
                "videoTouch" -> {
                    owner.page.videos.remember(json, replyProxy)
                    owner.page.videos.touch(json, sourceOrigin, owner.shownAddress)
                }
                "withdraw" -> if (withdrawOffers(owner.page, json, sourceOrigin) && owner === tab) updateOffersButton()
            }
        }
    }

    /** A frame's bridge started: the frame is answered from now on; a main frame's starts a new page. */
    private fun hello(owner: BrowserTab, frame: JavaScriptReplyProxy, isMainFrame: Boolean) {
        val page = owner.page
        if (isMainFrame) {
            // What older pages said goes (their page start may come after this).
            if (page.frames.isNotEmpty() || page.offers.isNotEmpty() || page.media != null) newPage(owner)
            page.mainHelloAt = SystemClock.uptimeMillis()
        }
        page.addFrame(frame)
        // A page that starts while the browser is away (the next one, playing on) hears so at once.
        if (!onScreen) frame.tell(pageState())
    }

    /** What plays in a frame: `playing`, `paused`, or `none` (said by the frame that played). */
    private fun mediaReport(owner: BrowserTab, json: JSONObject, frame: JavaScriptReplyProxy) {
        val page = owner.page
        page.addFrame(frame)
        if (::tab.isInitialized && owner !== tab) {
            // A hidden tab plays nothing (M46.59): one that starts again is paused again.
            if (json.optString("state") == "playing") frame.tell(HIDE_MESSAGE)
            if (page.media != null) {
                page.media = null
                mediaChanged(owner)
            }
            return
        }
        val media = parseMedia(json, frame)
        if (media == null) {
            if (json.optString("state") != "none") return
            val was = page.media ?: return
            if (was.frame !== frame) return
            page.media = null
        } else {
            page.media = media
        }
        mediaChanged(owner)
    }

    /** A `control` message to the frame that plays. */
    private fun postControl(frame: JavaScriptReplyProxy, action: String, seekTime: Double? = null) {
        val json = JSONObject().put("type", "control").put("action", action)
        if (seekTime != null && seekTime.isFinite()) json.put("seekTime", seekTime)
        frame.tell(json.toString())
    }

    /** How things stand, for pages: off screen or not, a call, other sound playing. */
    private fun pageState(): String {
        val audio = getSystemService(AudioManager::class.java)
        return JSONObject()
            .put("type", "state")
            .put("background", !onScreen)
            .put("call", audio != null && audio.mode != AudioManager.MODE_NORMAL)
            .put("audioActive", audio?.isMusicActive == true)
            .toString()
    }

    /** To every frame that said hello, in every tab. */
    private fun sendState() {
        val state = pageState()
        tabs.forEach { owner -> owner.page.frames.forEach { frame -> frame.tell(state) } }
    }

    /** Off screen while something plays or is paused: pages hear how things stand every 3 s. */
    private val stateTicks = object : Runnable {
        override fun run() {
            ticking = false
            if (onScreen || tabs.none { it.page.media != null }) return
            sendState()
            ticking = true
            main.postDelayed(this, STATE_EVERY_MS)
        }
    }

    private fun startStateTicks() {
        if (!backgroundPlay || ticking || onScreen) return
        ticking = true
        main.postDelayed(stateTicks, STATE_EVERY_MS)
    }

    private fun stopStateTicks() {
        main.removeCallbacks(stateTicks)
        ticking = false
    }

    // ---- What pages offer ----

    private fun updateOffersButton() {
        if (!::tab.isInitialized) return
        offersButton.visibility = if (tab.page.offers.isEmpty()) View.GONE else View.VISIBLE
        downloads.videosChanged()
    }

    private fun showOffers() {
        val owner = tab
        val offers = owner.page.offers.take(SHEET_OFFERS)
        if (offers.isEmpty()) return
        hostSheet(offersPanel(offers) { offer, action -> pageAction(owner, offer, action) })
    }

    /**
     * An offer taken up: Raygun plays, queues, saves or downloads it. Playing pauses the page; a
     * video or a playlist plays in Raygun's own window, so the browser closes for it.
     */
    private fun pageAction(owner: BrowserTab, offer: PageOffer, action: String) {
        closeSheet()
        if (owner !in tabs) return
        send(
            JSONObject().put(
                "pageAction",
                JSONObject()
                    .put("site", siteId)
                    .put("page", owner.webView.url ?: offer.page)
                    .put("extension", offer.extension)
                    .put("action", action)
                    .put("offer", offer.json()),
            ),
        )
        showNotice(
            when (action) {
                "play" -> "Playing in Raygun"
                "queue" -> "Added to Raygun's queue"
                "save" -> "Saved to your library"
                else -> "Downloading in Raygun"
            },
        )
        if (action != "play") return
        owner.page.media?.frame?.let { postControl(it, "pause") }
        if (offer.kind == "video" || offer.kind == "playlist") {
            report()
            finish()
        }
    }

    // ---- The menu's site scripts ----

    /** Suggested extensions, not installed, whose scripts run on pages of `origin`. */
    private fun suggestionsFor(origin: Uri): List<SiteSuggestion> = suggestions.filter { suggestion ->
        siteScripts.none { it.id == suggestion.id } && suggestion.origins.any { originMatches(it, origin) }
    }

    /** An extension's scripts switched on or off for this site: Raygun keeps it; the page loads again. */
    private fun toggleScript(script: SiteScript) {
        if (siteScripts.none { it === script }) return
        script.on = !script.on
        send(JSONObject().put("siteScripts", JSONObject().put("site", siteId).put("extension", script.id).put("on", script.on)))
        tabs.forEach { owner ->
            if (!owner.live) return@forEach
            if (script.on) {
                addScript(owner, script)
            } else {
                removeScript(owner, script.id)
                owner.page.offers.removeAll { it.extension == script.id }
            }
        }
        updateOffersButton()
        tab.webView.reload()
    }

    private fun install(suggestion: SiteSuggestion) {
        installing.add(suggestion.id)
        send(
            JSONObject().put(
                "installSiteScripts",
                JSONObject().put("site", siteId).put("extension", suggestion.id).put("repository", suggestion.repository),
            ),
        )
        showNotice("Installing ${suggestion.name}…")
    }

    /** A page finished in the tab shown: a suggestion for it, once while the browser is open. */
    private fun suggestFor(owner: BrowserTab, url: String) {
        // Another notice says something now: next time.
        if (owner !== tab || notice.visibility == View.VISIBLE) return
        val suggestion = suggestionsFor(Uri.parse(url)).firstOrNull { it.id !in suggested && it.id !in installing } ?: return
        suggested.add(suggestion.id)
        showNotice("${suggestion.name} can improve this site", "Install") { install(suggestion) }
    }

    /** Raygun's word on site scripts: the list after an install (its bundles read off the main thread), or a failure. */
    private fun scriptsReport(json: String) {
        val message = runCatching { JSONObject(json) }.getOrNull() ?: return
        if (message.optString("site") != siteId) return
        val error = message.text("error")
        if (error != null) {
            message.text("extension")?.let { installing.remove(it) }
            showNotice("Couldn't install: ${firstLine(error)}")
            return
        }
        val list = message.optJSONArray("siteScripts") ?: return
        val installed = message.text("installed")
        val heard = ++scriptsHeard
        thread(name = "raygun-site-scripts") {
            val read = parseSiteScripts(list)
            main.post { if (heard == scriptsHeard && !isDestroyed) useScripts(read, installed) }
        }
    }

    private fun useScripts(read: MutableList<SiteScript>, installed: String?) {
        siteScripts = read
        tabs.forEach { owner ->
            // Tabs without a WebView get the list as it is when they're made again.
            if (!owner.live) return@forEach
            syncScripts(owner)
            owner.page.offers.removeAll { offer -> read.none { it.id == offer.extension && it.on } }
        }
        updateOffersButton()
        if (installed == null) return
        installing.remove(installed)
        val name = read.firstOrNull { it.id == installed }?.name
            ?: suggestions.firstOrNull { it.id == installed }?.name
            ?: "Site scripts"
        showNotice("$name installed")
        tab.webView.reload()
    }

    /** An error's first line, about 80 characters at most. */
    private fun firstLine(error: String): String {
        val line = error.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
        return if (line.length > 80) line.take(79).trimEnd() + "…" else line
    }

    // ---- Playing off screen ----

    /** The notification's and the media session's controls, for the frame that plays. */
    private val mediaOwner = object : WebMediaOwner {
        override fun control(action: String, seekTime: Double?) {
            val frame = mediaTab?.takeIf { it in tabs }?.page?.media?.frame ?: return
            postControl(frame, action, seekTime)
        }

        override fun released() {
            restPages(paused = true)
        }
    }

    /** Only the tab shown plays, so only its media is the notification's (M46.59). */
    private fun shownMediaTab(): BrowserTab? =
        if (::tab.isInitialized && tab in tabs && tab.page.media != null) tab else null

    /** A tab's media changed: whether its page keeps playing off screen, and what the notification shows. */
    private fun mediaChanged(owner: BrowserTab) {
        mediaTab = shownMediaTab()
        keepFor(owner)
        showMedia()
    }

    /**
     * Whether a tab's page hears it's shown when the browser leaves the screen: while it plays
     * (with background play). Paused off screen it stays so, as the notification may play it
     * again; on screen it goes, and off screen [restPages] lets it go.
     */
    private fun keepFor(owner: BrowserTab) {
        if (!owner.live) return
        val keep = when {
            !backgroundPlay -> false
            // Background play is the tab shown's only: hidden tabs are paused.
            ::tab.isInitialized && owner !== tab -> false
            owner.page.media?.playing == true -> true
            onScreen -> false
            else -> owner.pageView.keepVisible
        }
        setKeep(owner, keep)
    }

    private fun setKeep(owner: BrowserTab, keep: Boolean) {
        val view = owner.pageView
        if (view.keepVisible == keep) return
        view.keepVisible = keep
        // Off screen the page hears it now; on screen the window shows (or is about to) anyway.
        if (onScreen) return
        view.tellWindow()
        if (owner === tab) fullScreen.recheck()
    }

    /**
     * Off screen: pages that kept playing rest like the others once nothing plays in them (paused
     * ones too once the notification went), their WebViews paused as [onPause] would have.
     */
    private fun restPages(paused: Boolean) {
        if (onScreen) return
        tabs.forEach { owner ->
            if (!owner.live) return@forEach
            val media = owner.page.media
            if (media?.playing == true || (media != null && !paused) || !owner.pageView.keepVisible) return@forEach
            setKeep(owner, false)
            owner.webView.onPause()
        }
    }

    /** Off screen, nothing played for a while: the notification goes and pages rest. */
    private val quiet = Runnable {
        if (tabs.none { it.page.media != null }) WebMedia.clear(mediaOwner)
        restPages(paused = false)
    }

    /**
     * The notification shows [mediaTab]'s media. Once no tab has any it goes at once on screen;
     * off screen after a while, as the page may go on to the next video (a service stopped there
     * can't start again until the browser is back).
     */
    private fun showMedia() {
        if (!backgroundPlay) return
        val owner = mediaTab?.takeIf { it in tabs }
        val media = owner?.page?.media
        main.removeCallbacks(quiet)
        if (owner == null || media == null) {
            if (onScreen) WebMedia.clear(mediaOwner) else main.postDelayed(quiet, QUIET_REST_MS)
            return
        }
        WebMedia.show(this, mediaOwner, mediaInfo(owner, media), offScreen = !onScreen)
        startStateTicks()
    }

    private fun mediaInfo(owner: BrowserTab, media: PageMedia): WebMediaInfo {
        val host = Uri.parse(owner.shownAddress).host
        val title = firstText(media.title, owner.title, host) ?: "A website"
        return WebMediaInfo(
            title = title,
            artist = media.artist ?: host?.takeIf { it != title },
            album = media.album,
            artworkUrl = media.artwork,
            durationMs = media.duration?.let { (it * 1000).toLong() },
            positionMs = media.position?.let { (it * 1000).toLong() },
            rate = media.rate.toFloat(),
            playing = media.playing,
            actions = media.actions,
            at = media.at,
            userAgent = owner.webView.settings.userAgentString,
        )
    }

    /** Where the site is (the tab shown) and whether its blocker is on, for Raygun to remember. */
    private fun closedTabs(): JSONArray = keptTabsJson(recentlyClosed, 0).getJSONArray("list")

    private fun report(changedTabs: Boolean = false) {
        if (!built || siteId.isEmpty() || !::tab.isInitialized) return
        val json = JSONObject()
            .put("id", siteId)
            .put("url", if (emptied) home else tab.webView.url ?: tab.address.ifBlank { home })
            .put("blockAds", blockAds)
        if (changedTabs) json.put("keepTabs", keepTabs)
        if (keepTabs == true) {
            json.put("tabs", keptTabsJson(if (emptied) emptyList() else tabs.map { it.kept() }, shown = tab.id)
                .put("closed", closedTabs()))
        }
        send(json)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!built) return
        outState.putBoolean("videoDownloadGesture", videoDownloadGesture)
        outState.putBoolean("nextTabOnClose", nextTabOnClose)
        outState.putBoolean("autoAddWebsites", autoAddWebsites)
        keepTabs?.let { outState.putBoolean("keepTabs", it) }
        if (keepTabs == true) outState.putString("recentlyClosed", closedTabs().toString())
        if (tabs.isNotEmpty()) {
            // The shown tab and a few others keep their history; the rest their page.
            val historied = (listOf(tab) + tabs.filter { it !== tab && it.live } + tabs.filter { !it.live })
                .take(KEPT_HISTORIES).toSet()
            val saved = ArrayList<Bundle>()
            tabs.forEach { kept ->
                val bundle = Bundle()
                bundle.putInt("id", kept.id)
                bundle.putInt("opener", kept.opener ?: -1)
                bundle.putString("title", kept.title)
                bundle.putString("address", kept.shownAddress)
                bundle.putInt("scrollY", if (kept.live) kept.webView.scrollY else kept.scrollY)
                if (kept in historied) {
                    val state = if (kept.live) Bundle().also { kept.webView.saveState(it) } else kept.saved
                    state?.let { bundle.putBundle("state", it) }
                }
                saved.add(bundle)
            }
            outState.putParcelableArrayList("tabs", saved)
            outState.putInt("shown", tabs.indexOf(tab))
        }
        // A download waiting for the folder picker survives the activity being remade.
        offered?.let { outState.putString("offered", it.toString()) }
        downloads.save(outState)
        outState.putString("siteScripts", JSONArray().apply { siteScripts.forEach { put(it.json()) } }.toString())
        outState.putStringArrayList("suggested", ArrayList(suggested))
        outState.putString("bookmarks", bookmarks.json().toString())
    }

    /**
     * The tabs the site was left with, at the one shown then, or at the page asked for (a
     * bookmark), in the tab that has it or one of its own. False when none were kept.
     */
    private fun openKeptTabs(request: JSONObject): Boolean {
        val open = request.optJSONObject("tabs") ?: return false
        val made = mutableMapOf<Int, BrowserTab>()
        recentlyClosed.clear()
        recentlyClosed.addAll(parseKeptTabs(open.optJSONArray("closed")).take(10))
        val list = parseKeptTabs(open.optJSONArray("list"))
        for (kept in list) {
            // Only the tab shown gets its WebView now; the others when they're shown.
            val opened = openTab(kept.url, opener = null, show = false, live = false) ?: break
            opened.title = kept.title
            opened.scrollY = kept.scrollY
            made[kept.id] = opened
        }
        if (tabs.isEmpty()) return false
        for (kept in list) made[kept.id]?.opener = made[kept.opener]?.id
        val asked = open.text("openAt")
        val shown = if (asked == null) made[open.optInt("shown")] else tabs.firstOrNull { sameAddress(it.address, asked) }
        when {
            shown != null -> switchTo(shown)
            asked == null || openTab(asked, opener = null) == null -> switchTo(tabs.last())
        }
        return true
    }

    /** The tabs as they were before the activity was made again; false when none were kept. */
    private fun restoreTabs(saved: Bundle): Boolean {
        val kept = BundleCompat.getParcelableArrayList(saved, "tabs", Bundle::class.java)
        if (kept.isNullOrEmpty()) return false
        val made = mutableMapOf<Int, BrowserTab>()
        for (bundle in kept) {
            val address = bundle.getString("address").orEmpty().ifBlank { home }
            // Only the tab shown gets its WebView now; the others when they're shown.
            val opened = openTab(address, opener = null, state = bundle.getBundle("state"), show = false, live = false) ?: continue
            opened.title = bundle.getString("title").orEmpty()
            opened.scrollY = bundle.getInt("scrollY", 0)
            made[bundle.getInt("id")] = opened
        }
        if (tabs.isEmpty()) return false
        for (bundle in kept) {
            made[bundle.getInt("id")]?.opener = made[bundle.getInt("opener")]?.id
        }
        switchTo(tabs.getOrNull(saved.getInt("shown", 0)) ?: tabs.first())
        return true
    }

    override fun onStart() {
        super.onStart()
        onScreen = true
        if (built) started()
    }

    /** On screen (again), or made while on screen. */
    private fun started() {
        // Raygun tells the Downloads button how its downloads go while the browser is on screen.
        downloads.watch()
        stopStateTicks()
        // Back on screen: paused pages no longer need to look shown.
        tabs.forEach { keepFor(it) }
        sendState()
        if (backgroundPlay) {
            WebMedia.screen(mediaOwner, offScreen = false)
            showMedia()
        }
    }

    override fun onStop() {
        onScreen = false
        if (built) {
            downloads.unwatch()
            sendState()
            if (backgroundPlay) {
                WebMedia.screen(mediaOwner, offScreen = true)
                if (tabs.any { it.page.media != null }) startStateTicks()
            }
        }
        super.onStop()
    }

    override fun onPause() {
        if (built) {
            cancelVideoGesture()
            report()
            // A page that plays goes on off screen (background play): its WebView isn't paused.
            tabs.forEach { if (it.live && !it.pageView.keepVisible) it.webView.onPause() }
        }
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        // Only the tab shown: hidden tabs stay at rest.
        if (built && ::tab.isInitialized) tab.webView.onResume()
    }

    /**
     * Memory running low (or the process in the background list): hidden tabs let go of their
     * WebViews. Only leaving the screen (`TRIM_MEMORY_UI_HIDDEN`) keeps them.
     */
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        @Suppress("DEPRECATION")
        val low = level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW && level != ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN
        if (built && low) trimLive(1)
    }

    override fun onDestroy() {
        releaseBrowser()
        super.onDestroy()
    }

    private fun releaseBrowser() {
        windows.remove(this)
        main.removeCallbacksAndMessages(null)
        if (!built) return
        built = false
        if (onScreen) downloads.unwatch()
        WebMedia.clear(mediaOwner)
        playerSave.close()
        downloads.clear()
        link.release()
        tabList?.dismiss()
        bookmarkList?.dismiss()
        runCatching { unregisterReceiver(downloadReports) }
        runCatching { unregisterReceiver(scriptReports) }
        probes.forEach { runCatching { it.destroy() } }
        probes.clear()
        tabs.forEach { closing ->
            val view = closing.detach() ?: return@forEach
            (view.parent as? ViewGroup)?.removeView(view)
            view.destroy()
        }
        tabs.clear()
    }
}

/**
 * Starts the browser's process and loads the WebView in it ahead of a tap (M46.59): asked for
 * while Raygun lists the sites, then done. Android keeps the process a while, so the browser's
 * window then opens without either wait.
 */
class WebWarmService : android.app.Service() {
    override fun onBind(intent: Intent?): android.os.IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        WebProcess.init()
        runCatching { WebSettings.getDefaultUserAgent(this) }
        stopSelf(startId)
        return START_NOT_STICKY
    }
}

/** Passes the browser's reports, sent from its own process, to Rust. */
internal class WebsiteReports : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        intent.getStringExtra(WebsiteActivity.EXTRA_REPORT)?.let { NativeBridge.website(it) }
    }
}
