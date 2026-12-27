// Galleries also render pictures as one CSS background URL. Only inspect
// picture-like elements, without requesting a stylesheet or loading a preview.
// An image-set, gradient or stacked background has no single original file.
function imageAddress(image) {
  if (image.tagName === 'IMG') return image.currentSrc || image.src || '';
  if (image.tagName === 'HTML' || image.tagName === 'BODY') return '';
  try {
    var background = getComputedStyle(image).backgroundImage;
    var file = /^url\((?:"([^"\\]+)"|'([^'\\]+)'|([^()'"\\\s]+))\)$/i.exec(background);
    return file ? file[1] || file[2] || file[3] : '';
  } catch (error) {
    return '';
  }
}

// Offer the <img> resource the page actually displayed, including the chosen
// <picture>/srcset rendition. The preview is only for the menu. Saving always
// takes the original encoded bytes, so animation and transparency survive.
function imageFinder(entryOf, infoOf, webAddress, preview, post, fit) {
  var last = '';
  var types = {
    png: 'png',
    apng: 'png',
    gif: 'gif',
    jpg: 'jpeg',
    jpeg: 'jpeg',
    avif: 'avif',
    webp: 'webp',
    bmp: 'bmp',
    ico: 'x-icon',
    jxl: 'jxl',
    svg: 'svg+xml',
  };

  function describe(image) {
    var address = imageAddress(image);
    var local = /^(blob:|data:image\/)/i.test(address);
    var url = local ? '' : webAddress(address);
    if ((!local && !url) || (!image.naturalWidth && image.complete)) return null;
    var info = infoOf(image);
    var entry = entryOf(image);
    var width = image.naturalWidth || 0;
    var height = image.naturalHeight || 0;
    var name = '';
    var type = '';
    if (url) {
      var path = new URL(url).pathname;
      name = path.split('/').pop() || '';
      try {
        name = decodeURIComponent(name);
      } catch (error) {
        /* leave encoded */
      }
      var suffix = name.split('.').pop().toLowerCase();
      if (name.includes('.') && Object.prototype.hasOwnProperty.call(types, suffix))
        type = types[suffix];
    } else {
      var mime =
        (info.file && info.file.type) ||
        (address.startsWith('data:') && address.slice(5, 80).split(/[,;]/)[0]);
      if (mime && /^image\//i.test(mime)) type = mime.slice(6).toLowerCase();
    }
    var title = (image.alt || image.getAttribute('aria-label') || image.title || name || 'Image')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 120);
    return {
      id: entry.id,
      version: info.version,
      image: true,
      inline: local,
      title: title,
      width: width,
      height: height,
      imageType: type ? 'image/' + type : '',
      sources: url ? [{ url: url }] : [],
      area: width * height,
      preview: preview(image, entry),
      blobSize: info.file ? info.file.size : null,
    };
  }

  function report(list) {
    // Prefer visible pictures to icons, deduplicate repeated resources, and
    // follow the viewport when a gallery has more pictures than the menu fits.
    var candidates = [];
    list.forEach(function (image) {
      var picture = image.tagName === 'IMG';
      if (picture && (image.naturalWidth < 24 || image.naturalHeight < 24)) return;
      var rect = image.getBoundingClientRect();
      var minimum = picture ? 16 : 48;
      if (rect.width < minimum || rect.height < minimum) return;
      var visible =
        rect.bottom > 0 && rect.right > 0 && rect.left < innerWidth && rect.top < innerHeight;
      candidates.push({ image: image, visible: visible, area: rect.width * rect.height });
    });
    candidates.sort(function (a, b) {
      return Number(b.visible) - Number(a.visible) || b.area - a.area;
    });
    var used = new Set();
    var images = [];
    for (var i = 0; i < candidates.length && images.length < 24; i++) {
      var image = candidates[i].image;
      var url = imageAddress(image);
      if (!url || used.has(url)) continue;
      used.add(url);
      var item = describe(image);
      if (item) images.push(item);
    }
    fit(images);
    var next = images.length
      ? JSON.stringify(
          images.map(function (item) {
            return [item.id, item.version, item.width, item.height, item.title, !!item.preview];
          }),
        )
      : '';
    if (next === last) return;
    last = next;
    post({ type: 'images', images: images });
  }
  return { describe: describe, report: report };
}
