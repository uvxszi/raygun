// dev.raygun.open-beelden 1.0.1. Built by raygun-ext from src/index.ts; do not edit.
"use strict";
(() => {
  // ../../packages/sdk/src/index.ts
  var defineProvider = (provider) => provider;
  var registerProvider = (provider) => {
    raygun.providers.register(provider);
  };
  var selectValue = (values, filter) => {
    const chosen = values?.[filter.key];
    const known = (value) => typeof value === "string" && filter.options.some((option) => option.value === value);
    if (known(chosen)) return chosen;
    if (known(filter.default)) return filter.default;
    return filter.options[0]?.value ?? "";
  };

  // src/records.ts
  var BASE = "https://www.openbeelden.nl";
  var decode = (text) => text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(
    /&#x([0-9a-f]+);/gi,
    (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16))
  ).replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  var tidy = (text) => text.replace(/\s+/g, " ").trim();
  var textOf = (html) => decode(
    html.replace(/<video[\s\S]*?<\/video>/gi, "").replace(/<div id="clientcaps">[\s\S]*?<\/div>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h\d)>/gi, "\n").replace(/<[^>]*>/g, "")
  ).split("\n").map(tidy).filter(Boolean).join("\n\n");
  var absolute = (address) => /^https?:\/\//i.test(address) ? address.replace(/^http:\/\//i, "https://") : `${BASE}${address.startsWith("/") ? "" : "/"}${address}`;
  var durationOf = (text) => {
    const found = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(
      tidy(text ?? "")
    );
    if (!found) return null;
    const [, days, hours, minutes, seconds] = found;
    const total = Number(days ?? 0) * 86400 + Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0);
    return total > 0 ? Math.round(total * 1e3) : null;
  };
  var licenceOf = (address) => {
    const url = (address ?? "").trim().toLowerCase();
    if (!/^https?:\/\/(?:www\.)?creativecommons\.org\//.test(url)) return null;
    if (/\/publicdomain\/zero\//.test(url)) return { name: "CC0 1.0", publicDomain: false };
    if (/\/publicdomain\/mark\//.test(url)) return { name: "Public Domain Mark", publicDomain: true };
    const found = /\/licenses\/(by|by-sa)\/(\d+(?:\.\d+)?)\/?([a-z-]+)?\/?/.exec(url);
    if (!found) return null;
    const port = found[3] && !/^(?:deed|legalcode)/.test(found[3]) ? ` ${found[3].toUpperCase()}` : "";
    return { name: `CC ${found[1].toUpperCase()} ${found[2]}${port}`, publicDomain: false };
  };
  var yearOf = (date) => {
    const found = /^(\d{4})/.exec(date ?? "");
    return found ? Number(found[1]) : null;
  };
  var markedUpTo = (now = Date.now()) => new Date(now).getUTCFullYear() - 96;
  var refusal = (item, now = Date.now()) => {
    const licence = licenceOf(item.licence);
    if (!licence) return "its licence allows only non-commercial use or no changes";
    if (licence.publicDomain) {
      const year = yearOf(item.date);
      if (year === null || year > markedUpTo(now)) {
        return "it is marked public domain by Dutch law but was published too recently to be public domain in the United States";
      }
    }
    if (!item.video) return "it isn't a video";
    if (item.files.length === 0) return "it has no MP4 or WebM file";
    return null;
  };
  var FORMAT_ORDER = ["hd", "sd", "mobile-sd"];
  var TRANSCODES = new Set(FORMAT_ORDER);
  var ordered = (files) => {
    const seen = /* @__PURE__ */ new Set();
    return files.filter((file) => !seen.has(file.url) && seen.add(file.url)).sort((a, b) => {
      const container = (file) => file.container === "mp4" ? 0 : 1;
      const format = (file) => {
        const at = FORMAT_ORDER.indexOf(file.format);
        return at < 0 ? FORMAT_ORDER.length : at;
      };
      return container(a) - container(b) || (b.height ?? 0) - (a.height ?? 0) || format(a) - format(b);
    });
  };
  var containerOf = (url) => /\.mp4(?:$|\?)/i.test(url) ? "mp4" : /\.webm(?:$|\?)/i.test(url) ? "webm" : null;
  var fields = (record, name) => [
    ...record.matchAll(
      new RegExp(
        `<oi:${name}(?:\\s+[^>]*?)?(?:xml:lang="([^"]*)")?[^>]*>([\\s\\S]*?)</oi:${name}>`,
        "g"
      )
    )
    // Some titles are escaped twice (`&amp;quot;`).
  ].map((match) => ({ lang: match[1] ?? null, value: tidy(decode(decode(match[2] ?? ""))) }));
  var pick = (record, name) => {
    const all = fields(record, name).filter((field) => field.value);
    return all.find((field) => field.lang === "en")?.value ?? all.find((field) => field.lang === "nl")?.value ?? all[0]?.value ?? null;
  };
  var pickAll = (record, name) => {
    const all = fields(record, name).filter((field) => field.value);
    const english = all.filter((field) => field.lang === "en");
    const dutch = all.filter((field) => field.lang === "nl");
    const chosen = english.length > 0 ? english : dutch.length > 0 ? dutch : all;
    return [...new Set(chosen.map((field) => field.value))];
  };
  var oaiItem = (record) => {
    const id = /<identifier>oai:openimages\.eu:(\d+)<\/identifier>/.exec(record)?.[1];
    if (!id) return null;
    const files = [];
    let thumbnail = null;
    for (const match of record.matchAll(
      /<oi:medium(?:\s+format="([^"]*)")?[^>]*>([^<]*)<\/oi:medium>/g
    )) {
      const format = (match[1] ?? "").toLowerCase();
      const url = tidy(decode(match[2] ?? ""));
      if (!url) continue;
      if (format === "thumbnail") {
        thumbnail ??= absolute(url);
        continue;
      }
      const container = containerOf(url);
      if (!container || !TRANSCODES.has(format)) continue;
      files.push({ url: absolute(url), container, format, height: null });
    }
    const creator = pick(record, "creator");
    const attribution = pick(record, "attributionName");
    return {
      id,
      title: pick(record, "title") ?? `Open Beelden ${id}`,
      creator,
      attribution: attribution && attribution !== creator ? attribution : null,
      date: pick(record, "date"),
      licence: pick(record, "license"),
      description: pick(record, "description") ?? "",
      abstract: pick(record, "abstract") ?? "",
      contributors: pickAll(record, "contributor"),
      places: pickAll(record, "spatial"),
      durationMs: durationOf(pick(record, "extent")),
      video: /moving\s*image|video/i.test(pick(record, "type") ?? ""),
      files: ordered(files),
      thumbnail
    };
  };
  var oaiError = (xml) => {
    const found = /<error\s+code="([^"]*)"[^>]*>([\s\S]*?)<\/error>/.exec(xml);
    return found ? { code: found[1], text: tidy(decode(found[2])) } : null;
  };
  var oaiPage = (xml) => {
    const items2 = xml.split("<record>").slice(1).map((part) => oaiItem(part.split("</record>")[0] ?? "")).filter((item) => item !== null);
    const token = /<resumptionToken([^>]*)>([^<]*)<\/resumptionToken>/.exec(xml);
    const total = token ? Number(/completeListSize="(\d+)"/.exec(token[1] ?? "")?.[1] ?? NaN) : NaN;
    const cursor = token ? Number(/cursor="(\d+)"/.exec(token[1] ?? "")?.[1] ?? 0) : 0;
    const next = Number(/!(\d+)\s*$/.exec(token?.[2] ?? "")?.[1] ?? NaN);
    return {
      items: items2,
      total: Number.isFinite(total) ? total : null,
      cursor,
      next: Number.isFinite(next) ? next : null,
      more: !!token && tidy(token[2] ?? "") !== "" && (Number.isFinite(total) ? cursor + items2.length < total : true)
    };
  };
  var atomItems = (xml) => xml.split("<entry").slice(1).flatMap((part) => {
    const entry = part.split("</entry>")[0] ?? "";
    const ref = /<id>[^<]*\/mmbase\/nr\/([a-z]+)\/(\d+)<\/id>/.exec(entry);
    if (!ref) return [];
    const files = [];
    const enclosure = /<link\s+rel="enclosure"[^>]*?href="([^"]+)"[^>]*\/>\s*(?:<format[^>]*>([\s\S]*?)<\/format>)?/g;
    for (const match of entry.matchAll(enclosure)) {
      const url = decode(match[1]);
      const container = containerOf(url);
      if (!container || /<video_codec>\s*unknown\s*</i.test(match[2] ?? "")) continue;
      const height = Number(/<height>(\d+)<\/height>/.exec(match[2] ?? "")?.[1] ?? NaN);
      files.push({
        url: absolute(url),
        container,
        format: "",
        height: Number.isFinite(height) && height > 0 ? height : null
      });
    }
    const text = (name) => decode(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(entry)?.[1] ?? "");
    const content = text("content");
    const poster = /poster="([^"]+)"/.exec(content)?.[1];
    const seconds = Number(/oip_ea_duration_([\d.]+)/.exec(content)?.[1] ?? NaN);
    const author = /<author>\s*<name>([\s\S]*?)<\/name>/.exec(entry)?.[1];
    return [
      {
        id: ref[2],
        title: tidy(text("title")) || `Open Beelden ${ref[2]}`,
        creator: author ? tidy(decode(author)) : null,
        attribution: null,
        date: /<published>(\d{4}-\d{2}-\d{2})/.exec(entry)?.[1] ?? null,
        licence: /<link[^>]*?href="([^"]+)"[^>]*?rel="license"/.exec(entry)?.[1] ?? /<link[^>]*?rel="license"[^>]*?href="([^"]+)"/.exec(entry)?.[1] ?? null,
        description: textOf(text("summary")),
        abstract: textOf(content),
        contributors: [],
        places: [],
        durationMs: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1e3) : null,
        video: ref[1] === "videofragments",
        files: ordered(files),
        thumbnail: poster ? absolute(poster) : null
      }
    ];
  });

  // src/index.ts
  var AGENT = "Raygun/1.0 ( https://github.com/uvxszi/raygun )";
  var NAME = "Open Beelden";
  var WAIT_MS = 28e3;
  var FURTHER_PAGE_MS = 6e3;
  var HOUR_MS = 60 * 60 * 1e3;
  var KEEP_MS = 12 * HOUR_MS;
  var STALE_MS = 7 * 24 * HOUR_MS;
  var OAI_PAGES_PER_PAGE = 2;
  var ENOUGH = 12;
  var STORE = "lists.v1";
  var KEPT_LISTS = 40;
  var COLLECTIONS = [
    ["all", "Everything"],
    ["beeldengeluid", "Sound and Vision (newsreels and old films)"],
    ["stichting_natuurbeelden", "Stichting Natuurbeelden (nature)"],
    ["vpro", "VPRO"],
    ["celluloidremix", "Celluloid Remix"],
    ["euscreen", "EUscreen"],
    ["nimk", "NIMk (media art)"]
  ];
  var collection = {
    kind: "select",
    key: "collection",
    label: "Collection",
    options: COLLECTIONS.map(([value, label]) => ({ value, label })),
    default: "all"
  };
  var DECADES = [
    "1890",
    "1900",
    "1910",
    "1920",
    "1930",
    "1940",
    "1950",
    "1960",
    "1970",
    "1980",
    "1990",
    "2000",
    "2010"
  ];
  var decade = {
    kind: "select",
    key: "decade",
    label: "Made in",
    options: [
      { value: "any", label: "Any time" },
      ...DECADES.map((start) => ({ value: start, label: `The ${start}s` }))
    ],
    default: "any"
  };
  var failure = (error) => {
    const text = String(error instanceof Error ? error.message : error);
    if (/time(?:d)?\s*out|timeout|deadline|in time/i.test(text)) {
      return new Error(
        `${NAME} didn't answer within half a minute; its feeds are often slow, so try again in a minute
${text}`
      );
    }
    return error instanceof Error ? error : new Error(text);
  };
  var get = async (path, waitMs = WAIT_MS) => {
    let response;
    try {
      response = await raygun.http.fetch(`${BASE}${path}`, {
        headers: { "User-Agent": AGENT, Accept: "application/xml, application/atom+xml" },
        timeoutMs: waitMs
      });
    } catch (error) {
      throw failure(error);
    }
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      throw new Error(`${NAME} is busy (HTTP ${response.status}); try again in a minute`);
    }
    if (!response.ok) throw new Error(`${NAME} answered HTTP ${response.status}`);
    return response.text();
  };
  var stored = null;
  var store = () => {
    if (!stored) {
      let saved = null;
      try {
        saved = raygun.storage.get(STORE);
      } catch {
      }
      stored = {
        lists: saved?.lists && typeof saved.lists === "object" ? saved.lists : {},
        starts: saved?.starts && typeof saved.starts === "object" ? saved.starts : {}
      };
    }
    return stored;
  };
  var save = () => {
    const kept2 = store();
    const keys = Object.keys(kept2.lists).sort((a, b) => kept2.lists[b].at - kept2.lists[a].at);
    for (const key of keys.slice(KEPT_LISTS)) delete kept2.lists[key];
    try {
      raygun.storage.set(STORE, kept2);
    } catch {
    }
  };
  var items = /* @__PURE__ */ new Map();
  var remember = (item) => {
    items.delete(item.id);
    items.set(item.id, item);
    if (items.size > 400) items.delete(items.keys().next().value);
  };
  var kept = async (key, read) => {
    const lists = store().lists;
    const old = lists[key];
    if (old && Date.now() - old.at < KEEP_MS) return old.page;
    try {
      const page = await read();
      lists[key] = { at: Date.now(), page };
      save();
      return page;
    } catch (error) {
      if (old && Date.now() - old.at < STALE_MS) {
        raygun.log.warn(`${NAME}: showing a list kept from before:`, String(error));
        return old.page;
      }
      throw error;
    }
  };
  var card = (item) => ({ id: item.id, title: item.title, coverUrl: item.thumbnail });
  var oaiPath = (set, cursor) => {
    const prefix = set === "all" ? "" : `s-${set}!`;
    return cursor === 0 ? `/feeds/oai/?verb=ListRecords&metadataPrefix=oai_oi${set === "all" ? "" : `&set=${set}`}` : `/feeds/oai/?verb=ListRecords&resumptionToken=${encodeURIComponent(`!f!u!${prefix}oai_oi!${cursor}`)}`;
  };
  var collectionPage = async (set, page) => {
    const starts = store().starts[set] ??= [0];
    let cursor = starts[page - 1] ?? (page - 1) * 100 * OAI_PAGES_PER_PAGE;
    const found = [];
    let more = true;
    const started = Date.now();
    for (let read = 0; read < OAI_PAGES_PER_PAGE && more && found.length < ENOUGH; read += 1) {
      const left = WAIT_MS - (Date.now() - started);
      if (read > 0 && left < FURTHER_PAGE_MS) break;
      let xml;
      try {
        xml = await get(oaiPath(set, cursor), read === 0 ? WAIT_MS : left);
      } catch (error2) {
        if (read > 0 && found.length > 0) break;
        throw error2;
      }
      const error = oaiError(xml);
      if (error) {
        if (error.code === "noRecordsMatch") break;
        throw new Error(`${NAME} couldn't list this collection (${error.text || error.code})`);
      }
      const answer = oaiPage(xml);
      for (const item of answer.items) {
        if (refusal(item) === null) {
          remember(item);
          found.push(item);
        }
      }
      cursor = answer.next ?? cursor + answer.items.length;
      more = answer.more && answer.items.length > 0;
    }
    starts[page] = cursor;
    store().starts[set] = starts.slice(0, 200);
    return { items: found.map(card), hasNextPage: more && found.length > 0 };
  };
  var terms = (query) => query.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, " ").split(/\s+/).filter((word) => word && !/^(?:and|or|not)$/i.test(word)).join(" ");
  var searchPage = async (query, from) => {
    const words = terms(query);
    const parts = [words ? `(${words})` : "", from !== "any" ? `date:${from.slice(0, 3)}*` : ""];
    const value = parts.filter(Boolean).join(" AND ");
    if (!value) return { items: [], hasNextPage: false };
    const xml = await get(`/feeds/atom/?search=${encodeURIComponent(value)}`);
    const found = atomItems(xml).filter((item) => refusal(item) === null);
    found.forEach(remember);
    return { items: found.map(card), hasNextPage: false };
  };
  var itemOf = async (id) => {
    if (!/^\d+$/.test(id)) throw new Error(`${NAME} has no item ${id}`);
    let item;
    try {
      const xml = await get(
        `/feeds/oai/?verb=GetRecord&metadataPrefix=oai_oi&identifier=oai:openimages.eu:${id}`
      );
      const error = oaiError(xml);
      if (error?.code === "idDoesNotExist") throw new Error(`This item is no longer on ${NAME}`);
      if (error) throw new Error(`${NAME} couldn't give this item (${error.text || error.code})`);
      const record = xml.split("<record>")[1]?.split("</record>")[0];
      item = record ? oaiItem(record) : null;
    } catch (error) {
      item = items.get(id) ?? null;
      if (!item) throw error;
    }
    if (!item) throw new Error(`${NAME}'s record of this item couldn't be read`);
    remember(item);
    const refused = refusal(item);
    if (refused) throw new Error(`Raygun doesn't offer this item from ${NAME}: ${refused}`);
    return item;
  };
  var describe = (item) => {
    const licence = licenceOf(item.licence);
    const year = yearOf(item.date);
    const credit = item.attribution ?? item.creator;
    return [
      item.abstract || item.description,
      item.abstract && item.description && !item.abstract.includes(item.description) ? item.description : "",
      [item.date ? `Published ${item.date}` : "", item.places.join(", ")].filter(Boolean).join(" · "),
      credit ? `Made by: ${credit}` : "",
      item.contributors.length > 0 ? `With: ${item.contributors.join("; ")}` : "",
      licence.publicDomain ? `Licence: ${licence.name} (${item.licence}), published ${year}, so in the public domain in the United States as well.` : `Licence: ${licence.name} (${item.licence}). Credit: ${credit ?? NAME}, via ${NAME}.`
    ].filter(Boolean).join("\n\n");
  };
  var FORMAT_LABELS = { hd: "HD", sd: "SD", "mobile-sd": "Mobile" };
  var videosOf = (item) => item.files.map((file) => ({
    url: file.url,
    label: [
      file.height ? `${file.height}p` : FORMAT_LABELS[file.format] ?? "",
      file.container === "mp4" ? "MP4" : "WebM"
    ].filter(Boolean).join(" "),
    ...file.height ? { quality: file.height } : {}
  }));
  registerProvider(
    defineProvider({
      kind: "video.source",
      id: "videos",
      name: NAME,
      // Sound and Vision's own uploads, newest first: Haghefilm's and Polygoon's films.
      popular: ({ page }) => kept(`popular:${page}`, () => collectionPage("beeldengeluid", page)),
      latest: ({ page }) => kept(`latest:${page}`, () => collectionPage("all", page)),
      async search({ query, page, filters }) {
        const set = selectValue(filters, collection);
        const from = selectValue(filters, decade);
        if (query.trim() || from !== "any") {
          if (page > 1) return { items: [], hasNextPage: false };
          const key = `search:${terms(query).toLowerCase()}:${from}`;
          return kept(key, () => searchPage(query, from));
        }
        return kept(`list:${set}:${page}`, () => collectionPage(set, page));
      },
      filters: async () => [collection, decade],
      async details({ id }) {
        const item = await itemOf(id);
        return {
          id,
          title: item.title,
          coverUrl: item.thumbnail,
          description: describe(item),
          type: "other",
          year: yearOf(item.date),
          status: "completed",
          url: `${BASE}/media/${id}`
        };
      },
      async episodes({ id }) {
        const item = await itemOf(id);
        const date = item.date ? Date.parse(`${item.date.slice(0, 10)}T00:00:00Z`) : NaN;
        return {
          episodes: [
            {
              id,
              name: "Film",
              dateUpload: Number.isFinite(date) ? date : null
            }
          ]
        };
      },
      // One server, resolved at once: the platform serves every file itself.
      servers: async ({ episodeId }) => ({
        servers: [{ id: episodeId, name: NAME, videos: videosOf(await itemOf(episodeId)) }]
      }),
      videos: async ({ serverId }) => ({ videos: videosOf(await itemOf(serverId)) })
    })
  );
})();
