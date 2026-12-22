/**
 * Custom overlays in Configuration (data/custom-overlays.js) against a
 * mocked /api/overlays.
 */

const file = (name, size = 10, path) => {
  const f = new File(["x".repeat(size)], name);
  if (path) Object.defineProperty(f, "webkitRelativePath", { value: path });
  return f;
};

let listing;
function boot(overlays = [], sd = true) {
  listing = { sd, maxFileBytes: 1048576, maxFiles: 40, maxCount: 16, overlays };
  global.fetch = jest.fn(async (url, opts = {}) => {
    if (opts.method === "POST") {
      const m = /name=([^&]+)&file=(.+)$/.exec(url);
      const name = decodeURIComponent(m[1]);
      let o = listing.overlays.find((x) => x.name === name);
      if (!o) listing.overlays.push((o = { name, files: [], bytes: 0, index: false }));
      const f = decodeURIComponent(m[2]);
      if (!o.files.includes(f)) o.files.push(f);
      o.index = o.files.includes("index.html");
      return { ok: true, json: async () => ({ status: "OK" }) };
    }
    if (opts.method === "DELETE") {
      const name = decodeURIComponent(/name=(.+)$/.exec(url)[1]);
      listing.overlays = listing.overlays.filter((o) => o.name !== name);
      return { ok: true, json: async () => ({ status: "OK" }) };
    }
    return { ok: true, json: async () => JSON.parse(JSON.stringify(listing)) };
  });
  document.body.innerHTML = '<div id="osdCustomHost"></div>';
  jest.isolateModules(() => require("../data/custom-overlays.js"));
}
const flush = async () => { for (let i = 0; i < 30; ++i) await Promise.resolve(); };
const pick = async (kind, files, name) => {
  if (name !== undefined) document.querySelector("[data-co-name]").value = name;
  const input = document.querySelector(`[data-co-pick="${kind}"]`);
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
};
const posted = () => global.fetch.mock.calls.filter((c) => c[1] && c[1].method === "POST").map((c) => decodeURIComponent(c[0].split("file=")[1]));

describe("custom overlays", () => {
  test("lists overlays with their URL and flags one without an index page", async () => {
    boot([{ name: "Team Board", files: ["index.html", "style.css"], bytes: 4000, index: true },
      { name: "Broken", files: ["style.css"], bytes: 10, index: false }]);
    await flush();
    const cards = document.querySelectorAll("[data-co]");
    expect([...cards].map((c) => c.dataset.co)).toEqual(["Team Board", "Broken"]);
    expect(cards[1].textContent).toMatch(/No index\.html/);
    expect(cards[1].querySelector('[data-co-act="open"]').disabled).toBe(true);
    window.open = jest.fn();
    cards[0].querySelector('[data-co-act="open"]').click();
    expect(window.open).toHaveBeenCalledWith(location.origin + "/custom/Team%20Board/", "_blank");
  });

  test("a folder upload takes the folder name, skips unsupported files and sends index.html first", async () => {
    boot();
    await flush();
    await pick("folder", [
      file("style.css", 10, "My Board!/style.css"),
      file("index.html", 10, "My Board!/index.html"),
      file("notes.docx", 10, "My Board!/notes.docx"),
      file(".DS_Store", 10, "My Board!/.DS_Store"),
      file("logo.png", 10, "My Board!/img/logo.png"),
    ]);
    expect(document.querySelector("[data-co-name]").value).toBe("My Board");
    expect(posted()).toEqual(["index.html", "style.css", "logo.png"]);
    expect(global.fetch.mock.calls.find((c) => c[1] && c[1].method === "POST")[0]).toContain("name=My%20Board&");
    expect(document.querySelector("[data-co-msg]").textContent).toMatch(/Saved 3 files.*Skipped: notes\.docx/);
    expect(document.querySelector('[data-co="My Board"]')).not.toBeNull();
  });

  test("a new overlay needs an index.html, but an update does not", async () => {
    boot([{ name: "Live", files: ["index.html"], bytes: 10, index: true }]);
    await flush();
    await pick("files", [file("style.css")], "Fresh");
    expect(posted()).toEqual([]);
    expect(document.querySelector("[data-co-msg]").textContent).toMatch(/needs an index\.html/);
    await pick("files", [file("style.css")], "Live");
    expect(posted()).toEqual(["style.css"]);
  });

  test("files over the size limit are skipped before uploading", () => {
    boot();
    const { list, skipped } = window.CustomOverlays.plan([file("index.html"), file("big.mp4", 1048577)]);
    expect(list.map((f) => f.name)).toEqual(["index.html"]);
    expect(skipped).toEqual(["big.mp4 (over 1 MB)"]);
  });

  test("delete asks first and refreshes the list", async () => {
    boot([{ name: "Old", files: ["index.html"], bytes: 10, index: true }]);
    await flush();
    window.confirm = jest.fn(() => true);
    document.querySelector('[data-co-act="delete"]').click();
    await flush();
    expect(window.confirm).toHaveBeenCalled();
    expect(document.querySelector("[data-co]")).toBeNull();
  });

  test("without an SD card uploading is turned off", async () => {
    boot([], false);
    await flush();
    expect(document.querySelector("[data-co-list]").textContent).toMatch(/Insert an SD card/);
    expect(document.querySelector(".osd-co-add .osd-upload-btn").classList.contains("is-disabled")).toBe(true);
  });
});
