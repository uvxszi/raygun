// dev.raygun.eso 1.1.0. Built by raygun-ext from src/index.ts; do not edit.
"use strict";
(() => {
  // ../../packages/sdk/src/index.ts
  var defineProvider = (provider) => provider;
  var registerProvider = (provider) => {
    raygun.providers.register(provider);
  };
  var fetchText = async (url, init) => {
    const response = await raygun.http.fetch(url, init);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${url}`);
    }
    return response.text();
  };
  var SCHEME = /^[a-z][a-z0-9+.-]*:/i;
  var PARTS = /^([a-z][a-z0-9+.-]*:)\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i;
  var normalizePath = (path) => {
    const segments = [];
    const parts = path.split("/");
    parts.forEach((part, index) => {
      const last = index === parts.length - 1;
      if (part === "..") {
        if (segments.length > 1) segments.pop();
        if (last) segments.push("");
      } else if (part === ".") {
        if (last) segments.push("");
      } else {
        segments.push(part);
      }
    });
    const joined = segments.join("/");
    return joined.startsWith("/") ? joined : `/${joined}`;
  };
  var resolveUrl = (base, href) => {
    const link = href.trim();
    if (SCHEME.test(link)) return link;
    const parts = PARTS.exec(base.trim());
    if (!parts) throw new Error(`resolveUrl needs an absolute base address, not ${base}`);
    const [, scheme = "", host = "", path = "", search = ""] = parts;
    if (link.startsWith("//")) return `${scheme}${link}`;
    const origin = `${scheme}//${host}`;
    if (link === "") return `${origin}${path || "/"}${search}`;
    if (link.startsWith("#")) return `${origin}${path || "/"}${search}${link}`;
    if (link.startsWith("?")) return `${origin}${path || "/"}${link}`;
    const cut = link.search(/[?#]/);
    const [linkPath, rest] = cut < 0 ? [link, ""] : [link.slice(0, cut), link.slice(cut)];
    const directory = path.slice(0, path.lastIndexOf("/") + 1) || "/";
    const joined = linkPath.startsWith("/") ? linkPath : `${directory}${linkPath}`;
    return `${origin}${normalizePath(joined)}${rest}`;
  };
  var selectValue = (values, filter) => {
    const chosen = values?.[filter.key];
    const known = (value) => typeof value === "string" && filter.options.some((option) => option.value === value);
    if (known(chosen)) return chosen;
    if (known(filter.default)) return filter.default;
    return filter.options[0]?.value ?? "";
  };

  // src/musicPages.ts
  var ID = /^[a-z0-9][a-z0-9_-]*$/i;
  var decode = (text) => text.replace(
    /&#x([0-9a-f]+);/gi,
    (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16))
  ).replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  var tidy = (text) => decode(text).replace(/\s+/g, " ").trim();
  var lines = (html) => decode(
    html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h\d)>/gi, "\n").replace(/<[^>]*>/g, "")
  ).split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  var durationOf = (text) => {
    const part = (unit) => Number(new RegExp(`(\\d+)\\s*${unit}\\b`).exec(text ?? "")?.[1] ?? 0);
    const seconds = part("h") * 3600 + part("m") * 60 + part("s");
    return seconds > 0 ? seconds * 1e3 : null;
  };
  var MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  var dayOf = (text) => {
    const found = /(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})/i.exec(text ?? "");
    const month = MONTHS.indexOf((found?.[2] ?? "").slice(0, 3).toLowerCase());
    if (!found || month < 0) return null;
    return `${found[3]}-${String(month + 1).padStart(2, "0")}-${found[1].padStart(2, "0")}`;
  };
  var viewAllTracks = (html) => {
    const seen = /* @__PURE__ */ new Set();
    const found = [];
    const cell = /<td class="imagerow"[^>]*><a href="\/public\/products\/music\/([^"/?#]+)\/"><img[^>]*alt="([^"]*)"/g;
    for (const match of html.matchAll(cell)) {
      const id = match[1];
      const title = tidy(match[2]);
      if (!ID.test(id) || !title || seen.has(id)) continue;
      seen.add(id);
      found.push({ id, title });
    }
    return found;
  };
  var totalOf = (html) => {
    const found = /Showing\s+\d+\s+to\s+\d+\s+of\s+(\d+)/i.exec(html);
    return found ? Number(found[1]) : null;
  };
  var trackPage = (html, id) => {
    const titleAt = html.indexOf("<h1>");
    const titleEnd = html.indexOf("</h1>", titleAt);
    if (titleAt < 0 || titleEnd < 0) return null;
    const title = tidy(html.slice(titleAt + 4, titleEnd).replace(/<[^>]*>/g, ""));
    if (!title || /^not found$/i.test(title)) return null;
    const creditAt = html.indexOf('<div class="credit">', titleEnd);
    const creditEnd = creditAt < 0 ? -1 : html.indexOf('<div class="copyright">', creditAt);
    const credit = creditAt < 0 ? [] : lines(html.slice(creditAt, creditEnd < 0 ? void 0 : creditEnd));
    const above = html.slice(titleEnd, creditAt < 0 ? titleEnd : creditAt);
    const about = lines(above).filter((line) => !/^credit:?$/i.test(line)).join("\n");
    const fact = (name) => {
      const found = new RegExp(`<td class="title">${name}:</td>\\s*<td>([^<]*)</td>`, "i").exec(html);
      return found ? tidy(found[1]) : null;
    };
    const files = [
      ...new Set(
        [...html.matchAll(/archive_dl_text"><a href="(\/public\/archives\/music\/[^"]+)"/g)].map(
          (match) => match[1]
        )
      )
    ];
    return {
      id,
      title,
      credit,
      about,
      released: fact("Release date"),
      durationMs: durationOf(fact("Duration")),
      files
    };
  };
  var OTHER_LICENCE = /©|\(c\)\s*(?:19|20)\d\d|all rights reserved|\bcopyright(?:ed)?\b|\bpermission\b|non[\s-]*commercial|\bno[\s-]*derivatives?\b|\bCC[\s-]*BY[\s-]*(?:NC|ND)\b|creativecommons\.org\/licenses\/by-n[cd]|not (?:be )?(?:used|reproduced|released under)/i;
  var otherLicence = (page) => OTHER_LICENCE.test([page.about, ...page.credit].join("\n"));
  var MADE_BY = /^(?:music\s+)?(?:written|composed|performed)(?:\s+and\s+(?:written|composed|performed))?\s+by\s+/i;
  var creditedOf = (credit, about = "") => {
    const first = credit.find((line) => /\p{L}/u.test(line)) ?? "";
    let name = first.replace(/^music\s*:\s*/i, "").replace(MADE_BY, "").replace(/\s*\([^)]*\)/g, " ").replace(/\s+(?:contact\s*:|https?:\/\/|www\.).*$/i, "").replace(/\s+[–—-]\s+.*$/, "").replace(/\s+/g, " ").trim();
    if (!name || /^ESO$/i.test(name)) {
      const named = /(?:written|composed|performed)(?:\s+and\s+(?:written|composed|performed))?\s+by\s+([^;,\n]+)/i.exec(
        about
      )?.[1];
      name = named?.replace(/(?<!(?:^|\s)\p{Lu})\.\s+\p{Lu}.*$/u, "").replace(/\.\s*$/, "").replace(/\s+/g, " ").trim() || name;
    }
    const grouped = /^(.+?)\s*\/\s*(\p{L}[^/]*)$/u.exec(name);
    if (grouped) return { artist: grouped[1].trim(), group: grouped[2].trim() };
    return { artist: name || null, group: null };
  };
  var albumOf = (about) => {
    const found = /\bfrom\s+(?:the|his|her|their)\s+album\s+["'“‘]([^"'”’]+)["'”’]/i.exec(about);
    return found ? found[1].trim() : null;
  };
  var FILE_ORDER = [/\.aac$/i, /\.m4a$/i, /\.mp3$/i, /\.wav$/i];
  var streamOf = (files) => {
    for (const kind of FILE_ORDER) {
      const file = files.find((path) => kind.test(path));
      if (file) return file;
    }
    return null;
  };
  var trackOf = (page) => {
    if (otherLicence(page)) return null;
    const file = streamOf(page.files);
    if (!file) return null;
    const { artist, group } = creditedOf(page.credit, page.about);
    return {
      id: page.id,
      title: page.title,
      artist: artist ?? "ESO",
      album: albumOf(page.about) ?? group,
      durationMs: page.durationMs,
      released: dayOf(page.released),
      file
    };
  };

  // src/musicSnapshot.json
  var musicSnapshot_default = {
    about: "Generated by tools/music-snapshot.mjs from ESO's Music Archive; don't edit. Rows: id, title, artist, album, seconds, release day, file (aac, mp3, wav or a path).",
    day: "2026-12-12",
    tracks: [
      ["atrest", "At Rest", "Kevin MacLeod", null, 206, "2016-09-21", "mp3"],
      [
        "biosphere-alternate-opening-titles",
        "Bonus - Biosphere Alternate Opening Titles",
        "Jennifer Athena Galatis",
        "Biosphere",
        374,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-bhutan",
        "Bhutan",
        "Jennifer Athena Galatis",
        "Biosphere",
        1100,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-bosque-luna",
        "Bosque De La Luna",
        "Jennifer Athena Galatis",
        "Biosphere",
        244,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-cities",
        "Cities",
        "Jennifer Athena Galatis",
        "Biosphere",
        706,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-dream-of-west",
        "Bonus - The Dream of The West",
        "Jennifer Athena Galatis",
        "Biosphere",
        431,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-end-titles",
        "End Titles",
        "Jennifer Athena Galatis",
        "Biosphere",
        207,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-global-warming-2114",
        "Global Warming 2114 - Niagara Dry",
        "Jennifer Athena Galatis",
        "Biosphere",
        497,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-myth-of-east",
        "Bonus -The Myth of The East",
        "Jennifer Athena Galatis",
        "Biosphere",
        196,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-new-beginnings",
        "New Beginnings",
        "Jennifer Athena Galatis",
        "Biosphere",
        210,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-notredame",
        "Bonus - Notredame",
        "Jennifer Athena Galatis",
        "Biosphere",
        374,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-ocean",
        "Ocean Biosphere",
        "Jennifer Athena Galatis",
        "Biosphere",
        320,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-opening-titles",
        "Opening Titles",
        "Jennifer Athena Galatis",
        "Biosphere",
        180,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-our-world-today",
        "Our World Today",
        "Jennifer Athena Galatis",
        "Biosphere",
        327,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-papua-nuevaguinea",
        "Papua New Guinea",
        "Jennifer Athena Galatis",
        "Biosphere",
        806,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-planet-earth",
        "Planet Earth",
        "Jennifer Athena Galatis",
        "Biosphere",
        658,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-present-day-2014",
        "Present Day 2014",
        "Jennifer Athena Galatis",
        "Biosphere",
        643,
        "2016-06-17",
        "aac"
      ],
      [
        "biosphere-top-of-world",
        "Top of The World",
        "Jennifer Athena Galatis",
        "Biosphere",
        362,
        "2016-06-17",
        "aac"
      ],
      ["buick-hc59-score", "Score for Hubblecast 59", "Steve Buick", null, null, "2016-08-18", "wav"],
      ["chasepulsefaster", "Chase Pulse Faster", "Kevin MacLeod", null, 96, "2016-09-21", "mp3"],
      ["decisions", "Decisions", "Kevin MacLeod", null, 88, "2016-09-21", "mp3"],
      ["disasterpeace-fez-01adventure", "Adventure", "R. Vreeland", null, 198, "2016-09-22", "mp3"],
      ["disasterpeace-fez-02puzzle", "Puzzle", "R. Vreeland", null, 134, "2016-09-22", "mp3"],
      ["disasterpeace-fez-03beyond", "Beyond", "R. Vreeland", null, 185, "2016-09-22", "mp3"],
      ["disasterpeace-fez-04progress", "Progress", "R. Vreeland", null, 256, "2016-09-22", "mp3"],
      ["disasterpeace-fez-05beacon", "Beacon", "R. Vreeland", null, 153, "2016-09-22", "mp3"],
      ["disasterpeace-fez-06flow", "Flow", "R. Vreeland", null, 227, "2016-09-22", "mp3"],
      ["disasterpeace-fez-07formations", "Formations", "R. Vreeland", null, 140, "2016-09-22", "mp3"],
      ["disasterpeace-fez-08legend", "Legend", "R. Vreeland", null, 78, "2016-09-22", "mp3"],
      ["disasterpeace-fez-09compass", "Compass", "R. Vreeland", null, 164, "2016-09-22", "mp3"],
      ["disasterpeace-fez-10forgotten", "Forgotten", "R. Vreeland", null, 154, "2016-09-22", "mp3"],
      ["disasterpeace-fez-11sync", "Sync", "R. Vreeland", null, 139, "2016-09-22", "mp3"],
      ["disasterpeace-fez-12glitch", "Glitch", "R. Vreeland", null, 205, "2016-09-22", "mp3"],
      ["disasterpeace-fez-13fear", "Fear", "R. Vreeland", null, 212, "2016-09-22", "mp3"],
      ["disasterpeace-fez-14spirit", "Spirit", "R. Vreeland", null, 172, "2016-09-22", "mp3"],
      ["disasterpeace-fez-15nature", "Nature", "R. Vreeland", null, 251, "2016-09-22", "mp3"],
      ["disasterpeace-fez-16knowledge", "Knowledge", "R. Vreeland", null, 109, "2016-09-22", "mp3"],
      ["disasterpeace-fez-17death", "Death", "R. Vreeland", null, 211, "2016-09-22", "mp3"],
      ["disasterpeace-fez-18memory", "Memory", "R. Vreeland", null, 76, "2016-09-22", "mp3"],
      ["disasterpeace-fez-19pressure", "Pressure", "R. Vreeland", null, 240, "2016-09-22", "mp3"],
      ["disasterpeace-fez-20nocturne", "Nocturne", "R. Vreeland", null, 133, "2016-09-22", "mp3"],
      ["disasterpeace-fez-21age", "Age", "R. Vreeland", null, 178, "2016-09-22", "mp3"],
      ["disasterpeace-fez-22majesty", "Majesty", "R. Vreeland", null, 202, "2016-09-22", "mp3"],
      ["disasterpeace-fez-23continuum", "Continuum", "R. Vreeland", null, 155, "2016-09-22", "mp3"],
      ["disasterpeace-fez-24home", "Home", "R. Vreeland", null, 95, "2016-09-22", "mp3"],
      ["disasterpeace-fez-25reflection", "Reflection", "R. Vreeland", null, 542, "2016-09-22", "mp3"],
      ["disasterpeace-fez-26love", "Love", "R. Vreeland", null, 69, "2016-09-22", "mp3"],
      ["dyson-another-moon", "Another Moon", "John Dyson", "Darklight", 646, "2016-08-18", "aac"],
      ["dyson-blessing", "Blessing", "John Dyson", "Darklight", 926, "2016-08-18", "aac"],
      ["dyson-cabala", "Cabala", "John Dyson", "Moonwind", 659, "2016-08-18", "aac"],
      [
        "dyson-chase-the-evening",
        "Chase The Evening",
        "John Dyson",
        "Moonwind",
        1006,
        "2016-08-18",
        "aac"
      ],
      ["dyson-darklight", "Darklight", "John Dyson", "Darklight", 683, "2016-08-18", "aac"],
      [
        "dyson-edge-of-morning",
        "Edge Of Morning",
        "John Dyson",
        "Moonwind",
        573,
        "2016-08-18",
        "aac"
      ],
      ["dyson-for-the-whales", "For The Whales", "John Dyson", "Moonwind", 843, "2016-08-18", "aac"],
      ["dyson-heights", "Heights", "John Dyson", "Darklight", 128, "2016-08-18", "aac"],
      [
        "dyson-kintyre-to-skye",
        "Kintyre To Skye",
        "John Dyson",
        "Darklight",
        585,
        "2016-08-18",
        "aac"
      ],
      [
        "dyson-leaving-the-pod",
        "Leaving The Pod",
        "John Dyson",
        "Darklight",
        770,
        "2016-08-18",
        "aac"
      ],
      ["dyson-moonwind", "Moonwind", "John Dyson", "Moonwind", 584, "2016-08-18", "aac"],
      ["dyson-perhaps", "Perhaps", "John Dyson", "Darklight", 336, "2016-08-18", "aac"],
      ["dyson-retro-82", "Retro 82", "John Dyson", "Darklight", 524, "2016-08-18", "aac"],
      ["dyson-showers", "Showers", "John Dyson", "Darklight", 260, "2016-08-18", "aac"],
      ["dyson-troll-valley", "Troll Valley", "John Dyson", "Moonwind", 475, "2016-08-18", "aac"],
      ["dyson-voyager", "Voyager", "John Dyson", "Moonwind", 1112, "2016-08-18", "aac"],
      [
        "dyson-zephyrs-and-eddies",
        "Zephyrs And Eddies",
        "John Dyson",
        "Darklight",
        338,
        "2016-08-18",
        "aac"
      ],
      [
        "galatis-67-megapixels-m",
        "67 megapixels M",
        "Jennifer Athena Galatis",
        null,
        95,
        "2017-03-31",
        "aac"
      ],
      ["galatis-aero", "Aero", "Jennifer Athena Galatis", null, 208, "2016-06-17", "aac"],
      [
        "galatis-astra-chronicles",
        "Astra Chronicles",
        "Jennifer Athena Galatis",
        null,
        387,
        "2016-06-17",
        "aac"
      ],
      [
        "galatis-astronauts-view",
        "An Astronaut's View",
        "Jennifer Athena Galatis",
        null,
        702,
        "2016-06-17",
        "aac"
      ],
      [
        "galatis-binary-mastered",
        "Binary Mastered",
        "Jennifer Athena Galatis",
        null,
        155,
        "2017-01-21",
        "aac"
      ],
      ["galatis-elt", "ELT", "Jennifer Athena Galatis", null, 142, "2017-09-25", "aac"],
      ["galatis-illustris", "Illustris", "Jennifer Athena Galatis", null, 174, "2016-06-17", "aac"],
      ["galatis-in-orbit", "In Orbit", "Jennifer Athena Galatis", null, 225, "2016-06-17", "aac"],
      [
        "galatis-in-the-deep",
        "In the Deep",
        "Jennifer Athena Galatis",
        null,
        114,
        "2017-01-25",
        "aac"
      ],
      ["galatis-signals", "Signals", "Jennifer Athena Galatis", null, 8775, "2018-08-22", "aac"],
      [
        "galatis-star-fleet-bridge",
        "Star Fleet Bridge",
        "Jennifer Athena Galatis",
        null,
        null,
        "2018-08-22",
        "wav"
      ],
      [
        "ghostpocalypse-7master",
        "Ghostpocalypse - 7 Master",
        "Kevin MacLeod",
        null,
        119,
        "2016-09-21",
        "mp3"
      ],
      [
        "hubble-final-frontier",
        "Hubble The Final Frontier",
        "Jennifer Athena Galatis",
        null,
        1107,
        "2016-07-15",
        "aac"
      ],
      ["milos-no-return", "NO RETURN - BEZ NAVRATU", "Miloš Rábl", null, 446, "2018-08-20", "aac"],
      [
        "milos-star-storm",
        "STAR STORM HVEZDNA BOURE Emi",
        "Miloš Rábl",
        null,
        726,
        "2018-08-20",
        "aac"
      ],
      [
        "milos-under-the-african-sky",
        "UNDER THE AFRICAN SKY - POD AFRICKYM NEBEMI Dmi",
        "Miloš Rábl",
        null,
        673,
        "2018-08-20",
        "aac"
      ],
      ["monell-a-new-dawn", "A New Dawn", "Johan B. Monell", null, 115, "2017-03-17", "mp3"],
      ["monell-alien-worlds", "Alien Worlds", "Johan B. Monell", null, 727, "2016-06-17", "aac"],
      [
        "monell-beauty-of-life-2",
        "Beauty Of Life 2",
        "Johan B. Monell",
        null,
        1084,
        "2016-06-17",
        "aac"
      ],
      ["monell-black-holes", "Black Holes", "Johan B. Monell", null, 244, "2016-06-17", "aac"],
      ["monell-city-desole", "City Desole", "Johan B. Monell", null, 200, "2016-06-17", "aac"],
      ["monell-coctail-alle", "Coctail Alle", "Johan B. Monell", null, 217, "2016-06-17", "aac"],
      ["monell-dark-matter", "Dark Matter", "Johan B. Monell", null, 514, "2016-06-17", "aac"],
      [
        "monell-explorer-unknown-1",
        "Explorer Of The Unknown",
        "Johan B. Monell",
        null,
        129,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-explorer-unknown-2",
        "Explorer Of The Unknown Part II",
        "Johan B. Monell",
        null,
        713,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-gamma-ray-bursts",
        "Gamma Ray Bursts",
        "Johan B. Monell",
        null,
        538,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-ghost-assen-morning",
        "Ghost Assen Morning",
        "Johan B. Monell",
        null,
        362,
        "2017-03-17",
        "aac"
      ],
      ["monell-harbour-lights", "Harbour Lights", "Johan B. Monell", null, 189, "2016-06-17", "aac"],
      ["monell-history", "History", "Johan B. Monell", null, 302, "2017-03-17", "aac"],
      [
        "monell-hubble-goes-on",
        "The Hubble Goes On",
        "Johan B. Monell",
        null,
        271,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-light-end-world",
        "Light At The End Of The World",
        "Johan B. Monell",
        null,
        266,
        "2016-06-17",
        "aac"
      ],
      ["monell-lights", "Lights", "Johan B. Monell", null, 217, "2016-06-17", "aac"],
      ["monell-luka", "Luka", "Johan B. Monell", null, 269, "2016-06-17", "aac"],
      ["monell-my-passion", "My Passion", "Johan B. Monell", null, 170, "2016-06-17", "aac"],
      [
        "monell-navigation-part-1-2-3-mix-4",
        "Navigation Part 1, 2 & 3 Mix 4",
        "Johan B. Monell",
        null,
        1092,
        "2016-08-22",
        "mp3"
      ],
      [
        "monell-nice-to-know-you",
        "Nice To Know You",
        "Johan B. Monell",
        null,
        369,
        "2016-08-22",
        "mp3"
      ],
      [
        "monell-no-measure-of-sadness",
        "No Measure Of Sadness",
        "Johan B. Monell",
        null,
        698,
        "2016-08-22",
        "aac"
      ],
      [
        "monell-nouvelle-orleans",
        "La Nouvelle-Orleans",
        "Johan B. Monell",
        null,
        175,
        "2016-06-17",
        "aac"
      ],
      ["monell-origins-1", "Origins", "Johan B. Monell", null, 135, "2016-06-17", "aac"],
      ["monell-origins-2", "Origins Part 2", "Johan B. Monell", null, 4259, "2016-06-17", "aac"],
      ["monell-origins-3", "Origins Part 3", "Johan B. Monell", null, 133, "2016-06-17", "aac"],
      ["monell-origins-4", "Origins Part 4", "Johan B. Monell", null, 228, "2016-06-17", "aac"],
      ["monell-origins-5", "Origins Part V", "Johan B. Monell", null, 177, "2016-06-17", "aac"],
      ["monell-passing-by", "Passing By", "Johan B. Monell", null, 143, "2016-06-17", "aac"],
      ["monell-planetarium", "Planetaruim", "Johan B. Monell", null, 1006, "2016-06-17", "aac"],
      ["monell-present-danger", "Present Danger", "Johan B. Monell", null, 167, "2017-03-17", "aac"],
      [
        "monell-rosetta-mission",
        "Rosetta Mission",
        "Johan B. Monell",
        null,
        380,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-shadow-universe-1",
        "Shadow Of The Universe Part 1 - Theme",
        "Johan B. Monell",
        null,
        338,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-shadow-universe-2",
        "Shadow Of The Universe Part II - Theme",
        "Johan B. Monell",
        null,
        161,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-shadow-universe-3",
        "Shadow Of The Universe Part III - Theme",
        "Johan B. Monell",
        null,
        147,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-shadow-universe-4",
        "Shadow Of The Universe Part IV - Theme",
        "Johan B. Monell",
        null,
        198,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-shadow-universe-5",
        "Shadow Of The Universe Part V - Theme",
        "Johan B. Monell",
        null,
        243,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-shadow-universe-6",
        "Shadow Of The Universe Part VI - Theme",
        "Johan B. Monell",
        null,
        773,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-shadow-universe-7",
        "Shadow Of The Universe Part VII - Theme",
        "Johan B. Monell",
        null,
        268,
        "2016-06-17",
        "aac"
      ],
      ["monell-silent-lands", "Silent Lands", "Johan B. Monell", null, 454, "2016-06-17", "aac"],
      [
        "monell-silverline-junction",
        "Silverline Junction",
        "Johan B. Monell",
        null,
        196,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-space-out-routine",
        "Space Out Routine",
        "Johan B. Monell",
        null,
        1098,
        "2016-08-22",
        "aac"
      ],
      ["monell-stargazer", "Stargazer", "Johan B. Monell", null, 394, "2016-06-17", "aac"],
      ["monell-stellar-1", "Stellar 1", "Johan B. Monell", null, 400, "2017-03-17", "mp3"],
      [
        "monell-the-enemy-within-20",
        "The Enemy Within 2.0",
        "Johan B. Monell",
        null,
        204,
        "2016-08-22",
        "mp3"
      ],
      ["monell-the-lake", "The Lake", "Johan B. Monell", null, 199, "2016-06-17", "aac"],
      ["monell-the-traveller", "The Traveller", "Johan B. Monell", null, 835, "2016-08-22", "aac"],
      ["monell-universum-4", "Universum 4", "Johan B. Monell", null, 284, "2016-08-22", "mp3"],
      ["monell-weird-space", "Weird Space", "Johan B. Monell", null, 120, "2017-03-17", "mp3"],
      [
        "monell-where-you-find-love",
        "Where You Find Love",
        "Johan B. Monell",
        null,
        216,
        "2016-06-17",
        "aac"
      ],
      [
        "monell-white-skin-tan-teeth",
        "White skin, Tan Teeth",
        "Johan B. Monell",
        null,
        306,
        "2016-08-22",
        "mp3"
      ],
      [
        "movementproposition",
        "Movement Proposition",
        "Kevin MacLeod",
        null,
        141,
        "2016-09-21",
        "mp3"
      ],
      ["mylonite-a26", "A26", "Mylonite MRP", null, 300, "2018-11-06", "aac"],
      ["mylonite-a29", "A29", "Mylonite MRP", null, 122, "2018-11-06", "aac"],
      ["mylonite-abime-galactique", "Abîme galactique", "Mylonite", null, 174, "2017-01-21", "aac"],
      [
        "mylonite-au-dela-de-l-horizon",
        "Au-delà de l'horizon",
        "Mylonite",
        null,
        185,
        "2017-07-24",
        "aac"
      ],
      ["mylonite-berceuse-spatiale", "Berceuse spatiale", "Mylonite", null, 211, "2017-10-17", "aac"],
      [
        "mylonite-breath-of-my-soul",
        "Breath of my Soul",
        "Mylonite MRP",
        null,
        324,
        "2018-11-06",
        "aac"
      ],
      [
        "mylonite-calming-meditation",
        "Calming Meditation",
        "Mylonite",
        null,
        195,
        "2016-08-30",
        "aac"
      ],
      ["mylonite-champ-magnetique", "Champ magnétique", "Mylonite", null, 160, "2017-12-05", "aac"],
      ["mylonite-composition-105", "Composition 105", "Mylonite", null, 114, "2016-08-30", "aac"],
      ["mylonite-composition-114", "Composition 114", "Mylonite", null, 97, "2016-08-30", "aac"],
      ["mylonite-composition-117", "Composition 117", "Mylonite", null, 246, "2016-08-30", "aac"],
      ["mylonite-composition-118", "Composition 118", "Mylonite", null, 179, "2016-08-30", "aac"],
      ["mylonite-composition-120", "Composition 120", "Mylonite", null, 137, "2016-08-30", "aac"],
      ["mylonite-composition-123", "Composition 123", "Mylonite", null, 150, "2016-08-30", "aac"],
      ["mylonite-composition-129", "Composition 129", "Mylonite", null, 234, "2016-08-30", "aac"],
      ["mylonite-composition-130", "Composition 130", "Mylonite", null, 94, "2016-08-30", "aac"],
      ["mylonite-composition-137", "Composition 137", "Mylonite", null, 184, "2016-08-30", "aac"],
      ["mylonite-composition-33", "Composition 33", "Mylonite", null, 218, "2016-08-30", "aac"],
      ["mylonite-composition-67", "Composition 67", "Mylonite", null, 57, "2016-08-30", "aac"],
      ["mylonite-composition-83", "Composition 83", "Mylonite", null, 219, "2016-08-30", "aac"],
      ["mylonite-composition-85", "Composition 85", "Mylonite", null, 223, "2016-08-30", "aac"],
      ["mylonite-composition-87", "Composition 87", "Mylonite", null, 96, "2016-08-30", "aac"],
      ["mylonite-composition-93", "Composition 93", "Mylonite", null, 189, "2016-08-30", "aac"],
      [
        "mylonite-cosmos-and-chaos",
        "Cosmos & Chaos – Aaron Kane Theme",
        "Mylonite",
        null,
        346,
        "2018-02-05",
        "aac"
      ],
      ["mylonite-just-fly", "Just fly", "Mylonite", null, 333, "2018-02-05", "aac"],
      ["mylonite-lomelinde", "Lomelinde – Voyage", "Mylonite", null, 166, "2018-02-05", "aac"],
      [
        "mylonite-reflection-meditation",
        "Reflection Meditation",
        "Mylonite",
        null,
        93,
        "2016-08-30",
        "aac"
      ],
      ["mylonite-starlight", "Starlight", "Mylonite MRP", null, 366, "2018-11-06", "aac"],
      [
        "mylonite-tacitus-theme",
        "Tacitus theme – Aaron Kane variation",
        "Mylonite",
        null,
        180,
        "2018-02-05",
        "aac"
      ],
      ["mylonite-theme-pariverse", "Thème Pariverse", "Mylonite", null, 283, "2018-02-05", "aac"],
      [
        "mylonite-variations-electrique",
        "Variations électrique",
        "Mylonite",
        null,
        119,
        "2017-02-08",
        "aac"
      ],
      ["mylonite-zoom-in-space", "Zoom in space", "Mylonite", null, 87, "2016-10-29", "aac"],
      [
        "new-horizons-airdrive",
        "Airdrive",
        "Alexander Fedorov",
        "Fifth Dimension Volume 2",
        359,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-alien-planet",
        "Alien Planet",
        "Alexey Lavrentev",
        "Fifth Dimension Volume 2",
        195,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-alien-sun-light",
        "Alien Sun Light",
        "Oleg Pavlov",
        "Fifth Dimension Volume 1",
        199,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-always-there",
        "Always There",
        "Sergei Chekalin",
        "Fifth Dimension Volume 1",
        363,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-are-you-spaced",
        "Are You Spaced?",
        "Sirius Radiance",
        "Fifth Dimension Volume 3",
        248,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-asteroid-belt",
        "Asteroid Belt",
        "Sergey Sirotkin",
        "Fifth Dimension Volume 1",
        248,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-astronautic",
        "Astronautic",
        "Konstantin Kayhanidi",
        "Fifth Dimension Volume 1",
        388,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-at-the-edge-of-the-universe",
        "At the Edge of the Universe",
        "Oleg Pavlov",
        "Fifth Dimension Volume 1",
        207,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-belt-of-orion",
        "Belt Of Orion",
        "Pulsar",
        "Fifth Dimension Volume 2",
        405,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-between-the-stars",
        "Between the Stars",
        "Sergey Chekalin",
        "Fifth Dimension Volume 4",
        278,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-birth-of-colours",
        "Birth of Colours",
        "Harut Kotanjian",
        "Fifth Dimension Volume 2",
        404,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-breathing-of-love",
        "Breathing Of Love",
        "Flaer Smin feat InWinter",
        "Fifth Dimension Volume 4",
        425,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-bridge",
        "Bridge",
        "Sergei Utkin",
        "Fifth Dimension Volume 4",
        630,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-cirrus-cloud",
        "Cirrus Cloud",
        "Tenth Cloud",
        "Fifth Dimension Volume 2",
        224,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-conjunction",
        "Conjunction",
        "Vitaliy Baldych",
        "Fifth Dimension Volume 3",
        241,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-constructing-feelings-part-3",
        "Constructing feelings, part 3",
        "Victor Argonov",
        "Fifth Dimension Volume 6",
        467,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-correspondence-with-the-bot",
        "Correspondence with the Bot",
        "Alzar DrOwL",
        "Fifth Dimension Volume 3",
        337,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-crying-soul",
        "Crying Soul",
        "Oleg Pavlov",
        "Fifth Dimension Volume 2",
        243,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-discomorpher-1",
        "Discomorpher 1",
        "Kirill Sawazki",
        "Fifth Dimension Volume 3",
        421,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-dream-of-universe-2",
        "Dream of Universe",
        "Alzar DrOwL",
        "Fifth Dimension Volume 2",
        299,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-dream-of-universe-4",
        "Dream Of Universe",
        "Alzar DrOwL",
        "Fifth Dimension Volume 4",
        268,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-earth-in-space",
        "Earth in Space",
        "Alexander Nelipa",
        "Fifth Dimension Volume 6",
        3637,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-equilibrium",
        "Equilibrium",
        "Nickolay Fedorenko",
        "Fifth Dimension Volume 3",
        186,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-ethno-fantasy",
        "Ethno-fantasy",
        "Olga Strawberries",
        "Fifth Dimension Volume 1",
        365,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-fantasy",
        "Fantasy (full mix'15)",
        "Alexander Panov",
        "Fifth Dimension Volume 6",
        199,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-flicker",
        "Flicker",
        "Alexei Tikhomirov",
        "Fifth Dimension Volume 3",
        288,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-for-pluto",
        "For Pluto",
        "Andrei Klimkovsky",
        "Fifth Dimension Volume 6",
        832,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-full-moon",
        "Full Moon",
        "Alexey Tikhomirov",
        "Fifth Dimension Volume 2",
        265,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-gagarin",
        "Gagarin",
        "Chronos",
        "Fifth Dimension Volume 3",
        470,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-golden-autumn",
        "Golden Autumn",
        "Pulsar",
        "Fifth Dimension Volume 3",
        458,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-gravity-part-3",
        "Gravity part 3",
        "Astral Electronic",
        "Fifth Dimension Volume 1",
        327,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-gravity-part-4",
        "Gravity, part 4",
        "Astral Electronic",
        "Fifth Dimension Volume 1",
        227,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-heaven-locomotive",
        "Heaven Locomotive",
        "A. Fedorov",
        "Fifth Dimension Volume 3",
        354,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-horizon",
        "Horizon",
        "Aleksey Kovalenko",
        "Fifth Dimension Volume 6",
        485,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-illuminator",
        "Illuminator",
        "Vitaliy Baldych",
        "Fifth Dimension Volume 2",
        312,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-in-the-desert",
        "In the Desert",
        "Sergey Chekalin",
        "Fifth Dimension Volume 2",
        311,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-infinite-universe",
        "Infinite Universe",
        "Kirill Sawazki",
        "Fifth Dimension Volume 6",
        611,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-inkas-caves",
        "Inkas Caves",
        "Nuclearmetal",
        "Fifth Dimension Volume 1",
        308,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-la-mystere",
        "La Mystere",
        "Astral Electronic",
        "Fifth Dimension Volume 3",
        226,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-lauft",
        "Lauft",
        "Kirill Sawazki",
        "Fifth Dimension Volume 4",
        356,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-man-and-dolphin",
        "Man and Dolphin",
        "Ignat Merenkov",
        "Fifth Dimension Volume 4",
        241,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-mars",
        "Mars",
        "Nickolay Fedorenko",
        "Fifth Dimension Volume 1",
        250,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-memories-of-your-summer",
        "Мemories of Your Summer",
        "Vitaliy Kostik",
        "Fifth Dimension Volume 4",
        256,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-midnight-rain",
        "Midnight Rain",
        "The Molecule Proj.",
        "Fifth Dimension Volume 2",
        311,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-moemoea",
        "Moemoea",
        "Krokar",
        "Fifth Dimension Volume 4",
        265,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-motifatty",
        "Motifatty",
        "A.Fedorov",
        "Fifth Dimension Volume 6",
        314,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-nightmare",
        "Nightmare",
        "Nuclearmetal",
        "Fifth Dimension Volume 1",
        417,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-ocean-pictures-2",
        "Ocean Pictures 2",
        "Konstantin Kayhanidi",
        "Fifth Dimension Volume 1",
        380,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-opening-space-instrumental",
        "Opening Space Instrumental",
        "Apples From Mars",
        "Fifth Dimension Volume 6",
        220,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-opera-2032-dream",
        "Opera 2032, Dream",
        "Victor Argonov",
        "Fifth Dimension Volume 3",
        290,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-opera-project-2032-night",
        "Opera Project 2032, Night",
        "Victor Argonov",
        "Fifth Dimension Volume 1",
        83,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-opera-project-2032-red-dawn",
        "Opera Project 2032, Red Dawn",
        "Victor Argonov",
        "Fifth Dimension Volume 1",
        225,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-pain",
        "Pain",
        "Alexey Tikhomirov",
        "Fifth Dimension Volume 1",
        194,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-paleovisit",
        "Paleovisit",
        "Alexey Tikhomirov",
        "Fifth Dimension Volume 1",
        210,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-part-2-constructing-the-information",
        "Part 2, Constructing The Information",
        "Victor Argonov",
        "Fifth Dimension Volume 4",
        380,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-people-and-space",
        "People and Space",
        "Sergei Chekalin",
        "Fifth Dimension Volume 1",
        288,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-planetarium",
        "Planetarium",
        "Nuclearmetal",
        "Fifth Dimension Volume 2",
        303,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-portland-staunton",
        "Portland Staunton",
        "Pulse 80",
        "Fifth Dimension Volume 4",
        221,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-prayer",
        "Prayer",
        "Oleg Pavlov",
        "Fifth Dimension Volume 3",
        296,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-prelude-h-minor",
        "Prelude H-minor J. Bach",
        "Andrey Klimkovsky",
        "Fifth Dimension Volume 3",
        345,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-rain-drops",
        "Rain Drops",
        "Ether",
        "Fifth Dimension Volume 3",
        277,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-rebirth-of-the-earth",
        "Rebirth of the Earth",
        "A. Fedorov",
        "Fifth Dimension Volume 6",
        399,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-remember-me",
        "Remember Me",
        "Andre Morgunoff",
        "Fifth Dimension Volume 2",
        337,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-river-of-life",
        "River of Life",
        "Ignat Merenkov",
        "Fifth Dimension Volume 6",
        239,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-running-to-the-stars",
        "Running to the Stars",
        "Innerspace",
        "Fifth Dimension Volume 3",
        267,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-seeing-the-sunset",
        "Seeing The Sunset",
        "The Molecule Proj.",
        "Fifth Dimension Volume 3",
        440,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-signal-from-star",
        "Signal From Star",
        "Andrew Klimkovsky",
        "Fifth Dimension Volume 4",
        264,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-skyline",
        "Skyline",
        "Miss Jane",
        "Fifth Dimension Volume 4",
        277,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-snow-fell",
        "Snow fell",
        "Sergey Chekalin",
        "Fifth Dimension Volume 3",
        240,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-solar-patches-of-light",
        "Solar Patches of Light",
        "Andrei Krivosheev",
        "Fifth Dimension Volume 6",
        188,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-solar-wind",
        "Solar Wind",
        "Astral Electronic",
        "Fifth Dimension Volume 2",
        505,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-solitarius",
        "Solitarius",
        "mDullu",
        "Fifth Dimension Volume 4",
        333,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-sooner-or-later",
        "Sooner Or Later",
        "Аleksandr Zinovatnyi",
        "Fifth Dimension Volume 4",
        494,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-soul-of-electricity",
        "Soul of Electricity",
        "K. Sawazki & M. Dullu",
        "Fifth Dimension Volume 6",
        855,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-strange-lights-of-other-planets",
        "Strange lights of Other Planets",
        "Nikita Osipoff",
        "Fifth Dimension Volume 3",
        214,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-the-constellation-of-orion",
        "The Constellation of Orion",
        "Aleksey Kovalenko",
        "Fifth Dimension Volume 6",
        560,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-the-light-of-fallen-star",
        "The Light of Fallen Star",
        "Stanislav Gulya",
        "Fifth Dimension Volume 1",
        300,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-the-mirage",
        "The Mirage",
        "Alexey Tikhomirov",
        "Fifth Dimension Volume 6",
        309,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-the-song-of-gull",
        "The Song of Gull",
        "Stanislav Gulya",
        "Fifth Dimension Volume 1",
        318,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-the-tramp",
        "The Tramp",
        "Mabi",
        "Fifth Dimension Volume 2",
        280,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-the-way-to-alpha",
        "The Way To Alpha",
        "Astral Electronic",
        "Fifth Dimension Volume 4",
        480,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-theme-one",
        "Theme One",
        "Harut Katadzhyan",
        "Fifth Dimension Volume 1",
        230,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-theme-seven",
        "Theme Seven",
        "Harut Katadzhyan",
        "Fifth Dimension Volume 1",
        256,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-theremin-party",
        "Theremin Party",
        "Nikita Osipoff",
        "Fifth Dimension Volume 4",
        167,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-thinking-out-loud",
        "Thinking out loud",
        "Oleg Pavlov",
        "Fifth Dimension Volume 4",
        248,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-transformed-transmission",
        "Transformed Transmission",
        "WMRI",
        "Fifth Dimension Volume 2",
        460,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-travel",
        "Travel",
        "Sergei Chekalin",
        "Fifth Dimension Volume 6",
        365,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-universal-vasts",
        "Universal Vasts",
        "Mornastra",
        "Fifth Dimension Volume 2",
        337,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-venus-eyes",
        "Venus Eyes",
        "Chronos",
        "Fifth Dimension Volume 6",
        646,
        "2016-08-21",
        "aac"
      ],
      [
        "new-horizons-voices-of-the-universe",
        "Voices of the Universe",
        "Sergey Sirotkin",
        "Fifth Dimension Volume 1",
        830,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-waiting-for-beth",
        "Waiting For Beth",
        "Dmitry Lee'o",
        "Fifth Dimension Volume 2",
        236,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-weightlessness",
        "Weightlessness",
        "Mornastra",
        "Fifth Dimension Volume 4",
        264,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-what-whispered-the-stars",
        "What Whispered the Stars",
        "Mornastra",
        "Fifth Dimension Volume 3",
        257,
        "2016-08-22",
        "mp3"
      ],
      [
        "new-horizons-with-memory-of-kaikhanidy",
        "With Memory of Kaikhanidy",
        "Angelo Teylor",
        "Fifth Dimension Volume 3",
        264,
        "2016-08-22",
        "mp3"
      ],
      [
        "orbital-flight-aurora-borealis",
        "Aurora Borealis",
        "STAN DART",
        "Orbital Flight",
        451,
        "2016-06-17",
        "aac"
      ],
      [
        "orbital-flight-satellite",
        "Satellite",
        "STAN DART",
        "Orbital Flight",
        468,
        "2016-06-17",
        "aac"
      ],
      ["orion-fog", "Orion Fog", "tonelabs", null, 473, "2016-07-15", "aac"],
      [
        "pics-at-exhibition-circuits",
        "Circuits",
        "STAN DART",
        "The Neon City Chronicles",
        600,
        "2016-06-17",
        "aac"
      ],
      [
        "pics-at-exhibition-organic-life",
        "Organic Life",
        "STAN DART",
        "Pictures At An Exhibition",
        574,
        "2016-06-17",
        "aac"
      ],
      [
        "pics-at-exhibition-tower-of-darkness",
        "The Tower Of Darkness",
        "STAN DART",
        "Pictures At An Exhibition",
        636,
        "2016-06-17",
        "aac"
      ],
      ["polizois-death-star", "Death Star", "Konstantino Polizois", null, 184, "2016-11-21", "aac"],
      ["polizois-loneliness", "Loneliness", "Konstantino Polizois", null, 177, "2016-11-21", "aac"],
      ["polizois-the-veil", "The Veil", "Konstantino Polizois", null, 306, "2016-11-21", "aac"],
      [
        "polychroniadis-awakening-from-oblivion",
        "Awakening from Oblivion",
        "Dimitris Polychroniadis",
        null,
        647,
        "2019-01-08",
        "aac"
      ],
      [
        "polychroniadis-beyond-the-galaxies",
        "Beyond the Galaxies",
        "Dimitris Polychroniadis",
        null,
        397,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-crossing-the-boundaries",
        "Crossing the Boundaries",
        "Dimitris Polychroniadis",
        null,
        146,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-distant-echoes",
        "Distant Echoes",
        "Dimitris Polychroniadis",
        null,
        334,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-embrasing-the-unknown",
        "Embrasing the Unknown",
        "Dimitris Polychroniadis",
        null,
        177,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-feeling-the-cosmos",
        "Feeling the Cosmos",
        "Dimitris Polychroniadis",
        null,
        141,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-fire-in-the-heavens",
        "Fire in the Heavens",
        "Dimitris Polychroniadis",
        null,
        189,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-interconnected-with-cosmos",
        "Interconnected with Cosmos",
        "Dimitris Polychroniadis",
        null,
        183,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-replicants-rising",
        "Replicants Rising",
        "Dimitris Polychroniadis",
        null,
        203,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-serenity",
        "Serenity",
        "Dimitris Polychroniadis",
        null,
        255,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-terraforming",
        "Terraforming",
        "Dimitris Polychroniadis",
        null,
        176,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-the-vast-space",
        "The Vast Space",
        "Dimitris Polychroniadis",
        null,
        473,
        "2018-08-14",
        "aac"
      ],
      [
        "polychroniadis-universal-message",
        "Universal Message",
        "Dimitris Polychroniadis",
        null,
        156,
        "2018-08-14",
        "aac"
      ],
      ["rising", "Rising", "Kevin MacLeod", null, 151, "2016-09-21", "mp3"],
      ["robo-western", "Robo-Western", "Kevin MacLeod", null, 61, "2016-09-21", "mp3"],
      ["simplex", "Simplex", "Kevin MacLeod", null, 183, "2016-09-21", "mp3"],
      [
        "stan-dart-companion-1",
        "The Companion (Part One)",
        "STAN DART",
        null,
        486,
        "2016-06-17",
        "aac"
      ],
      [
        "stan-dart-companion-2",
        "The Companion (Part Two)",
        "STAN DART",
        null,
        486,
        "2016-06-17",
        "aac"
      ],
      ["stan-dart-liquid-elements", "Liquid Elements", "STAN DART", null, 435, "2016-06-17", "aac"],
      ["stan-dart-the-search", "The Search", "STAN DART", null, 528, "2016-06-17", "aac"],
      [
        "tales-solar-system-olympus-moons",
        "Olympus Mons",
        "STAN DART",
        "Tales From The Solar System - The Inner Planets",
        512,
        "2016-06-17",
        "aac"
      ],
      [
        "tales-solar-system-rings-of-beauty",
        "Rings Of Beauty",
        "STAN DART",
        "Tales From The Solar System - The Outer Planets",
        834,
        "2016-06-17",
        "aac"
      ],
      ["the-red-north-48kh", "The Red North", "tonelabs", null, 411, "2016-07-15", "aac"],
      [
        "turusov-across-the-milky-way",
        "Across The Milky Way (Reprise)",
        "Tim Turusov",
        null,
        null,
        "2017-04-10",
        "wav"
      ],
      [
        "turusov-breathing-silence",
        "Breathing Silence",
        "Tim Turusov",
        null,
        297,
        "2017-04-10",
        "aac"
      ],
      ["turusov-feels-like-home", "Feels Like Home", "Tim Turusov", null, 943, "2017-04-10", "aac"],
      ["turusov-final-light", "Final Light", "Tim Turusov", null, null, "2017-04-10", "wav"],
      ["turusov-life-long-second", "Life Long Second", "Tim Turusov", null, 262, "2017-04-10", "aac"],
      ["turusov-saturn-hotline", "Saturn Hotline", "Tim Turusov", null, 154, "2017-04-10", "aac"],
      ["turusov-stream-of-time", "Stream Of Time", "Tim Turusov", null, 257, "2017-04-10", "aac"],
      ["turusov-sun-and-wind", "Sun And Wind", "Tim Turusov", null, 342, "2017-04-10", "aac"],
      ["turusov-the-5th-season", "The 5th Season", "Tim Turusov", null, 289, "2017-04-10", "aac"],
      ["turusov-the-past", "The Past", "Tim Turusov", null, 254, "2017-04-10", "aac"],
      [
        "turusov-three-hundred-years",
        "Three Hundred Years",
        "Tim Turusov",
        null,
        291,
        "2017-04-10",
        "aac"
      ],
      [
        "turusov-through-millions-of-light-years",
        "Through Millions Of Light Years",
        "Tim Turusov",
        null,
        279,
        "2017-04-10",
        "aac"
      ],
      ["turusov-touch", "Touch", "Tim Turusov", null, null, "2017-04-10", "wav"],
      ["vital-abertura", "Abertura", "Tomaz Vital", null, 129, "2018-11-15", "aac"],
      ["vital-amigos-celestes", "Amigos Celestes", "Tomaz Vital", null, 286, "2018-11-15", "aac"],
      ["vital-auroras-pt-1", "Auroras Pt. 1", "Tomaz Vital", null, 396, "2018-11-15", "aac"],
      ["vital-auroras-pt-2", "Auroras Pt. 2", "Tomaz Vital", null, 402, "2018-11-15", "aac"],
      [
        "vital-corrente-da-vida-pt-1",
        "Corrente da Vida Pt. 1",
        "Tomaz Vital",
        null,
        355,
        "2018-11-15",
        "aac"
      ],
      [
        "vital-corrente-da-vida-pt-2",
        "Corrente da Vida Pt. 2",
        "Tomaz Vital",
        null,
        113,
        "2018-11-15",
        "aac"
      ],
      [
        "vital-corrente-da-vida-pt-3",
        "Corrente da Vida Pt. 3",
        "Tomaz Vital",
        null,
        316,
        "2018-11-15",
        "aac"
      ],
      [
        "vital-daqui-a-cinco-bilhoes-de-anos",
        "Daqui a cinco Bilhões de Anos",
        "Tomaz Vital",
        null,
        410,
        "2018-11-15",
        "aac"
      ],
      ["vital-edge-of-universe", "Edge of Universe", "Tomaz Vital", null, 163, "2018-11-15", "mp3"],
      ["vital-esperanca-pt-1", "Esperança Pt. 1", "Tomaz Vital", null, 123, "2018-11-15", "aac"],
      ["vital-esperanca-pt-2", "Esperança Pt. 2", "Tomaz Vital", null, 312, "2018-11-15", "aac"],
      ["vital-esperanca-pt-3", "Esperança Pt. 3", "Tomaz Vital", null, 228, "2018-11-15", "aac"],
      ["vital-horizontes-pt-1", "Horizontes Pt. 1", "Tomaz Vital", null, 525, "2018-11-15", "aac"],
      ["vital-horizontes-pt-2", "Horizontes Pt. 2", "Tomaz Vital", null, 483, "2018-11-15", "aac"],
      ["vital-hubble-25-years", "Hubble 25 years", "Tomaz Vital", null, 48, "2018-11-15", "mp3"],
      ["vital-nebula-1", "Nebula 1", "Tomaz Vital", null, 176, "2018-11-15", "aac"],
      ["zero-project-agnus-dei", "Agnus Dei", "zero-project", null, 1772, "2016-07-19", "aac"],
      [
        "zero-project-agnus-dei-extended",
        "Agnus Dei (with extended intro)",
        "zero-project",
        null,
        1816,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-andromeda", "Andromeda", "zero-project", null, 307, "2016-07-19", "aac"],
      ["zero-project-appassionata", "Appassionata", "zero-project", null, 1368, "2016-07-19", "aac"],
      ["zero-project-awakening", "Awakening", "zero-project", null, 5687, "2016-07-19", "aac"],
      ["zero-project-benedictus", "Benedictus", "zero-project", null, 439, "2016-07-19", "aac"],
      [
        "zero-project-beyond-earth-instrumental",
        "Beyond earth (instrumental version)",
        "zero-project",
        null,
        358,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-celtic-dream", "Celtic dream", "zero-project", null, 427, "2016-07-19", "aac"],
      [
        "zero-project-come-to-me-instrumental",
        "Come to me (instrumental version)",
        "zero-project",
        null,
        364,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-dawn-of-a-new-era",
        "Dawn of a new era",
        "zero-project",
        null,
        348,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-disabled-emotions-suite-5",
        "Disabled emotions suite - Part 5",
        "zero-project",
        null,
        289,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-distorted-reality",
        "Distorted reality",
        "zero-project",
        null,
        274,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-dream-keeper-instrumental",
        "Dream keeper (instrumental version)",
        "zero-project",
        null,
        658,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-dreaming-of-you",
        "Dreaming of you",
        "zero-project",
        null,
        201,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-dreamland", "Dreamland", "zero-project", null, 6506, "2016-07-19", "aac"],
      [
        "zero-project-eastern-illusion",
        "Eastern illusion",
        "zero-project",
        null,
        505,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-echoes-instrumental",
        "Echoes (instrumental version)",
        "zero-project",
        null,
        410,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-eden", "Eden", "zero-project", null, 492, "2016-07-19", "aac"],
      ["zero-project-epilogue", "Epilogue", "zero-project", null, 466, "2016-07-19", "aac"],
      ["zero-project-escape", "Escape", "zero-project", null, 1058, "2016-07-19", "aac"],
      [
        "zero-project-ethereal-interlude",
        "Ethereal interlude",
        "zero-project",
        null,
        567,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-fallen-angels", "Fallen angels", "zero-project", null, 690, "2016-07-19", "aac"],
      [
        "zero-project-for-the-love-of-the-wood-elf-princess",
        "For the love of the Wood Elf Princess",
        "zero-project",
        null,
        320,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-gothic", "Gothic", "zero-project", null, 439, "2016-07-19", "aac"],
      [
        "zero-project-ilotana-instrumental",
        "Ilotana (instrumental version)",
        "zero-project",
        null,
        475,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-in-the-beginning-instrumental",
        "In the beginning (instrumental version)",
        "zero-project",
        null,
        372,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-infinity", "Infinity", "zero-project", null, 428, "2016-07-19", "aac"],
      [
        "zero-project-into-the-darkness",
        "Into the darkness",
        "zero-project",
        null,
        716,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-intro-ambient",
        "Intro (from Ambient symphony)",
        "zero-project",
        null,
        229,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-intro-instrumental",
        "Intro (from e-world - instrumental version)",
        "zero-project",
        null,
        295,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-ionas-wild-time-instrumental",
        "Ionas - Wild time (instrumental version)",
        "zero-project",
        null,
        236,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-killing-earth", "Killing earth", "zero-project", null, 441, "2016-07-19", "aac"],
      [
        "zero-project-labyrinth-ambient",
        "Labyrinth (ambient instrumental version)",
        "zero-project",
        null,
        949,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-labyrinth-instrumental",
        "Labyrinth (instrumental version)",
        "zero-project",
        null,
        407,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-lux-aeterna", "Lux aeterna", "zero-project", null, 388, "2016-07-19", "aac"],
      [
        "zero-project-memories-of-the-moon",
        "Memories of the moon",
        "zero-project",
        null,
        603,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-millennium-sunset",
        "Millennium sunset",
        "zero-project",
        null,
        131,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-mirror-of-souls-instrumental",
        "Mirror of souls (instrumental version)",
        "zero-project",
        null,
        298,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-missing", "Missing", "zero-project", null, 303, "2016-07-19", "aac"],
      ["zero-project-moon-waltz", "Moon waltz", "zero-project", null, 230, "2016-07-19", "aac"],
      ["zero-project-moonlight-1", "Moonlight No 1", "zero-project", null, 788, "2016-07-19", "aac"],
      [
        "zero-project-moonlight-requiem",
        "Moonlight requiem",
        "zero-project",
        null,
        833,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-neverending-dream",
        "Neverending dream",
        "zero-project",
        null,
        1414,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-nocturne", "Nocturne", "zero-project", null, 422, "2016-07-19", "aac"],
      ["zero-project-oasis", "Oasis", "zero-project", null, 554, "2016-07-19", "aac"],
      [
        "zero-project-once-upon-a-time",
        "Once upon a time",
        "zero-project",
        null,
        235,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-promises", "Promises", "zero-project", null, 5558, "2016-07-19", "aac"],
      ["zero-project-prophecy", "Prophecy", "zero-project", null, 496, "2016-07-19", "aac"],
      ["zero-project-romance", "Romance", "zero-project", null, 1006, "2016-07-19", "aac"],
      [
        "zero-project-santorini-chillout",
        "Santorini (Chillout version)",
        "zero-project",
        null,
        532,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-sarabande-george-frideric-handel",
        "Sarabande (George Frideric Handel)",
        "zero-project",
        null,
        8592,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-silence-instrumental",
        "Silence (instrumental version)",
        "zero-project",
        null,
        402,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-silent-dreams", "Silent dreams", "zero-project", null, 849, "2016-07-19", "aac"],
      [
        "zero-project-still-breathing",
        "Still breathing",
        "zero-project",
        null,
        300,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-sunrise-over-the-misty-mountains",
        "Sunrise over the misty mountains",
        "zero-project",
        null,
        255,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-call-of-the-desert",
        "The call of the desert",
        "zero-project",
        null,
        555,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-crusaders-return",
        "The crusader's return",
        "zero-project",
        null,
        181,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-the-dark-ages", "The dark ages", "zero-project", null, 373, "2016-07-19", "aac"],
      [
        "zero-project-the-darkest-hour",
        "The darkest hour",
        "zero-project",
        null,
        242,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-great-spirit-instrumental",
        "The Great Spirit (instrumental version)",
        "zero-project",
        null,
        620,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-journey-instrumental",
        "The journey (instrumental version)",
        "zero-project",
        null,
        830,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-little-demons-lullaby",
        "The little demon's lullaby",
        "zero-project",
        null,
        702,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-lower-dungeons",
        "The lower dungeons",
        "zero-project",
        null,
        450,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-the-passage", "The passage", "zero-project", null, 380, "2016-07-19", "aac"],
      [
        "zero-project-the-past-ages-of-glory",
        "The past ages of glory",
        "zero-project",
        null,
        871,
        "2016-07-19",
        "aac"
      ],
      ["zero-project-the-rain-song", "The rain song", "zero-project", null, 336, "2016-07-19", "aac"],
      [
        "zero-project-the-rain-song-ii-piano",
        "The rain song II (Pure piano version)",
        "zero-project",
        null,
        1383,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-rain-song-piano",
        "The rain song (Pure piano version)",
        "zero-project",
        null,
        421,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-secret-book-of-dreams",
        "The secret book of dreams",
        "zero-project",
        null,
        318,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-the-wind-of-oblivion",
        "The wind of oblivion",
        "zero-project",
        null,
        495,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-through-the-looking-glass",
        "Through the looking glass",
        "zero-project",
        null,
        350,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-through-the-looking-glass-trance",
        "Through the looking glass (Trance version)",
        "zero-project",
        null,
        308,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-touch-of-serenity",
        "Touch of serenity",
        "zero-project",
        null,
        1642,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-twilight-poem",
        "Twilight poem",
        "zero-project",
        null,
        1080,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-under-the-same-moon",
        "Under the same moon",
        "zero-project",
        null,
        459,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-warriors-honor",
        "Warrior's honor",
        "zero-project",
        null,
        161,
        "2016-07-19",
        "aac"
      ],
      [
        "zero-project-winter-princess",
        "Winter princess",
        "zero-project",
        null,
        242,
        "2016-07-19",
        "aac"
      ]
    ],
    refused: [
      "stellardrone-a-moment-of-stillness",
      "stellardrone-airglow",
      "stellardrone-an-ocean-of-galaxies",
      "stellardrone-approaching-the-heliopause",
      "stellardrone-ascent",
      "stellardrone-aurora",
      "stellardrone-between-the-rings",
      "stellardrone-billions-and-billions",
      "stellardrone-blinking-star",
      "stellardrone-breathe-in-the-light",
      "stellardrone-cepheid",
      "stellardrone-comet-halley",
      "stellardrone-cosmic-prison",
      "stellardrone-cosmic-sunrise",
      "stellardrone-crystal-spheres",
      "stellardrone-dreamscape",
      "stellardrone-dust-of-the-stars",
      "stellardrone-eclipse-on-the-moon",
      "stellardrone-endeavour",
      "stellardrone-eternity",
      "stellardrone-eternity-reprise",
      "stellardrone-ethereal",
      "stellardrone-fermi-paradox",
      "stellardrone-galaxies",
      "stellardrone-glittering",
      "stellardrone-gravitation",
      "stellardrone-i-dont-belong-here",
      "stellardrone-in-time",
      "stellardrone-infinite-void",
      "stellardrone-introspace",
      "stellardrone-its-over",
      "stellardrone-journey-to-the-sun",
      "stellardrone-last-day-on-earth",
      "stellardrone-light-years",
      "stellardrone-lights-in-the-sky",
      "stellardrone-limbo",
      "stellardrone-maia-nebula",
      "stellardrone-mars-bonus",
      "stellardrone-messier-45",
      "stellardrone-milky-way",
      "stellardrone-millions-of-stars",
      "stellardrone-nightscape",
      "stellardrone-northern-lights",
      "stellardrone-on-a-beam-of-light",
      "stellardrone-open-cluster",
      "stellardrone-outrospace",
      "stellardrone-pale-blue-dot",
      "stellardrone-penumbra",
      "stellardrone-red-giant",
      "stellardrone-rendezvous-with-rama",
      "stellardrone-satellite",
      "stellardrone-so-long",
      "stellardrone-solar-eclipse",
      "stellardrone-stardome",
      "stellardrone-stardust",
      "stellardrone-starscape",
      "stellardrone-the-belt-of-orion",
      "stellardrone-the-divine-cosmos",
      "stellardrone-the-earth-is-blue",
      "stellardrone-the-edge-of-forever",
      "stellardrone-the-night-sky-in-motion",
      "stellardrone-to-the-great-beyond",
      "stellardrone-tranquility",
      "stellardrone-twilight",
      "stellardrone-ultra-deep-field",
      "stellardrone-you-might-as-well"
    ]
  };

  // src/music.ts
  var SNAPSHOT = musicSnapshot_default.tracks;
  var SNAPSHOT_DAY = musicSnapshot_default.day;
  var SNAPSHOT_REFUSED = musicSnapshot_default.refused;
  var BASE = "https://www.eso.org";
  var AGENT = "Raygun/1.0 ( https://github.com/uvxszi/raygun )";
  var ARCHIVE = "ESO Music Archive";
  var LICENCE = "CC BY 4.0";
  var DAY_MS = 24 * 60 * 60 * 1e3;
  var REFRESH_MS = 7 * DAY_MS;
  var RETRY_MS = DAY_MS;
  var PAGES_PER_CALL = 12;
  var PAGES_AT_ONCE = 4;
  var MOST_LIST_PAGES = 20;
  var STORE = "music.v1";
  var fromRow = ([id, title, artist, album, seconds, released, file]) => ({
    id,
    title,
    artist,
    album,
    durationMs: seconds === null ? null : seconds * 1e3,
    released,
    file: file.startsWith("/") ? file : `/public/archives/music/${file}/${id}.${file}`
  });
  var emptyStore = () => ({
    checkedAt: Date.parse(`${SNAPSHOT_DAY}T00:00:00Z`) || 0,
    failedAt: 0,
    added: [],
    gone: [],
    refused: [],
    pending: []
  });
  var stored = null;
  var store = () => {
    if (!stored) {
      let saved = null;
      try {
        saved = raygun.storage.get(STORE);
      } catch {
      }
      stored = { ...emptyStore(), ...saved && typeof saved === "object" ? saved : {} };
    }
    return stored;
  };
  var save = () => {
    try {
      raygun.storage.set(STORE, store());
    } catch {
    }
  };
  var tracks = null;
  var offered = () => {
    if (!tracks) {
      const kept = store();
      const gone = new Set(kept.gone);
      tracks = /* @__PURE__ */ new Map();
      for (const row of SNAPSHOT) {
        if (!gone.has(row[0])) tracks.set(row[0], fromRow(row));
      }
      for (const track of kept.added) {
        if (!gone.has(track.id)) tracks.set(track.id, track);
      }
    }
    return tracks;
  };
  var fetchPage = (path) => fetchText(`${BASE}${path}`, { headers: { "User-Agent": AGENT, Accept: "text/html" } });
  var listAll = async () => {
    const first = await fetchPage("/public/products/music/viewall/");
    const listed = viewAllTracks(first);
    const total = totalOf(first);
    if (listed.length === 0 || total === null) return null;
    const pages = Math.min(MOST_LIST_PAGES, Math.ceil(total / listed.length));
    const rest = await Promise.all(
      Array.from(
        { length: pages - 1 },
        (_, index) => fetchPage(`/public/products/music/viewall/list/${index + 2}/`).then(viewAllTracks)
      )
    );
    const all = /* @__PURE__ */ new Map();
    for (const track of [listed, ...rest].flat()) all.set(track.id, track);
    return all.size >= total ? [...all.values()] : null;
  };
  var readPending = async (kept) => {
    const batch = kept.pending.slice(0, PAGES_PER_CALL);
    for (let at = 0; at < batch.length; at += PAGES_AT_ONCE) {
      const part = batch.slice(at, at + PAGES_AT_ONCE);
      const read = await Promise.allSettled(
        part.map(async ({ id }) => trackPage(await fetchPage(`/public/products/music/${id}/`), id))
      );
      read.forEach((answer, index) => {
        const { id } = part[index];
        if (answer.status === "rejected") {
          raygun.log.warn(`ESO music page ${id} not read:`, String(answer.reason));
          return;
        }
        kept.pending = kept.pending.filter((track2) => track2.id !== id);
        const track = answer.value && trackOf(answer.value);
        if (track) kept.added = [...kept.added.filter((each) => each.id !== id), track];
        else kept.refused = [.../* @__PURE__ */ new Set([...kept.refused, id])];
      });
    }
  };
  var refreshing = null;
  var refresh = async () => {
    const kept = store();
    const now = Date.now();
    if (now - kept.checkedAt >= REFRESH_MS && now - kept.failedAt >= RETRY_MS) {
      try {
        const listed = await listAll();
        if (!listed) throw new Error("the archive's lists couldn't be read through");
        const ids = new Set(listed.map((track) => track.id));
        const known = /* @__PURE__ */ new Set([
          ...SNAPSHOT.map((row) => row[0]),
          ...SNAPSHOT_REFUSED,
          ...kept.added.map((track) => track.id),
          ...kept.refused
        ]);
        kept.gone = [...known].filter((id) => !ids.has(id));
        kept.added = kept.added.filter((track) => ids.has(track.id));
        kept.pending = listed.filter((track) => !known.has(track.id));
        kept.checkedAt = now;
      } catch (error) {
        kept.failedAt = now;
        raygun.log.warn("ESO's Music Archive not read again:", String(error));
      }
    }
    if (kept.pending.length > 0) await readPending(kept);
    save();
    tracks = null;
  };
  var catalogue = async () => {
    const kept = store();
    const due = kept.pending.length > 0 || Date.now() - kept.checkedAt >= REFRESH_MS && Date.now() - kept.failedAt >= RETRY_MS;
    if (due) {
      refreshing ??= refresh().finally(() => {
        refreshing = null;
      });
      await refreshing;
    }
    return [...offered().values()];
  };
  var simple = (text) => (text ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  var wordsOf = (text) => simple(text).split(" ").filter(Boolean);
  var atMost = (limit, fallback) => Math.max(1, Math.min(limit || fallback, 500));
  var newestFirst = (a, b) => (b.released ?? "").localeCompare(a.released ?? "") || a.title.localeCompare(b.title);
  var takingTurns = (list) => {
    const byArtist = /* @__PURE__ */ new Map();
    for (const track of [...list].sort(newestFirst)) {
      const key = simple(track.artist);
      byArtist.set(key, [...byArtist.get(key) ?? [], track]);
    }
    const queues = [...byArtist.values()];
    const turns = [];
    for (let round = 0; turns.length < list.length; round += 1) {
      for (const queue of queues) {
        const track = queue[round];
        if (track) turns.push(track);
      }
    }
    return turns;
  };
  var albumName = (track) => track.album ?? ARCHIVE;
  var toTrack = (track) => ({
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: albumName(track),
    durationMs: track.durationMs,
    source: { kind: "url", url: `${BASE}${track.file}`, headers: {} }
  });
  var searchTracks = (query, all) => {
    const wanted = wordsOf(query);
    if (wanted.length === 0) return [];
    const scored = [];
    for (const track of all) {
      const title = wordsOf(track.title);
      const about = [...title, ...wordsOf(track.artist), ...wordsOf(track.album)];
      if (!wanted.every((word) => about.some((part) => part.startsWith(word)))) continue;
      const inTitle = wanted.filter((word) => title.some((part) => part.startsWith(word))).length;
      const exact = simple(track.title) === simple(query) ? 100 : 0;
      const byArtist = simple(track.artist) === simple(query) ? 50 : 0;
      scored.push({ track, score: exact + byArtist + inTitle * 10 });
    }
    return scored.sort((a, b) => b.score - a.score || newestFirst(a.track, b.track)).map((entry) => entry.track);
  };
  var ARCHIVE_ID = "archive";
  var groupYear = (list) => {
    const years = list.map((track) => Number(track.released?.slice(0, 4))).filter(Boolean);
    return years.length > 0 ? Math.min(...years) : null;
  };
  var groupsOf = (all) => {
    const albums = /* @__PURE__ */ new Map();
    const artists = /* @__PURE__ */ new Map();
    for (const track of all) {
      if (track.album) albums.set(track.album, [...albums.get(track.album) ?? [], track]);
      artists.set(track.artist, [...artists.get(track.artist) ?? [], track]);
    }
    const groups = [];
    for (const [name, list] of albums) {
      const names = new Set(list.map((track) => track.artist));
      const tracksOf = [...list].sort((a, b) => a.title.localeCompare(b.title));
      groups.push({
        id: `album:${name}`,
        tracks: tracksOf,
        album: {
          id: `album:${name}`,
          title: name,
          artist: names.size === 1 ? [...names][0] : "Various artists",
          year: groupYear(list),
          trackCount: list.length,
          kind: names.size === 1 ? "album" : "compilation"
        }
      });
    }
    for (const [name, list] of artists) {
      groups.push({
        id: `artist:${name}`,
        tracks: [...list].sort(newestFirst),
        album: {
          id: `artist:${name}`,
          title: `${name} in the ${ARCHIVE}`,
          artist: name,
          year: groupYear(list),
          trackCount: list.length,
          kind: "compilation"
        }
      });
    }
    groups.push({
      id: ARCHIVE_ID,
      tracks: takingTurns(all),
      album: {
        id: ARCHIVE_ID,
        title: ARCHIVE,
        artist: "Various artists",
        year: groupYear(all),
        trackCount: all.length,
        kind: "compilation"
      }
    });
    return groups;
  };
  var metadata = defineProvider({
    kind: "music.metadata",
    id: "music",
    name: ARCHIVE,
    async search({ query, limit }) {
      const found = searchTracks(query, await catalogue());
      return { tracks: found.slice(0, atMost(limit, 20)).map(toTrack) };
    },
    async searchArtists({ query, limit }) {
      const wanted = wordsOf(query);
      if (wanted.length === 0) return { artists: [] };
      const names = /* @__PURE__ */ new Map();
      for (const track of await catalogue()) names.set(simple(track.artist), track.artist);
      const artists = [...names.values()].filter((name) => {
        const words = wordsOf(name);
        return wanted.every((word) => words.some((part) => part.startsWith(word)));
      }).map((name) => ({ id: name, name }));
      return { artists: artists.slice(0, atMost(limit, 20)) };
    },
    async searchAlbums({ query, limit }) {
      const wanted = wordsOf(query);
      if (wanted.length === 0) return { albums: [] };
      const albums = groupsOf(await catalogue()).filter(({ album }) => {
        const words = wordsOf(`${album.title} ${album.artist ?? ""}`);
        return wanted.every((word) => words.some((part) => part.startsWith(word)));
      }).map(({ album }) => album);
      return { albums: albums.slice(0, atMost(limit, 20)) };
    },
    async album({ id }) {
      const group = groupsOf(await catalogue()).find((each) => each.id === id);
      if (!group) throw new Error(`The ${ARCHIVE} no longer has this album`);
      return { album: group.album, tracks: group.tracks.map(toTrack) };
    },
    async artistReleases({ query, limit }) {
      const wanted = simple(query);
      if (!wanted) return { releases: [] };
      const releases = groupsOf(await catalogue()).filter(
        ({ id, tracks: list }) => id !== ARCHIVE_ID && list.some((track) => simple(track.artist) === wanted)
      ).map(({ album }) => album).sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
      return { releases: releases.slice(0, atMost(limit, 50)) };
    }
  });
  var CREDIT = `ESO and its artists, ${LICENCE}`;
  var SOUNDS = /* @__PURE__ */ new Set([
    "ambient",
    "electronic",
    "electronica",
    "space",
    "space music",
    "soundtrack",
    "score",
    "instrumental",
    "new age",
    "downtempo",
    "cinematic",
    "chill",
    "focus",
    "sleep",
    "calm",
    "relax",
    "study"
  ]);
  var charts = defineProvider({
    kind: "music.charts",
    id: "charts",
    name: ARCHIVE,
    async charts() {
      const list = [
        {
          id: "archive",
          name: ARCHIVE,
          description: `Space-inspired music, ${CREDIT}`,
          group: "top"
        },
        {
          id: "newest",
          name: `${ARCHIVE}: newest`,
          description: `Latest additions, ${CREDIT}`,
          group: "new"
        }
      ];
      return { charts: list };
    },
    async chart({ id, limit }) {
      const all = await catalogue();
      const count = atMost(limit, 100);
      if (id === "newest") return { tracks: [...all].sort(newestFirst).slice(0, count).map(toTrack) };
      if (id === "archive") {
        return { tracks: takingTurns(all).slice(0, count).map(toTrack) };
      }
      throw new Error(`The ${ARCHIVE} has no such chart`);
    },
    async tagSongs({ tag, aliases, limit }) {
      const asked = [tag, ...aliases].map((name) => simple(name));
      if (!asked.some((name) => SOUNDS.has(name))) return { tracks: [] };
      const all = await catalogue();
      return {
        tracks: takingTurns(all).slice(0, atMost(limit, 30)).map(toTrack),
        name: `${tag} from the ${ARCHIVE}`
      };
    }
  });
  var streams = defineProvider({
    kind: "music.stream",
    id: "stream",
    name: ARCHIVE,
    async candidates({ title, artist, limit }) {
      const wanted = simple(title.replace(/\([^)]*\)|\[[^\]]*\]/g, " "));
      const by = simple(artist);
      if (!wanted || !by) return { candidates: [] };
      const found = (await catalogue()).filter(
        (track) => simple(track.title.replace(/\([^)]*\)/g, " ")) === wanted && (simple(track.artist).includes(by) || by.includes(simple(track.artist)))
      );
      return {
        candidates: found.slice(0, Math.max(1, limit)).map((track) => ({
          id: track.id,
          title: track.title,
          artist: track.artist,
          durationMs: track.durationMs,
          quality: track.file.split(".").pop().toUpperCase(),
          source: { kind: "url", url: `${BASE}${track.file}`, headers: {} }
        }))
      };
    }
  });
  var registerMusic = () => {
    registerProvider(metadata);
    registerProvider(charts);
    registerProvider(streams);
  };

  // src/pages.ts
  var ID2 = /^[A-Za-z0-9_-]+$/;
  var decode2 = (text) => text.replace(
    /&#x([0-9a-f]+);/gi,
    (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16))
  ).replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  var lines2 = (html) => decode2(
    html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h\d)>/gi, "\n").replace(/<[^>]*>/g, "")
  ).split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  var videoId = (address) => /^\/public\/videos\/([^/?#]+)\/$/.exec(address ?? "")?.[1] ?? null;
  var thumbnails = (html, base) => {
    const seen = /* @__PURE__ */ new Set();
    return raygun.html.select(html, "a[data-url]").flatMap((link) => {
      const id = videoId(link.attr("data-url"));
      const title = decode2(link.attr("data-title") ?? "").replace(/\s+/g, " ").trim();
      if (!id || !ID2.test(id) || !title || seen.has(id)) return [];
      seen.add(id);
      const picture = link.select("img")[0]?.attr("src") ?? "";
      return [{ id, title, coverUrl: picture ? resolveUrl(base, picture) : null }];
    });
  };
  var tableRows = (html, base) => {
    const seen = /* @__PURE__ */ new Set();
    return raygun.html.select(html, "td.imagerow a[href]").flatMap((link) => {
      const id = videoId(link.attr("href"));
      const picture = link.select("img")[0];
      const title = decode2(picture?.attr("alt") ?? "").replace(/\s+/g, " ").trim();
      if (!id || !ID2.test(id) || !title || seen.has(id)) return [];
      seen.add(id);
      const src = picture?.attr("src") ?? "";
      return [{ id, title, coverUrl: src ? resolveUrl(base, src) : null }];
    });
  };
  var hasPageAfter = (html, page) => new RegExp(`/(?:list|page)/${page + 1}/`).test(html);
  var videoPage = (html, base, id) => {
    const title = decode2(raygun.html.select(html, "h1")[0]?.text ?? "").replace(/\s+/g, " ").trim();
    if (!title || /^not found$/i.test(title)) return null;
    const start = html.indexOf("</h1>");
    const creditAt = html.indexOf('<div class="credit">');
    const between = creditAt > start ? html.slice(start, creditAt) : "";
    const description = raygun.html.select(between, "p").map((paragraph) => decode2(paragraph.text).replace(/\s+/g, " ").trim()).filter(
      (text, index, all) => text && !/^(?:learn more about\b|members of the media\b|more information\b)/i.test(text) && all.indexOf(text) === index
    ).join("\n\n");
    const credit = lines2(raygun.html.select(html, "div.credit")[0]?.inner ?? "");
    const facts = {};
    for (const row of raygun.html.select(html, "tr")) {
      const cells = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>\s*<td[^>]*>([\s\S]*?)<\/td>/i.exec(row.inner);
      if (!cells) continue;
      const name = lines2(cells[1] ?? "").join(" ").replace(/:$/, "");
      if (name) facts[name] = lines2(cells[2] ?? "").join(" ");
    }
    const files = raygun.html.select(html, "span.archive_dl_text a[href]").flatMap((link) => {
      const url = resolveUrl(base, link.attr("href") ?? "");
      const folder = /\/videos\/([a-z0-9_]+)\/[^/]+$/i.exec(url)?.[1];
      return folder ? [{ url, folder, name: decode2(link.text).replace(/\s+/g, " ").trim() }] : [];
    });
    const subtitles = files.flatMap((file) => {
      const name = file.url.split("/").pop() ?? "";
      if (file.folder !== "srt" || !name.startsWith(id) || !/\.srt$/i.test(name)) return [];
      const lang = name.slice(id.length, -".srt".length).replace(/^[-_.]/, "");
      return lang ? [{ url: file.url, lang }] : [];
    });
    const og = /<meta\s+property="og:image(?::secure_url)?"\s+content="(https?:\/\/[^"]+)"/i.exec(
      html
    )?.[1];
    const picture = og ? og.replace(/^http:\/\//i, "https://") : null;
    return { title, description, credit, facts, files, subtitles, picture };
  };

  // src/index.ts
  var AGENT2 = "Raygun/1.0 ( https://github.com/uvxszi/raygun )";
  var categories = (options) => ({
    kind: "select",
    key: "category",
    label: "Category",
    options: [
      { value: "all", label: "All videos" },
      ...options.map(([value, label]) => ({ value, label }))
    ],
    default: "all"
  });
  var ESO = {
    id: "eso",
    name: "ESO",
    base: "https://www.eso.org",
    paging: "list",
    viewAll: tableRows,
    categories: categories([
      ["esocast", "ESOcast"],
      ["chasingstarlight", "Chasing Starlight"],
      ["vnr", "Video News Releases"],
      ["featuremovies", "Feature Movies"],
      ["fulldome", "Fulldome"],
      ["galaxies", "Galaxies"],
      ["galaxyclusters", "Galaxy Clusters"],
      ["nebulae", "Nebulae"],
      ["stars", "Stars"],
      ["starclusters", "Star Clusters"],
      ["exoplanets", "Exoplanets"],
      ["solarsystem", "Solar System"],
      ["blackholes", "Quasars and Black Holes"],
      ["cosmology", "Cosmology"],
      ["paranal", "Paranal"],
      ["lasilla", "La Silla"],
      ["alma", "ALMA"],
      ["apex", "APEX"],
      ["elt", "ELT"],
      ["abouteso", "About ESO"],
      ["events", "Events"],
      ["premises", "Premises"]
    ])
  };
  var NOIRLAB = {
    id: "noirlab",
    name: "NOIRLab",
    base: "https://noirlab.edu",
    paging: "page",
    viewAll: thumbnails,
    categories: categories([
      ["features", "Feature Films"],
      ["video-news-release", "Video News Release"],
      ["cosmoviews", "Cosmoviews"],
      ["fulldome", "Fulldome"],
      ["galaxies", "Galaxies"],
      ["galaxyclusters", "Galaxy Clusters"],
      ["nebulae", "Nebulae"],
      ["stars", "Stars"],
      ["starclusters", "Star Clusters"],
      ["exoplanets", "Exoplanets"],
      ["solarsystem", "Solar System"],
      ["blackholes", "Quasars and Black Holes"],
      ["cosmology", "Cosmology"],
      ["illustrations", "Illustrations"],
      ["gemini", "Gemini Observatory"],
      ["kpno", "Kitt Peak National Observatory"],
      ["ctio", "Cerro Tololo"],
      ["rubin", "Vera C. Rubin Observatory"],
      ["sos", "Science on a Sphere"],
      ["virtual-reality", "Virtual Reality"],
      ["peopleandevents", "People and Events"]
    ])
  };
  var FORMATS = [
    { folder: "ultra_hd", height: 2160, label: "4K" },
    { folder: "qhd_1440p25_screen", height: 1440, label: "1440p" },
    { folder: "hd_1080p25_screen", height: 1080, label: "1080p" },
    { folder: "hd_1080_screen", height: 1080, label: "1080p" },
    { folder: "dome_preview", height: 1024, label: "Fulldome preview" },
    { folder: "hd_and_apple", height: 720, label: "720p" },
    { folder: "large_qt", height: 405, label: "405p", quickTime: true },
    { folder: "medium_podcast", height: 360, label: "360p" },
    { folder: "small_qt", height: 180, label: "180p", quickTime: true }
  ];
  var OTHER_LICENCE2 = /©|\(c\)\s*(?:19|20)\d\d|all rights reserved|\bcopyright(?:ed)?\b|\bpermission\b|non-?commercial|no-?derivatives?|\bCC[\s-]*BY[\s-]*(?:NC|ND)\b|creativecommons\.org\/licenses\/by-n[cd]|not (?:be )?(?:used|reproduced|released under)/i;
  var LANGUAGES = {
    ar: "Arabic",
    cs: "Czech",
    da: "Danish",
    de: "German",
    el: "Greek",
    en: "English",
    es: "Spanish",
    fi: "Finnish",
    fr: "French",
    it: "Italian",
    ja: "Japanese",
    ko: "Korean",
    nl: "Dutch",
    pl: "Polish",
    pt: "Portuguese",
    ru: "Russian",
    sv: "Swedish",
    tr: "Turkish",
    zh: "Chinese"
  };
  var remember = (map, key, value, most) => {
    map.delete(key);
    map.set(key, value);
    if (map.size > most) map.delete(map.keys().next().value);
  };
  var lists = /* @__PURE__ */ new Map();
  var videos = /* @__PURE__ */ new Map();
  var refusals = /* @__PURE__ */ new Map();
  var refusedOn = (site) => {
    let refused = refusals.get(site.id);
    if (!refused) {
      let saved = null;
      try {
        saved = raygun.storage.get(`refused.${site.id}`);
      } catch {
      }
      refused = new Set(Array.isArray(saved) ? saved : []);
      refusals.set(site.id, refused);
    }
    return refused;
  };
  var refuse = (site, id) => {
    const refused = refusedOn(site);
    if (refused.has(id)) return;
    refused.add(id);
    try {
      raygun.storage.set(`refused.${site.id}`, [...refused].slice(-500));
    } catch {
    }
  };
  var fetchPage2 = (url) => fetchText(url, { headers: { "User-Agent": AGENT2, Accept: "text/html" } });
  var listUrl = (site, path, page, search = "") => `${site.base}/public/videos/${path}${page > 1 ? `${site.paging}/${page}/` : ""}${search}`;
  var listPage = async (site, url, page, read) => {
    let listed = lists.get(url);
    if (!listed) {
      const html = await fetchPage2(url);
      const found = read(html, site.base);
      listed = {
        items: found.map((video) => ({ id: video.id, title: video.title, coverUrl: video.coverUrl })),
        hasNextPage: found.length > 0 && hasPageAfter(html, page)
      };
      remember(lists, url, listed, 40);
    }
    const refused = refusedOn(site);
    return { ...listed, items: listed.items.filter((item) => !refused.has(item.id)) };
  };
  var videoOf = async (site, id) => {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`${site.name} has no video ${id}`);
    const key = `${site.id}:${id}`;
    let video = videos.get(key);
    if (!video) {
      const url = `${site.base}/public/videos/${id}/`;
      const response = await raygun.http.fetch(url, {
        headers: { "User-Agent": AGENT2, Accept: "text/html" }
      });
      if (response.status === 404) throw new Error(`This video is no longer on ${site.name}'s site`);
      if (!response.ok) throw new Error(`${site.name}'s site answered HTTP ${response.status}`);
      const read = videoPage(await response.text(), site.base, id);
      if (!read) throw new Error(`${site.name}'s page for this video couldn't be read`);
      video = read;
    }
    remember(videos, key, video, 60);
    if (OTHER_LICENCE2.test([video.description, ...video.credit].join("\n"))) {
      refuse(site, id);
      throw new Error(
        `${site.name} names a licence other than CC BY for part of this video, so Raygun doesn't offer it`
      );
    }
    return video;
  };
  var playable = (video) => {
    const known = video.files.flatMap((file) => {
      const format = FORMATS.find((candidate) => candidate.folder === file.folder);
      if (!format || !/\.(?:mp4|m4v|mov)$/i.test(file.url)) return [];
      return [{ ...file, height: format.height, label: format.label, quickTime: format.quickTime }];
    });
    const modern = known.filter((file) => !file.quickTime);
    return (modern.length > 0 ? modern : known).sort((a, b) => b.height - a.height);
  };
  var clockOf = (duration) => {
    const part = (unit) => Number(new RegExp(`(\\d+)\\s*${unit}\\b`).exec(duration ?? "")?.[1] ?? 0);
    const [hours, minutes, seconds] = [part("h"), part("m"), part("s")];
    if (hours + minutes + seconds === 0) return "";
    const rest = String(seconds).padStart(2, "0");
    return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
  };
  var MONTHS2 = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  var releasedAt = (date) => {
    const text = (date ?? "").toLowerCase();
    const dayFirst = /(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})/.exec(text);
    const monthFirst = /([a-z]+)\.?\s+(\d{1,2}),\s*(\d{4})/.exec(text);
    const [day, month, year] = dayFirst ? [dayFirst[1], dayFirst[2], dayFirst[3]] : monthFirst ? [monthFirst[2], monthFirst[1], monthFirst[3]] : [];
    const index = MONTHS2.indexOf((month ?? "").slice(0, 3));
    if (!day || !year || index < 0) return null;
    const clock = /(\d{1,2})(?::(\d{2}))?\s*(a\.m\.|p\.m\.)?\s*$/.exec(text.split(",").pop() ?? "");
    let hours = Number(clock?.[1] ?? 0);
    if (clock?.[3] === "p.m." && hours < 12) hours += 12;
    if (clock?.[3] === "a.m." && hours === 12) hours = 0;
    const minutes = Number(clock?.[2] ?? 0);
    return Date.UTC(Number(year), index, Number(day), clock ? hours : 0, minutes);
  };
  var descriptionOf = (site, video) => {
    const facts = [
      video.facts["Release date"] ? `Released ${video.facts["Release date"]}` : "",
      clockOf(video.facts.Duration)
    ].filter(Boolean);
    const music = video.credit.some((line) => /\bmusic\s*:/i.test(line));
    return [
      video.description,
      facts.join(" · "),
      `Credit: ${video.credit.join("; ") || site.name}`,
      `Licence: CC BY 4.0 (${site.base}/public/copyright/).${music ? ` The music isn't part of that licence: ${site.name} lets it be used only in its own videos, which play here as it published them.` : ""}`
    ].filter(Boolean).join("\n\n");
  };
  var videosOf = async (site, id) => {
    const video = await videoOf(site, id);
    const subtitles = video.subtitles.map(({ url, lang }) => ({
      url,
      lang,
      label: LANGUAGES[lang.toLowerCase()] ?? lang
    }));
    const files = playable(video);
    if (files.length === 0) throw new Error(`${site.name} has no file of this video Raygun can play`);
    return files.map((file) => ({
      url: file.url,
      label: file.label,
      quality: file.height,
      subtitles
    }));
  };
  var providerOf = (site) => defineProvider({
    kind: "video.source",
    id: site.id,
    name: site.name,
    // The site's own order: its newest and featured videos first.
    popular: ({ page }) => listPage(site, listUrl(site, "", page), page, thumbnails),
    latest: ({ page }) => listPage(site, listUrl(site, "viewall/", page, "?sort=-release_date"), page, site.viewAll),
    search({ query, page, filters }) {
      const category = selectValue(filters, site.categories);
      const words = query.trim();
      const path = category === "all" ? "" : `archive/category/${category}/`;
      const search = words ? `?search=${encodeURIComponent(words)}` : "";
      return listPage(site, listUrl(site, path, page, search), page, thumbnails);
    },
    filters: async () => [site.categories],
    async details({ id }) {
      const video = await videoOf(site, id);
      const released = releasedAt(video.facts["Release date"]);
      return {
        id,
        title: video.title,
        coverUrl: video.picture,
        description: descriptionOf(site, video),
        type: "other",
        year: released === null ? null : new Date(released).getUTCFullYear(),
        status: "completed",
        url: `${site.base}/public/videos/${encodeURIComponent(id)}/`
      };
    },
    async episodes({ id }) {
      const video = await videoOf(site, id);
      if (playable(video).length === 0) {
        throw new Error(`${site.name} has no file of this video Raygun can play`);
      }
      return {
        episodes: [{ id, name: "Video", dateUpload: releasedAt(video.facts["Release date"]) }]
      };
    },
    // One server, resolved at once: the site serves every file itself.
    servers: async ({ episodeId }) => ({
      servers: [{ id: episodeId, name: site.name, videos: await videosOf(site, episodeId) }]
    }),
    videos: async ({ serverId }) => ({ videos: await videosOf(site, serverId) })
  });
  registerProvider(providerOf(ESO));
  registerProvider(providerOf(NOIRLAB));
  registerMusic();
})();
