import puppeteer from "puppeteer-core";

const CHROME = "/usr/bin/google-chrome";
const URL = "http://127.0.0.1:5173";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.setViewport({ width: 1440, height: 900 });
await page.goto(URL, { waitUntil: "networkidle0" });
await sleep(600);

/* ---------------------------------------------- 1. find the bad object */

await page.evaluate(() => [...document.querySelectorAll(".btn-primary")][0].click());
await sleep(700);
await page.keyboard.type("seed content");

const scan = await page.evaluate(() => {
  const bad = [];
  const walk = (val, path, depth) => {
    if (val == null || typeof val !== "object" || depth > 30) return;
    const tag = Object.prototype.toString.call(val);
    if (tag === "[object Object]") {
      if (typeof val.hasOwnProperty !== "function") {
        bad.push({ path, tag, type: typeof val.hasOwnProperty, keys: Object.keys(val).slice(0, 10) });
        return;
      }
      for (const key in val) {
        if (Object.prototype.hasOwnProperty.call(val, key)) walk(val[key], `${path}.${key}`, depth + 1);
      }
    } else if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) walk(val[i], `${path}[${i}]`, depth + 1);
    }
  };
  for (const el of window.__drawkey.api().getSceneElements()) walk(el, `el:${el.id}`, 0);
  return bad;
});
console.log("bad objects:", JSON.stringify(scan, null, 2));
console.log("page errors so far:", errors);

/* --------------------------- 2. HTML paste vs markdown paste, same context */

const activePaste = async (payload) => {
  await page.evaluate((p) => {
    const pm = document.querySelector('.rt-block[data-active="true"] .ProseMirror');
    const dt = new DataTransfer();
    if (p.html) dt.setData("text/html", p.html);
    if (p.text) dt.setData("text/plain", p.text);
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, payload);
  await sleep(450);
  return page.evaluate(() => document.querySelector('.rt-block[data-active="true"] .ProseMirror').innerHTML);
};

// fresh block, some existing text, then paste
await page.evaluate(() => [...document.querySelectorAll(".btn-primary")][0].click());
await sleep(700);
await page.keyboard.type("lead-in ");
const mdPaste = await activePaste({ text: "## MD heading\n\ntail paragraph" });
console.log("\nMARKDOWN paste into existing text:\n ", mdPaste);

await page.evaluate(() => [...document.querySelectorAll(".btn-primary")][0].click());
await sleep(700);
await page.keyboard.type("lead-in ");
const htmlPaste = await activePaste({
  html: "<h2>HTML heading</h2><p>tail paragraph</p>",
  text: "HTML heading\ntail paragraph",
});
console.log("\nHTML paste into existing text:\n ", htmlPaste);

console.log("\npage errors after pastes:", errors);
await browser.close();
