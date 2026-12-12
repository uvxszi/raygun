// dev.raygun.radio-browser 1.0.0. Built by raygun-ext from src/index.ts; do not edit.
"use strict";
(() => {
  // ../../packages/sdk/src/index.ts
  var defineProvider = (provider) => provider;
  var registerProvider = (provider) => {
    raygun.providers.register(provider);
  };
  var query = (params) => Object.entries(params).flatMap(([name, value]) => {
    if (value === void 0 || value === null) return [];
    const values = Array.isArray(value) ? value : [value];
    return values.map((item) => `${encodeURIComponent(name)}=${encodeURIComponent(item)}`);
  }).join("&");

  // src/index.ts
  var USER_AGENT = "Raygun-RadioBrowser/1.0.0";
  var CLUSTER = "all.api.radio-browser.info";
  var PAGE_SIZE = 30;
  var SERVERS_FOR = 24 * 60 * 60 * 1e3;
  var TRIES = 3;
  var MOST_FACETS = 300;
  var ADULT_TAGS = /* @__PURE__ */ new Set(["adult", "adults", "xxx", "porn", "porno", "erotic", "erotica", "sex"]);
  var shuffled = (items) => {
    const list = [...items];
    for (let index = list.length - 1; index > 0; index -= 1) {
      const other = Math.floor(Math.random() * (index + 1));
      [list[index], list[other]] = [list[other], list[index]];
    }
    return list;
  };
  var asked = (url) => raygun.http.fetch(url, { headers: { "User-Agent": USER_AGENT } });
  var servers = async () => {
    const kept = raygun.storage.get("servers");
    if (kept && Date.now() - kept.at < SERVERS_FOR && kept.names.length > 0) return kept.names;
    try {
      const response = await asked(`https://${CLUSTER}/json/servers`);
      if (response.ok) {
        const names = [
          ...new Set(
            (await response.json()).map((server) => server.name?.trim().toLowerCase() ?? "").filter((name) => name.endsWith(".api.radio-browser.info"))
          )
        ];
        if (names.length > 0) {
          const order = shuffled(names);
          raygun.storage.set("servers", { at: Date.now(), names: order });
          return order;
        }
      }
    } catch (error) {
      raygun.log.warn("Radio Browser: the server list could not be read", String(error));
    }
    return kept?.names.length ? kept.names : [CLUSTER];
  };
  var demote = (name) => {
    const kept = raygun.storage.get("servers");
    if (!kept || kept.names.length < 2) return;
    raygun.storage.set("servers", {
      at: kept.at,
      names: [...kept.names.filter((other) => other !== name), name]
    });
  };
  var ask = async (path) => {
    const names = (await servers()).slice(0, TRIES);
    let failure = null;
    for (const name of names) {
      const url = `https://${name}${path}`;
      try {
        const response = await asked(url);
        if (response.ok) return await response.json();
        failure = new Error(`HTTP ${response.status} from ${url}`);
        if (response.status >= 400 && response.status < 500 && response.status !== 429) break;
      } catch (error) {
        failure = error;
      }
      demote(name);
    }
    throw failure instanceof Error ? failure : new Error(String(failure));
  };
  var text = (value) => value?.trim() || null;
  var web = (value) => {
    const url = text(value);
    return url && /^https?:\/\//i.test(url) ? url : null;
  };
  var words = (value) => [
    ...new Set(
      (value ?? "").split(",").map((word) => word.trim()).filter(Boolean)
    )
  ];
  var truthy = (value) => value === true || value === 1;
  var toStation = (station) => {
    const id = text(station.stationuuid);
    const name = text(station.name);
    const url = web(station.url_resolved) ?? web(station.url);
    if (!id || !name || !url) return null;
    const tags = words(station.tags).slice(0, 12);
    const code = text(station.countrycode);
    return {
      id,
      name,
      url,
      homepage: web(station.homepage),
      favicon: web(station.favicon),
      country: text(station.country),
      countryCode: code && /^[A-Za-z]{2}$/.test(code) ? code.toUpperCase() : null,
      languages: words(station.language).slice(0, 6),
      tags,
      codec: text(station.codec),
      bitrateKbps: station.bitrate && station.bitrate > 0 ? station.bitrate : null,
      hls: truthy(station.hls) || /\.m3u8(\?|$)/i.test(url),
      votes: station.votes ?? null,
      clicks: station.clickcount ?? null,
      nsfw: tags.some((tag) => ADULT_TAGS.has(tag.toLowerCase()))
    };
  };
  var stations = async (params, page) => {
    const found = await ask(
      `/json/stations/search?${query({
        hidebroken: true,
        order: "clickcount",
        reverse: true,
        ...params,
        offset: (Math.max(page, 1) - 1) * PAGE_SIZE,
        limit: PAGE_SIZE + 1
      })}`
    );
    const list = found.map(toStation).filter((station) => station !== null);
    return { stations: list.slice(0, PAGE_SIZE), hasMore: found.length > PAGE_SIZE };
  };
  var ORDERS = { votes: "votes", clicks: "clickcount", trending: "clicktrend" };
  var titleCase = (name) => name.replace(/(^|[\s-])\p{L}/gu, (start) => start.toUpperCase());
  var toFacets = (by, found) => found.map((facet) => {
    const name = text(facet.name);
    if (!name) return null;
    const stations2 = facet.stationcount ?? 0;
    if (by === "country") {
      const code = text(facet.iso_3166_1);
      return code && /^[A-Za-z]{2}$/.test(code) ? { id: code.toUpperCase(), name, stations: stations2 } : null;
    }
    return { id: name, name: by === "language" ? titleCase(name) : name, stations: stations2 };
  }).filter((facet) => facet !== null && facet.stations > 0);
  var FACET_PATHS = { country: "countries", language: "languages", tag: "tags" };
  registerProvider(
    defineProvider({
      kind: "radio.directory",
      id: "stations",
      name: "Radio Browser",
      async search({ query: words2, page }) {
        const term = words2.trim();
        if (!term) return { stations: [], hasMore: false };
        const [byName, byTag] = await Promise.allSettled([
          stations({ name: term }, page),
          stations({ tag: term.toLowerCase() }, page)
        ]);
        if (byName.status === "rejected" && byTag.status === "rejected") throw byName.reason;
        const seen = /* @__PURE__ */ new Set();
        const list = [
          ...byName.status === "fulfilled" ? byName.value.stations : [],
          ...byTag.status === "fulfilled" ? byTag.value.stations : []
        ].filter((station) => {
          if (seen.has(station.id)) return false;
          seen.add(station.id);
          return true;
        });
        return {
          stations: list,
          hasMore: byName.status === "fulfilled" && byName.value.hasMore || byTag.status === "fulfilled" && byTag.value.hasMore
        };
      },
      async top({ list, page }) {
        return stations({ order: ORDERS[list] ?? "votes" }, page);
      },
      async browse({ by, value, page }) {
        const term = value.trim();
        if (!term) return { stations: [], hasMore: false };
        if (by === "country") {
          return stations(
            /^[A-Za-z]{2}$/.test(term) ? { countrycode: term.toUpperCase() } : { country: term, countryExact: true },
            page
          );
        }
        if (by === "language")
          return stations({ language: term.toLowerCase(), languageExact: true }, page);
        return stations({ tag: term.toLowerCase(), tagExact: true }, page);
      },
      async facets({ by, query: filter }) {
        const term = filter.trim().toLowerCase();
        const path = FACET_PATHS[by] ?? "tags";
        const found = await ask(
          `/json/${path}${term ? `/${encodeURIComponent(term)}` : ""}?${query({
            order: "stationcount",
            reverse: true,
            hidebroken: true,
            limit: MOST_FACETS
          })}`
        );
        return { facets: toFacets(by, found) };
      },
      async played({ id }) {
        await ask(`/json/url/${encodeURIComponent(id)}`);
      }
    })
  );
})();
