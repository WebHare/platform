/* The script the paddock page injects at the top of the app's <head>. It sets up the `paddock` global (see
   paddock-api.d.ts for its API) and replaces the storage APIs that throw in a sandbox with in-memory versions */

export interface InjectedScriptConfig {
  /** The token for the paddock API */
  token: string;
  /** Base URL of the paddock API, ending in a slash */
  apiBase: string;
}

/* The script itself. It runs as a classic script before anything else in the page, so keep it plain (no modules) and
   small. 'config' is replaced with the JSON configuration */
const script = `(() => {
  "use strict";
  const config = __CONFIG__;

  class MemoryStorage {
    #items = new Map();
    get length() { return this.#items.size; }
    key(index) { return [...this.#items.keys()][index] ?? null; }
    getItem(key) { return this.#items.get(String(key)) ?? null; }
    setItem(key, value) { this.#items.set(String(key), String(value)); }
    removeItem(key) { this.#items.delete(String(key)); }
    clear() { this.#items.clear(); }
  }

  for (const name of ["localStorage", "sessionStorage"]) {
    try {
      void window[name].length;
    } catch {
      Object.defineProperty(window, name, { value: new MemoryStorage, configurable: true, enumerable: true });
    }
  }

  async function call(method, path, body) {
    const headers = { Authorization: "Bearer " + config.token };
    if (body !== undefined)
      headers["Content-Type"] = "application/json";
    const response = await fetch(config.apiBase + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
      let message = response.statusText;
      try {
        message = (await response.json()).error ?? message;
      } catch {
        //ignore, keep the status text
      }
      throw new Error("Paddock API '" + path + "' failed: " + message);
    }
    return response.status === 204 ? null : await response.json();
  }

  const typePath = (type) => "type/" + encodeURIComponent(type);

  /* A query on a type, modelled on @webhare/wrd's query builder. Every call returns a new query */
  class Query {
    #type; #fields; #filters; #historyMode;
    constructor(type, fields, filters, historyMode) {
      this.#type = type;
      this.#fields = fields;
      this.#filters = filters;
      this.#historyMode = historyMode;
    }
    select(fields) {
      return new Query(this.#type, [...this.#fields, ...(typeof fields === "string" ? [fields] : fields)], this.#filters, this.#historyMode);
    }
    where(field, matchType, value) {
      return new Query(this.#type, this.#fields, [...this.#filters, { field, matchType, value }], this.#historyMode);
    }
    historyMode(mode) {
      return new Query(this.#type, this.#fields, this.#filters, mode);
    }
    /** Iterate over the pages of results */
    async *iterate(options) {
      let nextToken;
      do {
        const page = await call("POST", typePath(this.#type) + "/query", {
          fields: this.#fields,
          filters: this.#filters,
          ...(this.#historyMode ? { historyMode: this.#historyMode } : {}),
          ...(options?.pageSize ? { pageSize: options.pageSize } : {}),
          ...(nextToken ? { nextToken } : {})
        });
        yield page.results;
        nextToken = page.nextToken;
      } while (nextToken);
    }
    async execute() {
      const results = [];
      for await (const page of this.iterate())
        results.push(...page);
      return results;
    }
  }

  const wrd = {
    listTypes: () => call("GET", "type"),
    query: (type) => new Query(type, [], [], null),
    async find(type, match) {
      let query = wrd.query(type).select(["wrdGuid"]);
      for (const [field, value] of Object.entries(match))
        query = query.where(field, "=", value);
      const page = (await query.iterate({ pageSize: 2 }).next()).value ?? [];
      if (page.length > 1)
        throw new Error("Multiple '" + type + "' entities match " + JSON.stringify(match));
      return page[0]?.wrdGuid ?? null;
    },
    async getFields(type, wrdGuid, fields) {
      const results = await wrd.query(type).select(fields).where("wrdGuid", "=", wrdGuid).historyMode("all").execute();
      return results[0] ?? null;
    },
    insert: async (type, fields) => (await call("POST", typePath(type) + "/entity", { fields })).wrdGuid,
    update: async (type, wrdGuid, fields) => { await call("PATCH", typePath(type) + "/entity/" + encodeURIComponent(wrdGuid), { fields }); }
  };

  const paddock = {
    getMeta: () => call("GET", "meta"),
    wrd: Object.freeze(wrd),
  };
  Object.defineProperty(window, "paddock", { value: Object.freeze(paddock), enumerable: true });
})();`;

/** Get the script to inject, including its <script> tags */
export function getInjectedScript(config: InjectedScriptConfig): string {
  //Escape '<' so the configuration can't close the script element
  const configJSON = JSON.stringify(config).replaceAll("<", "\\u003c");
  return `<script>${script.replace("__CONFIG__", () => configJSON)}</script>`;
}

/** Insert HTML at the top of the <head> of a document, creating the <head> if the document has none */
export function insertIntoHead(html: string, insert: string): string {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head)
    return html.substring(0, head.index + head[0].length) + insert + html.substring(head.index + head[0].length);

  const htmlTag = /<html\b[^>]*>/i.exec(html);
  if (htmlTag)
    return html.substring(0, htmlTag.index + htmlTag[0].length) + "<head>" + insert + "</head>" + html.substring(htmlTag.index + htmlTag[0].length);

  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return html.substring(0, at) + "<head>" + insert + "</head>" + html.substring(at);
}
