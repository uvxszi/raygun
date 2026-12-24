// Finds the videos on a page for "Download video" in Raygun's websites browser. It runs in every
// frame right after the page bridge (`page_bridge.js`), whose channel it uses, and only while
// Settings has video downloads on. It says:
// - `videos`: the videos the frame has, whenever that changes, for the browser's button, and
//   whether there's one the site gives no address until it's played (`waiting`);
// - `videoTouch` (Android): the video under a finger that just came down, also when the site's
//   own controls lie over it; the browser waits for the hold itself;
// - `videoMenu` (desktop): a right click on a video (Shift with it keeps the page's own menu).
// A player that feeds its video from script has a `blob:` address only it can read: such a video
// is described with the stream playlists (HLS, DASH) the frame had loaded before it started.
// Nothing is downloaded or read here; Raygun checks every address before it asks for it.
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
    message.page = location.href;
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
    if (at >= 0) noted.splice(at, 1);
    noted.push(address);
    if (noted.length > MOST_NOTED) noted.shift();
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

  // Playlists whose addresses don't say so are told by their type.
  try {
    var open = XMLHttpRequest.prototype.open;
    var loaded = function () {
      try {
        if (PLAYLIST_TYPE.test(this.getResponseHeader('content-type') || '')) {
          note(this.responseURL);
        }
      } catch (error) {
        /* another site's answer */
      }
    };
    XMLHttpRequest.prototype.open = function () {
      try {
        this.addEventListener('load', loaded, { once: true });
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

  /** Every video of a document or shadow tree, open shadow trees below it included. */
  function videosIn(root, found, depth) {
    var list = root.querySelectorAll('video');
    for (var index = 0; index < list.length; index += 1) found.push(list[index]);
    if (depth > 6) return found;
    var all = root.querySelectorAll('*');
    for (var at = 0; at < all.length && at < 20000; at += 1) {
      if (all[at].shadowRoot) videosIn(all[at].shadowRoot, found, depth + 1);
    }
    return found;
  }

  /** What's kept of a video, made the first time it's seen. */
  function entryOf(video) {
    var entry = known.get(video);
    if (entry) return entry;
    entry = { id: nextId++, src: '', streams: null, encrypted: false };
    known.set(video, entry);
    // In a shadow tree the document doesn't hear them.
    HEARD.forEach(function (type) {
      video.addEventListener(type, heard);
    });
    return entry;
  }

  var HEARD = ['loadedmetadata', 'encrypted', 'emptied'];

  /** What a video's own events say of it. */
  function heard(event) {
    var video = event.target;
    if (!video || video.tagName !== 'VIDEO') return;
    var entry = entryOf(video);
    if (event.type === 'encrypted') entry.encrypted = true;
    if (event.type === 'emptied') entry.encrypted = false;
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
      var url = new URL(address, document.baseURI).href;
      return /^https?:/i.test(url) && url.length <= LONGEST_ADDRESS ? url : null;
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

  function describe(video) {
    var entry = entryOf(video);
    var address = video.currentSrc || video.getAttribute('src') || '';
    var blob = /^blob:/i.test(address) ? address : null;
    var kept = null;
    if (blob) {
      try {
        // A whole file the page made itself, kept by the browser's download hook (Android).
        kept = window.__raygunFile ? window.__raygunFile(blob).blob : null;
      } catch (error) {
        kept = null;
      }
    }
    var streams = [];
    if (blob && !kept) {
      // Playlists loaded for a video before this one come after it.
      streams = entry.streams && entry.src === address ? entry.streams : noted.slice().reverse();
      streams = streams.slice(0, MOST_STREAMS);
    }
    var bounds = video.getBoundingClientRect();
    return {
      id: entry.id,
      title: titleOf(video),
      sources: sourcesOf(video),
      streams: streams,
      blob: kept ? blob : null,
      blobType: kept ? kept.type : null,
      blobSize: kept ? kept.size : null,
      poster: webAddress(video.getAttribute('poster')),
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

  var NOTHING = '[[],false]';
  var last = NOTHING;
  var timer = 0;

  function report() {
    timer = 0;
    if (!document.documentElement) return;
    var list = videosIn(document, [], 0);
    list.forEach(entryOf);
    var videos = list.filter(worthy).slice(0, MOST_VIDEOS).map(describe);
    while (videos.length > 1 && JSON.stringify(videos).length > LONGEST_MESSAGE) videos.pop();
    var waiting = list.some(waits);
    var shape = JSON.stringify([
      videos.map(function (video) {
        return [
          video.id,
          video.title,
          video.sources,
          video.streams,
          video.blob,
          video.height,
        ].concat([video.seconds, video.live, video.protected, video.poster]);
      }),
      waiting,
    ]);
    if (shape === last) return;
    last = shape;
    post({ type: 'videos', videos: videos, waiting: waiting });
  }

  function later() {
    if (!timer) timer = setTimeout(report, 700);
  }

  ['loadstart', 'play'].forEach(function (type) {
    document.addEventListener(type, later, true);
  });
  function watch() {
    later();
    try {
      new MutationObserver(later).observe(document.documentElement, {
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
  function onWords(element) {
    if (!element || element.tagName === 'VIDEO') return false;
    for (var node = element.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3 && node.nodeValue.trim().length > 1) return true;
    }
    return false;
  }

  /** The video at a point, the site's controls over it or not; the frame there when it's in one. */
  function at(x, y) {
    var stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
    if (onWords(stack[0])) return null;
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
    return best ? { video: best } : null;
  }

  if (android) {
    window.addEventListener(
      'touchstart',
      function (event) {
        var touch = event.touches && event.touches.length === 1 ? event.touches[0] : null;
        if (!touch) return;
        var found = at(touch.clientX, touch.clientY);
        if (!found) return;
        if (found.video) post({ type: 'videoTouch', video: describe(found.video) });
        else post({ type: 'videoTouch', inFrame: webAddress(found.frame.src) });
      },
      { capture: true, passive: true },
    );
  } else if (window.chrome && window.chrome.webview) {
    window.addEventListener(
      'contextmenu',
      function (event) {
        if (event.shiftKey) return;
        var found = at(event.clientX, event.clientY);
        if (!found || !found.video) return;
        var video = describe(found.video);
        // Nothing to save: the page's or the webview's own menu stays.
        if (video.protected || (!video.sources.length && !video.streams.length)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        post({ type: 'videoMenu', video: video });
      },
      true,
    );
  }
})();
