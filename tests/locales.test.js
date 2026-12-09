const fs = require("fs");
const path = require("path");

const DATA_DIR = path.resolve(__dirname, "..", "data");
const LOCALES_DIR = path.join(DATA_DIR, "locales");

function flatten(obj, prefix = "") {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const nk = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      Object.assign(out, flatten(v, nk));
    } else {
      out[nk] = v;
    }
  }
  return out;
}

describe("Locale completeness", () => {
  const enRaw = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, "en.json"), "utf8"));
  const en = flatten(enRaw);

  test("all locale JSON files parse cleanly", () => {
    const files = fs.readdirSync(LOCALES_DIR).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) {
      expect(() => JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, f), "utf8"))).not.toThrow();
    }
  });

  test("every data-i18n* key in data/index.html exists in en.json", () => {
    const html = fs.readFileSync(path.join(DATA_DIR, "index.html"), "utf8");
    const keys = new Set();
    for (const m of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
      keys.add(m[1]);
    }
    const missing = [...keys].filter((k) => !(k in en)).sort();
    expect(missing).toEqual([]);
  });

  test("every settings.redesign.* key referenced in data/settings-ui.js exists in en.json", () => {
    const js = fs.readFileSync(path.join(DATA_DIR, "settings-ui.js"), "utf8");
    const keys = new Set();
    for (const m of js.matchAll(/(?<!\.)\badd\([^,()\n]+,\s*'[^']+',\s*'([^']+)'/g)) {
      keys.add(`settings.redesign.${m[1]}`);
    }
    for (const m of js.matchAll(/\btr\(\s*'([^']+)'/g)) {
      keys.add(`settings.redesign.${m[1]}`);
    }
    const missing = [...keys].filter((k) => !(k in en)).sort();
    expect(missing).toEqual([]);
  });

  test("new v1.9.1 Gate Identity and Ethernet keys exist in all locales", () => {
    const required = [
      "settings.redesign.gateIdentity",
      "settings.redesign.ethernet",
      "settings.eth.identity_title",
      "settings.eth.title",
    ];
    for (const lang of ["en", "de", "es", "fr", "zh-CN"]) {
      const flat = flatten(JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${lang}.json`), "utf8")));
      for (const k of required) {
        expect(flat[k]).toBeTruthy();
      }
    }
  });
});
