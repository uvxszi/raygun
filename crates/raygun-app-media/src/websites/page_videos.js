// Find media for Raygun's website menu in each frame, only while the website
// media setting is on. Messages share page_bridge.js's channel.
// - `images`: displayed pictures and GIFs, including selected srcset renditions;
// - `videos`: the videos the frame has, whenever that changes, for the browser's button, and
//   whether there's one the site gives no address until it's played (`waiting`);
// - `videoTouch` (Android): the video under a finger that just came down, also when the site's
//   own controls lie over it; the browser waits for the hold itself;
// - `videoMenu` and `imageMenu` (desktop): a right-click. Shift keeps the site's menu.
// A player that feeds its video from script has a `blob:` address only it can read: such a video
// is described with the stream playlists (HLS, DASH) the frame had loaded before it started.
// page_sources.js associates the actual player requests with their element.
// page_player.js can send a file or a recording after a native user choice.
(function () {
  var MARK = Symbol.for('raygun.videos');
  var hub = window[Symbol.for('raygun.page')];
  if (!hub || window[MARK]) return;
  try {
    Object.defineProperty(window, MARK, { value: true });
  } catch (error) {
    return;
  }

  var android = !!(window.raygunBridge && typeof window.raygunBridge.postMessage === 'function');
  var FRAME = Math.random().toString(36).slice(2) + Date.now().toString(36);
  var MOST_VIDEOS = 20;
  var MOST_SOURCES = 8;
  var MOST_STREAMS = 8;
  var MOST_NOTED = 60;
  var LONGEST_ADDRESS = 4096;
  /** The browser ignores messages over 64 KB. */
  var LONGEST_MESSAGE = 60000;
  /** A video smaller than this, in CSS pixels, is part of the page's furniture. */
  var SMALLEST = 80;
  /** One without an address is only spoken of from this width: smaller ones are previews. */
  var SMALLEST_WAITING = 160;

  function post(message) {
    message.frame = FRAME;
    message.page = location.href.length <= LONGEST_ADDRESS ? location.href : location.origin;
    if (android || window === window.top) {
      hub.post(message);
      return;
    }
    // Desktop: the bridge speaks for the top frame alone, frames speak for themselves here.
    try {
      window.chrome.webview.postMessage({ raygunBridge: message });
    } catch (error) {
      /* the browser doesn't hear this frame */
    }
  }

  // ---- Streams the frame loaded ----

  var PLAYLIST = /\.(m3u8|mpd)(?![a-z0-9])/i;
  var PLAYLIST_TYPE = /mpegurl|dash\+xml/i;
  var noted = [];

  function note(address) {
    if (typeof address !== 'string' || address.length > LONGEST_ADDRESS) return;
    if (!/^https?:/i.test(address)) return;
    var at = noted.indexOf(address);
    if (at === noted.length - 1 && at >= 0) return;
    if (at >= 0) noted.splice(at, 1);
    noted.push(address);
    if (noted.length > MOST_NOTED) noted.shift();
    later();
  }

  /** An address whose path (not just a query) names a playlist. */
  function named(address) {
    return PLAYLIST.test(address.split(/[?#]/)[0]);
  }

  try {
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (entry) {
        // Beacons and pictures that carry a playlist's address in their query aren't one.
        if (named(entry.name)) note(entry.name);
      });
    }).observe({ type: 'resource', buffered: true });
  } catch (error) {
    /* playlists are heard of below */
  }

  var loadedSources = playerSources(note, later);

  // Playlists whose addresses don't say so are told by their type.
  try {
    var open = XMLHttpRequest.prototype.open;
    var loaded = function () {
      try {
        loadedSources.xhr(this);
        if (PLAYLIST_TYPE.test(this.getResponseHeader('content-type') || '')) {
          note(this.responseURL);
        }
      } catch (error) {
        /* another site's answer */
      }
    };
    XMLHttpRequest.prototype.open = function () {
      try {
        this.addEventListener('load', loaded, { once: true, capture: true });
      } catch (error) {
        /* left alone */
      }
      return open.apply(this, arguments);
    };
  } catch (error) {
    /* left alone */
  }
  try {
    var ask = window.fetch;
    if (typeof ask === 'function') {
      window.fetch = function () {
        var answer = ask.apply(this, arguments);
        try {
          answer.then(
            function (response) {
              try {
                if (PLAYLIST_TYPE.test(response.headers.get('content-type') || '')) {
                  note(response.url);
                }
              } catch (error) {
                /* another site's answer */
              }
            },
            function () {},
          );
        } catch (error) {
          /* not a promise */
        }
        return answer;
      };
    }
  } catch (error) {
    /* left alone */
  }

  // ---- The frame's videos ----

  var known = new WeakMap();
  var nextId = 1;
  var playerInfo = playerFiles(
    FRAME,
    post,
    function (id) {
      return videosIn(document, [], 0, true).find(function (video) {
        return entryOf(video).id === id;
      });
    },
    entryOf,
    later,
  );

  var pictures = imageFinder(entryOf, playerInfo, webAddress, preview, post, fit);

  /** Videos and optional images, including open shadow trees. */
  function videosIn(root, found, depth, includeImages) {
    var list = root.querySelectorAll(
      includeImages ? 'video,img,[role="img"],[style*="background" i][style*="url(" i]' : 'video',
    );
    for (var index = 0; index < list.length; index += 1) found.push(list[index]);
    if (depth > 6) return found;
    var all = root.querySelectorAll('*');
    for (var at = 0; at < all.length && at < 20000; at += 1) {
      if (all[at].shadowRoot) videosIn(all[at].shadowRoot, found, depth + 1, includeImages);
    }
    return found;
  }

  /** What's kept of a video, made the first time it's seen. */
  function entryOf(video) {
    var entry = known.get(video);
    if (entry) return entry;
    entry = { id: nextId++, src: '', streams: null, encrypted: false };
    known.set(video, entry);
    if (video.tagName !== 'VIDEO') return entry;
    if (resize) resize.observe(video);
    // In a shadow tree the document doesn't hear them.
    HEARD.forEach(function (type) {
      video.addEventListener(type, heard);
    });
    return entry;
  }

  var resize = typeof ResizeObserver === 'function' ? new ResizeObserver(later) : null;
  var HEARD = [
    'loadstart',
    'loadedmetadata',
    'loadeddata',
    'encrypted',
    'emptied',
    'play',
    'playing',
    'pause',
    'volumechange',
    'ended',
    'resize',
  ];

  /** What a video's own events say of it. */
  function heard(event) {
    var video = event.target;
    if (!video || video.tagName !== 'VIDEO') return;
    var entry = entryOf(video);
    if (event.type === 'encrypted') entry.encrypted = true;
    if (event.type === 'emptied') {
      entry.encrypted = false;
      entry.streams = null;
      entry.src = '';
      entry.version = (entry.version || 0) + 1;
    }
    if (event.type === 'emptied' || event.type === 'encrypted' || event.type === 'loadstart') {
      delete entry.preview;
    }
    if (event.type === 'loadedmetadata' && entry.src !== video.currentSrc) {
      // The playlists loaded up to now: the newest is most likely this video's.
      entry.src = video.currentSrc;
      entry.streams = noted.slice().reverse();
    }
    later();
  }

  // From the start: a video may say it's protected before it's first looked at.
  HEARD.forEach(function (type) {
    document.addEventListener(type, heard, true);
  });

  function webAddress(address) {
    if (!address) return null;
    try {
      var url = new URL(address, document.baseURI);
      if (url.username || url.password) return null;
      return /^https?:/i.test(url.href) && url.href.length <= LONGEST_ADDRESS ? url.href : null;
    } catch (error) {
      return null;
    }
  }

  /** What a `<source>` says of its quality ("720p"), as players mark it. */
  function sourceLabel(source) {
    var names = ['label', 'size', 'res', 'data-res', 'data-quality', 'title'];
    for (var index = 0; index < names.length; index += 1) {
      var value = (source.getAttribute(names[index]) || '').trim();
      if (value) return value.slice(0, 40);
    }
    return '';
  }

  function sourcesOf(video) {
    var list = [];
    function add(address, label, mime) {
      var url = webAddress(address);
      if (!url || list.length >= MOST_SOURCES) return;
      for (var index = 0; index < list.length; index += 1) {
        if (list[index].url === url) {
          list[index].label = list[index].label || label;
          list[index].mime = list[index].mime || mime;
          return;
        }
      }
      list.push({ url: url, label: label, mime: mime });
    }
    add(video.currentSrc, '', '');
    add(video.getAttribute('src'), '', video.getAttribute('type') || '');
    var children = video.querySelectorAll('source');
    for (var index = 0; index < children.length; index += 1) {
      add(children[index].getAttribute('src'), sourceLabel(children[index]), children[index].type);
    }
    return list;
  }

  function titleOf(video) {
    var texts = [];
    try {
      var metadata = navigator.mediaSession && navigator.mediaSession.metadata;
      if (metadata && !video.paused) texts.push(metadata.title);
    } catch (error) {
      /* none */
    }
    texts.push(video.getAttribute('data-title'), video.getAttribute('aria-label'));
    texts.push(video.getAttribute('title'));
    var figure = video.closest && video.closest('figure');
    var caption = figure && figure.querySelector('figcaption');
    if (caption) texts.push(caption.textContent);
    texts.push(document.title);
    for (var index = 0; index < texts.length; index += 1) {
      var text = (texts[index] || '').replace(/\s+/g, ' ').trim();
      if (text) return text.slice(0, 200);
    }
    return '';
  }

  // One fixed-size RGB thumbnail of a frame the page can already read. No extra
  // requests, no snapshots of encrypted media, and no untrusted image decoder.
  function preview(video, entry) {
    if (entry.encrypted || video.mediaKeys || video.srcObject || video.readyState < 2) return '';
    var width = video.videoWidth || video.naturalWidth;
    var height = video.videoHeight || video.naturalHeight;
    if (!width || !height) return '';
    if (entry.preview !== undefined) return entry.preview;
    entry.preview = '';
    try {
      var canvas = document.createElement('canvas');
      canvas.width = 48;
      canvas.height = 27;
      var context = canvas.getContext('2d');
      var scale = Math.max(48 / width, 27 / height);
      var w = width * scale;
      var h = height * scale;
      context.drawImage(video, (48 - w) / 2, (27 - h) / 2, w, h);
      var pixels = context.getImageData(0, 0, 48, 27).data;
      var rgb = '';
      for (var i = 0; i < pixels.length; i += 4) {
        rgb += String.fromCharCode(pixels[i], pixels[i + 1], pixels[i + 2]);
      }
      entry.preview = btoa(rgb);
    } catch (error) {
      /* Cross-origin videos can be visible without exposing their pixels. */
    }
    return entry.preview;
  }

  function describe(video) {
    var entry = entryOf(video);
    var address = video.currentSrc || video.getAttribute('src') || '';
    var blob = /^blob:/i.test(address) ? address : null;
    var info = playerInfo(video);
    var kept = info.file;
    var tracks =
      blob && !kept && !video.mediaKeys && !entry.encrypted ? loadedSources.tracks(blob) : [];
    var streams = [];
    if (blob && !kept && !tracks.length) {
      // Playlists loaded for a video before this one come after it.
      streams =
        entry.streams && entry.streams.length && entry.src === address
          ? entry.streams
          : noted.slice().reverse();
      streams = streams.slice(0, MOST_STREAMS);
    }
    var bounds = video.getBoundingClientRect();
    return {
      id: entry.id,
      version: info.version,
      record: info.record,
      muted: video.muted || video.volume === 0,
      tracks: tracks,
      title: titleOf(video),
      sources: sourcesOf(video),
      streams: streams,
      blob: kept ? blob : null,
      blobType: kept ? kept.type : null,
      blobSize: kept ? kept.size : null,
      poster: webAddress(video.getAttribute('poster')),
      preview: preview(video, entry),
      width: video.videoWidth || 0,
      height: video.videoHeight || 0,
      seconds: isFinite(video.duration) && video.duration > 0 ? video.duration : null,
      live: video.duration === Infinity || !!video.srcObject,
      protected: entry.encrypted || !!video.mediaKeys,
      playing: !video.paused && !video.ended,
      area: Math.round(bounds.width * bounds.height),
      waiting: waits(video),
    };
  }

  function shown(video) {
    var bounds = video.getBoundingClientRect();
    return bounds.width >= SMALLEST && bounds.height >= SMALLEST / 2;
  }

  function addressed(video) {
    return !!(video.currentSrc || video.getAttribute('src') || video.querySelector('source'));
  }

  /** A player that has no address for its video until it's played. */
  function waits(video) {
    if (addressed(video) || video.srcObject) return false;
    return shown(video) && video.getBoundingClientRect().width >= SMALLEST_WAITING;
  }

  /** Whether there's something to say of a video: it has an address, and it's more than a dot. */
  function worthy(video) {
    if (!addressed(video)) return false;
    return shown(video) || (!video.paused && !video.muted);
  }

  var NOTHING = JSON.stringify([[], false, location.href]);
  var last = NOTHING;
  var timer = 0;

  var encoder = new TextEncoder();
  function fit(items) {
    // Keep the current clip even if it has a large set of signed addresses.
    // Drop thumbnails first. Measure UTF-8 bytes, including international titles.
    var length = 2;
    var sizes = items.map(function (item) {
      var size = encoder.encode(JSON.stringify(item)).length + 1;
      length += size;
      return size;
    });
    for (var n = items.length - 1; length > LONGEST_MESSAGE && n >= 0; n--) {
      length -= items[n].preview.length;
      sizes[n] -= items[n].preview.length;
      items[n].preview = '';
    }
    while (items.length > 1 && length > LONGEST_MESSAGE) {
      length -= sizes.pop();
      items.pop();
    }
    if (length <= LONGEST_MESSAGE || !items.length) return;
    var first = items[0];
    while (encoder.encode(JSON.stringify(first)).length > LONGEST_MESSAGE) {
      if (first.streams && first.streams.length > 1) first.streams.pop();
      else if (first.sources.length > 1) first.sources.pop();
      else break;
    }
  }

  function report() {
    timer = 0;
    if (!document.documentElement) return;
    var all = videosIn(document, [], 0, true);
    pictures.report(
      all.filter(function (item) {
        return item.tagName !== 'VIDEO';
      }),
    );
    var list = all.filter(function (item) {
      return item.tagName === 'VIDEO';
    });
    list.forEach(entryOf);
    var videos = list
      .filter(worthy)
      .map(function (video) {
        var rect = video.getBoundingClientRect();
        return {
          video: video,
          playing: !video.paused && !video.ended,
          area: rect.width * rect.height,
        };
      })
      .sort(function (a, b) {
        return Number(b.playing) - Number(a.playing) || b.area - a.area;
      })
      .slice(0, MOST_VIDEOS)
      .map(function (item) {
        return describe(item.video);
      });
    fit(videos);
    var waiting = list.some(waits);
    var shape = JSON.stringify([
      videos.map(function (video) {
        return [
          video.id,
          video.version,
          video.record,
          video.muted,
          video.tracks,
          video.title,
          video.sources,
          video.streams,
          video.blob,
          video.height,
          video.width,
          video.playing,
          video.area,
          !!video.preview,
        ].concat([video.seconds, video.live, video.protected, video.poster]);
      }),
      waiting,
      location.href,
    ]);
    if (shape === last) return;
    last = shape;
    post({ type: 'videos', videos: videos, waiting: waiting });
  }

  function later() {
    if (!timer) timer = setTimeout(report, 700);
  }

  document.addEventListener(
    'load',
    function (event) {
      if (event.target && event.target.tagName === 'IMG') later();
    },
    true,
  );
  window.addEventListener('scroll', later, { capture: true, passive: true });
  window.addEventListener('resize', later);
  window.addEventListener('popstate', later);
  window.addEventListener('hashchange', later);
  function watch() {
    later();
    try {
      new MutationObserver(later).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['poster', 'src', 'srcset', 'sizes'],
        childList: true,
        subtree: true,
      });
    } catch (error) {
      /* media events still tell */
    }
  }
  if (document.documentElement) watch();
  else document.addEventListener('DOMContentLoaded', watch, { once: true });
  window.addEventListener('pagehide', function () {
    pictures.report([]);
    if (last === NOTHING) return;
    last = NOTHING;
    post({ type: 'videos', videos: [], waiting: false });
  });
  window.addEventListener('pageshow', later);

  // ---- The video under a finger or the mouse ----

  function over(element, x, y) {
    var bounds = element.getBoundingClientRect();
    return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
  }

  /** Words the point is on: a hold there selects them, as on any page. */
  function onWords(element, x, y) {
    if (!element || element.tagName === 'VIDEO') return false;
    if (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName)) return true;
    if (element.closest && element.closest('button, [role="button"]')) return false;
    for (var node = element.firstChild; node; node = node.nextSibling) {
      if (node.nodeType !== 3 || node.nodeValue.trim().length < 2) continue;
      // A player can cover the entire video with a single control containing a
      // short label. Only defer to text selection on the selectable label itself.
      var style = getComputedStyle(element);
      if (style.userSelect === 'none' || style.webkitUserSelect === 'none') return false;
      var range = document.createRange();
      if (!range.getClientRects) return true;
      range.selectNodeContents(node);
      var lines = range.getClientRects();
      for (var n = 0; n < lines.length; n++) {
        var line = lines[n];
        if (x >= line.left && x <= line.right && y >= line.top && y <= line.bottom) return true;
      }
    }
    return false;
  }

  /** The video at a point, the site's controls over it or not; the frame there when it's in one. */
  function at(x, y) {
    var stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
    if (onWords(stack[0], x, y)) return null;
    for (var index = 0; index < stack.length; index += 1) {
      if (stack[index].tagName === 'VIDEO') return { video: stack[index] };
      if (stack[index].tagName === 'IFRAME') return { frame: stack[index] };
    }
    // Under a cover that takes every press, or in a shadow tree: by where it is.
    var best = null;
    var smallest = Infinity;
    videosIn(document, [], 0).forEach(function (video) {
      if (!shown(video) || !over(video, x, y)) return;
      var bounds = video.getBoundingClientRect();
      if (bounds.width * bounds.height < smallest) {
        smallest = bounds.width * bounds.height;
        best = video;
      }
    });
    if (best) return { video: best };
    // Embedded players sometimes disable pointer events on the entire frame.
    // Its URL is matched against videos the Android browser already knows.
    if (android) {
      var frames = document.querySelectorAll('iframe');
      for (var i = 0; i < frames.length; i++) {
        var frame = frames[i];
        if (shown(frame) && over(frame, x, y) && webAddress(frame.src)) return { frame: frame };
      }
    }
    return null;
  }

  if (android) {
    // Native controls can intercept the entire touch. Let Android identify an already
    // reported player at the press location without simulating an event on the page.
    try {
      Object.defineProperty(window, Symbol.for('raygun.video.hit'), {
        value: function (x, y) {
          var viewport = window.visualViewport;
          var hit = document.elementFromPoint(
            viewport ? viewport.offsetLeft + x * viewport.width : x * innerWidth,
            viewport ? viewport.offsetTop + y * viewport.height : y * innerHeight,
          );
          if (!hit || hit.closest('a[href]')) return null;
          if (hit.tagName === 'IFRAME') return { inFrame: webAddress(hit.src) };
          if (hit.tagName !== 'VIDEO') return null;
          return { frame: FRAME, id: entryOf(hit).id };
        },
      });
    } catch (error) {
      /* Ordinary pointer and touch reports still work. */
    }

    function finger(x, y) {
      var found = at(x, y);
      if (!found) return;
      if (found.video) {
        var video = describe(found.video);
        fit([video]);
        post({ type: 'videoTouch', video: video });
      } else post({ type: 'videoTouch', inFrame: webAddress(found.frame.src) });
    }
    // Some WebView player controls deliver a pointer event without touchstart.
    // Let Android decide whether this becomes a hold, a tap, or a scroll.
    var pointer;
    window.addEventListener(
      'pointerdown',
      function (event) {
        if (!event.isPrimary || event.button !== 0 || event.pointerType === 'mouse') return;
        pointer = { x: event.clientX, y: event.clientY, time: event.timeStamp };
        finger(pointer.x, pointer.y);
      },
      { capture: true, passive: true },
    );
    window.addEventListener(
      'touchstart',
      function (event) {
        var touch = event.touches && event.touches.length === 1 ? event.touches[0] : null;
        var first = pointer;
        pointer = null;
        if (!touch) return;
        if (
          first &&
          Math.abs(first.time - event.timeStamp) < 50 &&
          Math.abs(first.x - touch.clientX) < 1 &&
          Math.abs(first.y - touch.clientY) < 1
        )
          return;
        finger(touch.clientX, touch.clientY);
      },
      { capture: true, passive: true },
    );
  } else if (window.chrome && window.chrome.webview) {
    // Until this frame hears from Raygun, leave the site's context menu available.
    var videoMenu = false;
    if (typeof window.chrome.webview.addEventListener === 'function') {
      window.chrome.webview.addEventListener('message', function (event) {
        var message = event.data;
        if (
          message &&
          message.type === 'videoMenuState' &&
          message.frame === FRAME &&
          typeof message.enabled === 'boolean'
        )
          videoMenu = message.enabled;
      });
      function askMenu() {
        post({ type: 'videoMenuReady' });
      }
      window.addEventListener('pageshow', askMenu);
      askMenu();
    }
    window.addEventListener(
      'contextmenu',
      function (event) {
        if (event.shiftKey) return;
        var target = event.composedPath ? event.composedPath()[0] : event.target;
        if (
          target &&
          (target.tagName === 'IMG' ||
            (target.tagName !== 'VIDEO' &&
              target.getAttribute &&
              target.getAttribute('role') === 'img'))
        ) {
          var picture = pictures.describe(target);
          if (!picture) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          post({ type: 'imageMenu', video: picture });
          return;
        }
        // A long press on a touchscreen can also fire contextmenu on desktop.
        if (
          !videoMenu ||
          event.button !== 2 ||
          event.pointerType === 'touch' ||
          (target && target.closest && target.closest('a[href]'))
        )
          return;
        var found = at(event.clientX, event.clientY);
        if (!found || !found.video) return;
        var video = describe(found.video);
        // Nothing to save: the page's or the webview's own menu stays.
        if (
          video.protected ||
          (!video.sources.length &&
            !video.streams.length &&
            !video.blob &&
            !video.tracks.length &&
            !video.record)
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        fit([video]);
        post({ type: 'videoMenu', video: video });
      },
      true,
    );
  }
})();
