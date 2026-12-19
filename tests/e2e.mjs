// End-to-end check in real Chrome against the full local stack.
//   npm run dev:all    (in another terminal)
//   npm run test:e2e
import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";

const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome";
const URL = process.env.PENSIEVE_URL ?? "http://127.0.0.1:5173";
const SHOTS = process.env.SHOTS ?? "test-results";
mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(page, fn, arg, timeout = 10000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      last = await page.evaluate(fn, arg);
    } catch {
      last = undefined;
    }
    if (last) return last;
    await sleep(100);
  }
  throw new Error(`Timed out: ${fn.toString().slice(0, 100)}`);
}
const clickText = (page, selector, text) =>
  page.evaluate(
    (sel, t) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(t));
      if (!el) return false;
      el.click();
      return true;
    },
    selector,
    text,
  );

const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const errors = [];
const watch = (page, tag) => {
  page.on("pageerror", (e) => errors.push(`[${tag}] ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !/favicon|ERR_CONNECTION/.test(m.text()) && errors.push(`[${tag}] console: ${m.text()}`));
};

const user = `e2e${Date.now().toString(36)}`;
const pass = "orbit-velvet-quartz-harbor-fern-17";

try {
  /* ------------------------------------------------------------ device A */
  const ctxA = await browser.createBrowserContext();
  const a = await ctxA.newPage();
  watch(a, "A");
  await a.setViewport({ width: 1440, height: 900 });
  await a.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await a.goto(URL, { waitUntil: "networkidle0" });
  await a.waitForSelector(".sidebar", { timeout: 15000 });
  check("opens straight into a workspace, no sign-up", !(await a.$(".auth-card")));
  await a.screenshot({ path: `${SHOTS}/01-anonymous.png` });
  await waitFor(a, () => !!window.__drawkey);

  const seeded = await a.evaluate(() => ({
    templates: window.__drawkey.store.templates().length,
    welcome: window.__drawkey.store.notes().some((n) => n.title === "Welcome to Pensieve"),
    folders: window.__drawkey.store.folders().map((f) => f.name).sort(),
  }));
  check("first run seeds templates, folders and a welcome note", seeded.templates === 4 && seeded.welcome && seeded.folders.join() === "Journal,Projects", JSON.stringify(seeded));
  await a.screenshot({ path: `${SHOTS}/02-home.png` });

  // Anonymous sharing: no account, and the link can be stopped from this device.
  const starterId = await a.evaluate(() => window.__drawkey.store.notes().find((n) => n.title === "Welcome to Pensieve").id);
  await a.evaluate((id) => history.pushState(null, "", `/n/${id}`) || dispatchEvent(new PopStateEvent("popstate")), starterId);
  await a.waitForSelector(".share-btn");
  await a.click(".share-btn");
  await a.waitForSelector(".share-modal");
  await clickText(a, ".share-modal button", "Create link");
  await a.waitForSelector(".share-link", { timeout: 15000 });
  const anonUrl = await a.$eval(".share-link", (i) => i.value);
  const shareStatus = (url) => a.evaluate(async (u) => (await fetch(`/api/shares/${u.split("/s/")[1].split("#")[0]}`)).status, url);
  check("sharing works without an account", /\/s\/[A-Za-z0-9_-]{16,40}#[A-Za-z0-9_-]{40,}$/.test(anonUrl) && (await shareStatus(anonUrl)) === 200, anonUrl);
  await clickText(a, ".share-modal button", "Stop sharing");
  await waitFor(a, () => !document.querySelector(".share-link"), undefined, 15000);
  await clickText(a, ".share-modal button", "Cancel");
  check("stopping an anonymous share removes it from the server", (await shareStatus(anonUrl)) === 404);

  // Optional: sign up from Settings → Account to sync.
  await a.evaluate(() => {
    history.pushState(null, "", "/settings/account");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await a.waitForSelector(".auth-inline form", { timeout: 10000 });
  await a.type('.auth-inline input[name="username"]', user);
  await a.type('.auth-inline input[name="password"]', pass);
  const pw = await a.$$('.auth-inline input[type="password"]');
  await pw[1].type(pass);
  await a.click(".auth-inline .check input");
  await clickText(a, ".auth-inline button[type=submit]", "Create account");
  await waitFor(a, (u) => !!document.querySelector(".sidebar")?.textContent.includes(u), user, 15000);
  check("signing up later from Settings turns sync on", true);

  const blocksOf = (note) =>
    (note?.scene?.elements ?? []).filter((e) => !e.isDeleted && e.customData?.kind === "richtext");
  const textOfScene = (id) =>
    a.evaluate((noteId) => {
      const n = window.__drawkey.store.get(noteId);
      return JSON.stringify((n?.scene?.elements ?? []).filter((e) => e.customData?.doc).map((e) => e.customData.doc));
    }, id);

  // New note: one canvas, caret already in its text block.
  await clickText(a, ".nav-row", "New note");
  await a.waitForSelector('.rt-block[data-active="true"] .ProseMirror[contenteditable="true"]', { timeout: 15000 });
  await waitFor(a, () => document.activeElement?.closest?.(".rt-block") !== null);
  check("a new note opens with the caret in its text", true);
  await a.keyboard.type("It was a bright cold day in April.");
  await a.keyboard.press("Enter");
  await a.keyboard.type("/todo");
  await a.waitForSelector(".suggest-item");
  await a.keyboard.press("Enter");
  await a.keyboard.type("Outline the second act");
  await a.keyboard.press("Enter");
  await a.keyboard.press("Enter");
  await a.keyboard.type("See [[Welc");
  await a.waitForSelector(".suggest-item");
  const firstSuggestion = await a.$eval(".suggest-item.is-active .suggest-label", (e) => e.textContent);
  await a.keyboard.press("Enter");
  check("[[ suggests matching notes", firstSuggestion === "Welcome to Pensieve", firstSuggestion);
  check("the formatting toolbar floats while writing", !!(await a.$(".float-toolbar .toolbar")));
  await a.click(".title-inline");
  await a.keyboard.type("Chapter One");
  await sleep(900);

  const page1 = await a.evaluate(() => {
    const n = window.__drawkey.store.notes().find((x) => x.title === "Chapter One");
    return { id: n?.id, type: n?.type, json: JSON.stringify(n?.scene?.elements ?? []) };
  });
  check(
    "the note is a canvas whose text block holds a task list and a wiki link",
    page1.type === "canvas" && page1.json.includes('"taskList"') && page1.json.includes('"wikiLink"'),
  );

  // Readable links: the address follows the title.
  await waitFor(a, () => location.pathname === "/n/chapter-one");
  check("a note's link follows its title", true);
  await a.click(".link-chip");
  await a.waitForSelector(".modal .input-prefix");
  await a.click(".modal .input", { clickCount: 3 });
  await a.keyboard.type("My First Chapter");
  const typed = await a.$eval(".modal .input", (e) => e.value);
  await a.click(".modal button[type=submit]");
  await waitFor(a, () => location.pathname === "/n/my-first-chapter");
  check("editing the link changes the address (typed text is tidied as you go)", typed === "my-first-chapter", typed);
  await sleep(800); // let the local save land before a hard reload
  await a.goto(`${URL}/n/chapter-one`, { waitUntil: "networkidle0" });
  await waitFor(a, () => location.pathname === "/n/my-first-chapter" && document.querySelector(".title-inline")?.value === "Chapter One");
  check("an old link still opens the note and redirects", true);
  await a.goto(`${URL}/n/${page1.id}`, { waitUntil: "networkidle0" });
  await waitFor(a, () => location.pathname === "/n/my-first-chapter");
  check("a bare id link redirects to the readable link", true);
  await a.waitForSelector(".rt-block p");
  await sleep(600);

  // Draw on the same canvas, right over and beside the text.
  await a.keyboard.press("Escape");
  await a.click('[data-testid="toolbar-freedraw"]');
  const line = await a.evaluate(() => {
    const p = document.querySelector(".rt-block p");
    const r = p.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(p);
    const t = range.getBoundingClientRect();
    return { x: t.left, y: t.top, w: t.width, h: t.height, right: r.right };
  });
  await a.mouse.move(line.x - 12, line.y + line.h / 2);
  await a.mouse.down();
  for (let i = 0; i <= 24; i++) {
    const t = (i / 24) * Math.PI * 2;
    await a.mouse.move(line.x + line.w / 2 + Math.cos(t + Math.PI) * (line.w / 2 + 14), line.y + line.h / 2 + Math.sin(t) * (line.h / 2 + 8), { steps: 2 });
  }
  await a.mouse.up();
  await a.mouse.move(line.x + 760, line.y + 10);
  await a.mouse.down();
  await a.mouse.move(line.x + 820, line.y + 70, { steps: 10 });
  await a.mouse.move(line.x + 870, line.y + 10, { steps: 10 });
  await a.mouse.up();
  await sleep(1200);
  const drawn = await a.evaluate((id) => {
    const els = window.__drawkey.store.get(id).scene.elements.filter((e) => !e.isDeleted);
    return { freedraw: els.filter((e) => e.type === "freedraw").length, text: els.filter((e) => e.customData?.kind === "richtext").length };
  }, page1.id);
  check("drawing and writing live in the same canvas scene", drawn.freedraw === 2 && drawn.text === 1, JSON.stringify(drawn));
  await a.screenshot({ path: `${SHOTS}/03-one-canvas.png` });

  // Any background colour, and text stays readable on it.
  await a.click('button[aria-label="Background and theme"]');
  await a.waitForSelector(".popover .swatch");
  await a.click('.popover .swatch[aria-label="Sepia"]');
  await sleep(300);
  check("tones are stored as theme-following colours", (await a.evaluate(() => window.__excalidraw.getAppState().viewBackgroundColor)) === "#f4ead5");
  await a.click(".popover .hex-input", { clickCount: 3 });
  await a.keyboard.type("#1d1f24");
  await sleep(300);
  check("a dark background switches the text to light ink", !!(await a.$(".canvas-host.ink-light")));
  await a.click(".popover .hex-input", { clickCount: 3 });
  await a.keyboard.type("#f4e4c1");
  await sleep(300);
  check("any colour can be typed or picked", !!(await a.$(".canvas-host.ink-dark")));
  await a.keyboard.press("Escape");
  await sleep(1500);
  const bgSaved = await a.evaluate((id) => {
    const sc = window.__drawkey.store.get(id).scene;
    const blocks = sc.elements.filter((e) => e.customData?.kind === "richtext");
    return { bg: sc.background, blocks: blocks.map((b) => b.backgroundColor) };
  }, page1.id);
  check("the note keeps its background, and text blocks blend into it", bgSaved.bg === "#f4e4c1" && bgSaved.blocks.every((c) => c === "#f4e4c1"), JSON.stringify(bgSaved));
  await a.screenshot({ path: `${SHOTS}/03a-background.png` });

  // Dark theme from the same popover: the colour you pick is the colour you see.
  await a.click('button[aria-label="Background and theme"]');
  await clickText(a, ".popover .segmented button", "Dark");
  await sleep(300);
  await a.click(".popover .hex-input", { clickCount: 3 });
  await a.keyboard.type("#1e2a3a");
  await sleep(300);
  const shown = await a.evaluate(() => document.querySelector(".popover .color-well input").value);
  check("in dark mode the picked colour is what's shown", shown === "#1e2a3a" && !!(await a.$(".canvas-host.ink-light")), shown);
  await a.screenshot({ path: `${SHOTS}/03b-dark-background.png` });
  await clickText(a, ".popover .segmented button", "Light");
  await a.click('.popover .swatch[aria-label="Default"]');
  await a.keyboard.press("Escape");
  await sleep(800);

  // Click into the text to keep writing where you clicked.
  await a.click('[data-testid="toolbar-selection"]');
  await a.mouse.click(line.x + line.w - 2, line.y + line.h / 2);
  await a.waitForSelector('.rt-block[data-active="true"]');
  await sleep(200);
  await a.keyboard.press("End");
  await a.keyboard.type(" The clocks were striking thirteen.");
  const paraOf = (id) =>
    a.evaluate((noteId) => {
      const b = window.__drawkey.store.get(noteId).scene.elements.find((e) => e.customData?.kind === "richtext");
      return b.customData.doc.content[0].content.map((c) => c.text ?? "").join("");
    }, id);
  await waitFor(a, (id) => JSON.stringify(window.__drawkey.store.get(id).scene).includes("thirteen"), page1.id).catch(() => {});
  const firstPara = await paraOf(page1.id);
  check("a click in the text puts the caret there", firstPara === "It was a bright cold day in April. The clocks were striking thirteen.", firstPara);

  // Double-click empty canvas: a new text block right there.
  await a.keyboard.press("Escape");
  const host = await a.$eval(".canvas-host", (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await sleep(300);
  await a.mouse.click(host.x + host.w - 260, host.y + host.h - 220, { clickCount: 2 });
  await a.waitForSelector('.rt-block[data-active="true"]');
  await sleep(200);
  await a.keyboard.type("A side thought, anywhere on the canvas");
  await a.keyboard.press("Escape");
  await sleep(1200);
  const blocks2 = await a.evaluate((id) => window.__drawkey.store.get(id).scene.elements.filter((e) => !e.isDeleted && e.customData?.kind === "richtext").length, page1.id);
  check("double-clicking empty canvas starts a new text block", blocks2 === 2, `blocks: ${blocks2}`);

  // Zen while writing: the sidebar slides away, the text stays put, and
  // drawing afterwards still lands under the pointer.
  const textX = () => a.evaluate(() => Math.round(document.querySelector(".rt-block p").getBoundingClientRect().x));
  const sidebarRight = () => a.evaluate(() => Math.round(document.querySelector(".sidebar-shell").getBoundingClientRect().right));
  await sleep(600);
  const x0 = await textX();
  const p1 = await a.evaluate(() => { const r = document.querySelector(".rt-block p").getBoundingClientRect(); return { x: r.x + 30, y: r.y + r.height / 2 }; });
  await a.mouse.click(p1.x, p1.y);
  await a.waitForSelector('.rt-block[data-active="true"]');
  await sleep(700);
  check("writing hides the sidebar and keeps the text in place", (await sidebarRight()) <= 0 && (await textX()) === x0, `x ${x0} -> ${await textX()}`);
  await a.keyboard.press("Escape");
  await a.mouse.move(700, 700);
  await sleep(1500);
  check("the sidebar comes back after writing, text still in place", (await sidebarRight()) > 200 && (await textX()) === x0);
  const freeBefore = await a.evaluate(() => window.__excalidraw.getSceneElements().filter((e) => e.type === "freedraw").map((e) => e.id));
  await a.click('[data-testid="toolbar-freedraw"]');
  const host2 = await a.$eval(".canvas-host", (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y }; });
  const from = { x: host2.x + 200, y: host2.y + 560 };
  await a.mouse.move(from.x, from.y);
  await a.mouse.down();
  for (let i = 1; i <= 8; i++) await a.mouse.move(from.x + i * 10, from.y + (i % 2) * 6);
  await a.mouse.up();
  await sleep(300);
  // Where the new stroke starts, in screen pixels (scene -> screen via the host).
  const strokeScreenX = await a.evaluate((before) => {
    const api = window.__excalidraw;
    const el = api.getSceneElements().find((e) => e.type === "freedraw" && !before.includes(e.id));
    if (!el) return NaN;
    const st = api.getAppState();
    return document.querySelector(".canvas-host").getBoundingClientRect().x + (el.x + st.scrollX) * st.zoom.value;
  }, freeBefore);
  check("pen strokes land under the pointer after the sidebar moves", Math.abs(strokeScreenX - from.x) < 6, `${strokeScreenX} vs ${from.x}`);
  await a.keyboard.down("Control");
  await a.keyboard.press("z");
  await a.keyboard.up("Control");
  await a.click('[data-testid="toolbar-selection"]');
  await waitFor(a, ({ id, n }) => window.__drawkey.store.get(id).scene.elements.filter((e) => e.type === "freedraw").length === n, { id: page1.id, n: freeBefore.length });

  // Dragging a block moves it instead of starting to edit.
  const before = await a.evaluate((id) => window.__drawkey.store.get(id).scene.elements.filter((e) => e.customData?.kind === "richtext").map((e) => ({ x: e.x, y: e.y })), page1.id);
  const side = await a.evaluate(() => { const els = [...document.querySelectorAll(".rt-block")]; const r = els[els.length - 1].getBoundingClientRect(); return { x: r.x + 40, y: r.y + 20 }; });
  await a.mouse.move(side.x, side.y);
  await a.mouse.down();
  await a.mouse.move(side.x - 80, side.y + 60, { steps: 8 });
  await a.mouse.up();
  await sleep(1200);
  const after = await a.evaluate((id) => window.__drawkey.store.get(id).scene.elements.filter((e) => e.customData?.kind === "richtext").map((e) => ({ x: e.x, y: e.y })), page1.id);
  const moved = after.some((p, i) => Math.round(p.x - before[i].x) === -80 && Math.round(p.y - before[i].y) === 60);
  check("dragging a text block moves it", moved && !(await a.$('.rt-block[data-active="true"]')), JSON.stringify({ before, after }));
  await a.screenshot({ path: `${SHOTS}/04-canvas-note.png` });

  // A link in the text opens the note with one click.
  const welcomeId = await a.evaluate(() => window.__drawkey.store.notes().find((n) => n.title === "Welcome to Pensieve").id);
  const linkBox = await a.evaluate(() => {
    const l = document.querySelector(".rt-block a.wikilink");
    const r = l.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, visible: r.bottom > 0 && r.top < innerHeight };
  });
  if (linkBox.visible) {
    await a.mouse.click(linkBox.x, linkBox.y);
    await waitFor(a, () => document.querySelector(".title-inline")?.value === "Welcome to Pensieve");
    check("one click on a [[link]] opens the note", true);
    await waitFor(a, () => !!document.querySelector('.topbar-actions button[title="Notes that link here"]'));
    check("the linked note shows its backlink", true);
    await a.screenshot({ path: `${SHOTS}/05-welcome.png` });
  } else {
    check("one click on a [[link]] opens the note", false, "link scrolled out of view");
  }

  await a.goBack();
  await waitFor(a, () => document.querySelector(".title-inline")?.value === "Chapter One");
  await sleep(600);
  const line2 = await a.evaluate(() => {
    const r = document.querySelector(".rt-block p").getBoundingClientRect();
    return { x: r.x, y: r.y + 12 };
  });
  // Writing a long text: the canvas follows the caret like a page scrolls.
  await a.mouse.click(line2.x + 40, line2.y);
  await a.waitForSelector('.rt-block[data-active="true"]');
  await a.evaluate(() => document.activeElement.editor?.commands.focus("end"));
  for (let i = 0; i < 30; i++) {
    await a.keyboard.press("Enter");
    await a.keyboard.type(`Line ${i} of a long chapter.`);
  }
  await sleep(400);
  const caretOk = await a.evaluate(() => {
    const sel = window.getSelection();
    const r = sel.getRangeAt(0).getBoundingClientRect();
    const h = document.querySelector(".canvas-host").getBoundingClientRect();
    return r.bottom > h.top && r.bottom < h.bottom;
  });
  check("the caret stays on screen while writing a long text", caretOk);
  await a.keyboard.press("Escape");
  await sleep(800);

  // Leaving a note right after opening it must never lose its content.
  const welcomeBlocksBefore = await a.evaluate((id) => window.__drawkey.store.get(id).scene.elements.length, welcomeId);
  await a.evaluate((id) => {
    history.pushState(null, "", `/n/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, welcomeId);
  await sleep(150);
  await a.goBack();
  await sleep(1500);
  const welcomeBlocksAfter = await a.evaluate((id) => window.__drawkey.store.get(id).scene.elements.filter((e) => !e.isDeleted).length, welcomeId);
  check("leaving a note immediately keeps its content", welcomeBlocksAfter === welcomeBlocksBefore && welcomeBlocksAfter > 0, `${welcomeBlocksBefore} -> ${welcomeBlocksAfter}`);

  // Old page-format notes become a single canvas.
  const migratedId = await a.evaluate(() => {
    const now = Date.now();
    const id = "legacy-note";
    window.__drawkey.store.put({
      id, kind: "note", type: "doc", title: "Legacy page", folderId: null, createdAt: now, updatedAt: now,
      doc: { type: "doc", content: [
        { type: "paragraph", content: [{ type: "text", text: "Old text" }] },
        { type: "drawing", attrs: { scene: { elements: [{ id: "d1", type: "freedraw", x: 10, y: 10, width: 50, height: 20, points: [[0, 0], [50, 20]], pressures: [], simulatePressure: true }] } } },
      ] },
      ink: { elements: [{ id: "i1", type: "freedraw", x: 0, y: 300, width: 40, height: 10, points: [[0, 0], [40, 10]], pressures: [], simulatePressure: true }] },
    });
    history.pushState(null, "", `/n/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
    return id;
  });
  await waitFor(a, (id) => window.__drawkey.store.get(id)?.type === "canvas", migratedId);
  const mig = await a.evaluate((id) => {
    const n = window.__drawkey.store.get(id);
    return { blocks: n.scene.elements.filter((e) => e.customData?.kind === "richtext").length, freedraw: n.scene.elements.filter((e) => e.type === "freedraw").length, doc: !!n.doc, ink: !!n.ink };
  }, migratedId);
  check("an old page-format note is converted to one canvas", mig.blocks === 1 && mig.freedraw === 2 && !mig.doc && !mig.ink, JSON.stringify(mig));
  await a.evaluate((id) => window.__drawkey.store.remove(id), migratedId);

  // Daily note via shortcut.
  await a.keyboard.down("Control");
  await a.keyboard.down("Shift");
  await a.keyboard.press("KeyD");
  await a.keyboard.up("Shift");
  await a.keyboard.up("Control");
  await waitFor(a, () => !!document.querySelector(".daily-arrows"));
  const daily = await a.evaluate(() => {
    const n = window.__drawkey.store.notes().find((x) => x.daily);
    const folder = window.__drawkey.store.get(n.folderId);
    const block = n.scene.elements.find((e) => e.customData?.kind === "richtext");
    return { title: n.title, folder: folder?.name, firstHeading: block.customData.doc.content[0].content[0].text };
  });
  check("today's note lives at a date link", /^\/n\/\d{4}-\d{2}-\d{2}$/.test(await a.evaluate(() => location.pathname)), await a.evaluate(() => location.pathname));
  check("Ctrl+Shift+D creates today's note from the template in Journal", daily.folder === "Journal" && daily.firstHeading === "Top 3 today", JSON.stringify(daily));
  await a.screenshot({ path: `${SHOTS}/05-daily.png` });

  // Command palette search finds text inside notes.
  await a.keyboard.down("Control");
  await a.keyboard.press("KeyK");
  await a.keyboard.up("Control");
  await a.waitForSelector(".palette input");
  await a.keyboard.type("bright cold");
  await sleep(200);
  const hit = await a.$eval(".palette-item", (e) => e.textContent);
  check("palette full-text search finds the chapter", hit.includes("Chapter One"), hit);
  await a.screenshot({ path: `${SHOTS}/06-palette.png` });
  await a.keyboard.press("Escape");

  // A sketch: blank canvas, pen ready.
  await clickText(a, ".nav-row", "New sketch");
  await a.waitForSelector(".canvas-host .excalidraw", { timeout: 15000 });
  await sleep(800);
  const penReady = await a.evaluate(() => /release when you're finished/.test(document.querySelector(".HintViewer")?.textContent ?? ""));
  check("a new sketch opens with the pen selected", penReady);
  await a.click(".title-inline");
  await a.keyboard.type("Act two map");
  await sleep(800);
  // Sync up.
  await a.evaluate(() => window.__drawkey.sync.syncNow());
  await waitFor(a, () => window.__drawkey.store.dirtyCount() === 0 && window.__drawkey.sync.getStatus().state === "idle", undefined, 20000);
  check("everything syncs to the server", true);

  // Typing and immediately closing/reloading the tab keeps the words.
  await a.evaluate((id) => {
    history.pushState(null, "", `/n/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, page1.id);
  await a.waitForSelector(".rt-block p");
  await sleep(800);
  const p0 = await a.evaluate(() => { const r = document.querySelector(".rt-block p").getBoundingClientRect(); return { x: r.right - 4, y: r.top + r.height / 2 }; });
  await a.mouse.click(p0.x, p0.y);
  await a.waitForSelector('.rt-block[data-active="true"]');
  await a.keyboard.press("End");
  await a.keyboard.type(" Last words before closing.");
  await a.reload({ waitUntil: "networkidle0" });
  await a.waitForSelector(".rt-block p", { timeout: 15000 });
  await sleep(500);
  const kept = await a.evaluate((id) => JSON.stringify(window.__drawkey.store.get(id).scene).includes("Last words before closing"), page1.id);
  check("text typed just before reloading the tab is kept", kept);
  const welcomeAfterReload = await a.evaluate((id) => window.__drawkey.store.get(id).scene.elements.filter((e) => !e.isDeleted).length, welcomeId);
  check("closing the tab never empties notes opened earlier", welcomeAfterReload === welcomeBlocksAfter && welcomeAfterReload > 0, `${welcomeBlocksAfter} -> ${welcomeAfterReload}`);

  // Stays signed in across reloads.
  await a.reload({ waitUntil: "networkidle0" });
  await a.waitForSelector(".sidebar", { timeout: 10000 });
  check("reload keeps you signed in (no password prompt)", !(await a.$(".auth-card")) && (await a.$eval(".sidebar", (e) => e.textContent)).includes(user));

  /* ------------------------------------------------------------ device B */
  const ctxB = await browser.createBrowserContext();
  const b = await ctxB.newPage();
  watch(b, "B");
  await b.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await b.goto(URL, { waitUntil: "networkidle0" });
  await b.waitForSelector(".sidebar", { timeout: 15000 });
  await b.evaluate(() => {
    history.pushState(null, "", "/settings/account");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await b.waitForSelector(".auth-inline form", { timeout: 10000 });
  await clickText(b, ".auth-inline .segmented button", "Sign in");
  await b.type('.auth-inline input[name="username"]', user.toUpperCase());
  await b.type('.auth-inline input[name="password"]', pass);
  await clickText(b, ".auth-inline button[type=submit]", "Sign in");
  await b.waitForSelector(".main", { timeout: 15000 });
  await waitFor(b, () => !!window.__drawkey);
  await waitFor(b, () => window.__drawkey.store.notes().some((n) => n.title === "Chapter One"), undefined, 15000);
  const onB = await b.evaluate(() => ({
    notes: window.__drawkey.store.notes().length,
    templates: window.__drawkey.store.templates().length,
    hasDrawing: JSON.stringify(window.__drawkey.store.notes().find((n) => n.title === "Chapter One")).split("freedraw").length - 1 === 2,
  }));
  check("a second device signs in and decrypts everything", onB.notes === 4 && onB.templates === 4 && onB.hasDrawing, JSON.stringify(onB));
  await b.screenshot({ path: `${SHOTS}/08-mobile-home.png` });

  await b.click(".menu-btn");
  await b.waitForSelector(".sidebar-shell.is-open");
  await sleep(300);
  await b.screenshot({ path: `${SHOTS}/09-mobile-drawer.png` });
  await b.evaluate(() => [...document.querySelectorAll(".tree-row")].find((r) => r.textContent.includes("Chapter One"))?.click());
  await b.waitForSelector(".rt-block");
  await sleep(800);
  await b.screenshot({ path: `${SHOTS}/10-mobile-doc.png` });

  // Edit on B, see it on A.
  await b.evaluate((id) => {
    const s = window.__drawkey.store;
    s.update(id, { title: "Chapter One (revised on phone)" });
  }, page1.id);
  await b.evaluate(() => window.__drawkey.sync.syncNow());
  await waitFor(b, () => window.__drawkey.store.dirtyCount() === 0, undefined, 15000);
  await a.evaluate(() => window.__drawkey.sync.syncNow());
  await waitFor(a, (id) => window.__drawkey.store.get(id)?.title === "Chapter One (revised on phone)", page1.id, 15000);
  check("an edit on the phone reaches the desktop", true);

  // Backup contents.
  const files = await a.evaluate(() => [...window.__drawkey.backup.vaultFiles().keys()]);
  check(
    "backup has markdown, excalidraw files and the restore copy",
    files.includes("pensieve-vault.json") && files.includes("Chapter One (revised on phone).md") && files.includes("Chapter One (revised on phone).excalidraw") && files.some((f) => f.startsWith("Journal/") && f.endsWith(".md")),
    files.join(" | "),
  );

  // Every settings tab renders.
  for (const tab of ["general", "daily", "templates", "backup", "account"]) {
    await a.evaluate((t) => {
      history.pushState(null, "", t === "general" ? "/settings" : `/settings/${t}`);
      dispatchEvent(new PopStateEvent("popstate"));
    }, tab);
    await waitFor(a, () => !!document.querySelector(".settings-body h1"));
    if (tab === "daily") await a.screenshot({ path: `${SHOTS}/12-settings-daily.png` });
    if (tab === "backup") await a.screenshot({ path: `${SHOTS}/13-settings-backup.png` });
  }
  const md = await a.evaluate(() => [...window.__drawkey.backup.vaultFiles()].find(([k]) => k === "Chapter One (revised on phone).md")?.[1] ?? "");
  check("canvas notes export their text as markdown", md.includes("- [ ] Outline the second act") && md.includes("[[Welcome to Pensieve]]") && md.includes("![[Chapter One (revised on phone).excalidraw]]"), md.slice(0, 200));
  const accountText = await a.$eval(".settings-body", (e) => e.textContent);
  check("settings tabs render (account shows the signed-in user)", accountText.includes(`Signed in as ${user}`));

  // Embeds: a link pasted on an empty line becomes a card; on the canvas, a card block.
  const pasteText = (sel, text) =>
    a.evaluate(
      (sel, text) => {
        const el = sel ? document.querySelector(sel) : document.body;
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      },
      sel,
      text,
    );
  await clickText(a, ".nav-row", "New note");
  await a.waitForSelector('.rt-block[data-active="true"] .ProseMirror');
  await a.keyboard.type("Watch later");
  await a.keyboard.press("Enter");
  await pasteText('.rt-block[data-active="true"] .ProseMirror', "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42");
  await pasteText('.rt-block[data-active="true"] .ProseMirror', "https://github.com/excalidraw/excalidraw");
  await waitFor(a, () => document.querySelectorAll(".rt-block .embed").length === 2);
  const ytThumb = await a.$eval(".embed--youtube .embed-cover img", (img) => img.getAttribute("src"));
  check("pasting a YouTube link makes a video card with its thumbnail", /ytimg|^data:image/.test(ytThumb ?? ""), ytThumb?.slice(0, 40));
  await a.keyboard.press("Escape");
  await sleep(400);
  const embedNoteId = await waitFor(a, () => window.__drawkey.store.notes().find((n) => JSON.stringify(n.scene).includes("dQw4w9WgXcQ"))?.id);
  const blocksBefore = await a.evaluate((id) => window.__drawkey.store.get(id).scene.elements.filter((e) => !e.isDeleted).length, embedNoteId);
  await a.mouse.move(1150, 600);
  await pasteText(null, "https://obsidian.md");
  await waitFor(a, () => document.querySelectorAll(".rt-block .embed").length === 3);
  await sleep(1200);
  const blocksAfter = await a.evaluate((id) => window.__drawkey.store.get(id).scene.elements.filter((e) => !e.isDeleted).length, embedNoteId);
  check("pasting a link on the canvas adds a card block there", blocksAfter === blocksBefore + 1, `${blocksBefore} -> ${blocksAfter}`);
  // Clicking play (without entering the block) swaps the still for the player.
  const cover = await a.$eval(".embed--youtube .embed-cover", (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await a.mouse.click(cover.x, cover.y);
  await waitFor(a, () => !!document.querySelector(".embed--youtube iframe[src*='youtube-nocookie.com/embed/dQw4w9WgXcQ']"));
  check("pressing play loads the privacy-mode player (start time kept)", await a.$eval(".embed--youtube iframe", (f) => f.src.includes("start=42")));
  const embedMd = await a.evaluate((id) => window.__drawkey.backup.noteMarkdown(window.__drawkey.store.get(id)), embedNoteId);
  check("embeds export as Obsidian-style markdown", embedMd.includes("](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42)") && embedMd.includes("![") && embedMd.includes("](https://github.com/excalidraw/excalidraw)"), embedMd.slice(0, 300));
  await a.screenshot({ path: `${SHOTS}/14-embeds.png` });

  // Sharing: an encrypted read-only link, optionally with a password.
  await a.evaluate((id) => history.pushState(null, "", `/n/${id}`) || dispatchEvent(new PopStateEvent("popstate")), page1.id);
  await a.waitForSelector(".share-btn");
  await a.click(".share-btn");
  await a.waitForSelector(".share-modal");
  await clickText(a, ".share-modal button", "Create link");
  await a.waitForSelector(".share-link", { timeout: 15000 });
  const shareUrl = await a.$eval(".share-link", (i) => i.value);
  check("sharing makes a link whose key stays in the #fragment", /\/s\/[A-Za-z0-9_-]{16,40}#[A-Za-z0-9_-]{40,}$/.test(shareUrl), shareUrl);
  const serverCopy = await a.evaluate(async (url) => (await fetch(`/api/shares/${url.split("/s/")[1].split("#")[0]}`)).text(), shareUrl);
  check("the server only holds ciphertext for the share", !serverCopy.includes("bright cold day") && !serverCopy.includes("Chapter One"));
  const ctxC = await browser.createBrowserContext();
  const c = await ctxC.newPage();
  watch(c, "C");
  await c.setViewport({ width: 1280, height: 800 });
  await c.goto(shareUrl, { waitUntil: "networkidle0" });
  await c.waitForSelector(".share-title", { timeout: 15000 });
  await c.waitForSelector(".rt-block p");
  const viewed = await c.evaluate(() => ({ title: document.querySelector(".share-title").textContent, text: document.querySelector(".rt-block").textContent, sidebar: !!document.querySelector(".sidebar") }));
  check("anyone with the link sees the note, read-only, no account", viewed.title.startsWith("Chapter One") && viewed.text.includes("bright cold day") && !viewed.sidebar, JSON.stringify(viewed).slice(0, 120));
  await c.screenshot({ path: `${SHOTS}/15-shared.png` });

  await a.click(".share-more summary");
  await a.type(".share-password input", "harbor lights");
  await clickText(a, ".share-password button", "Save");
  await waitFor(a, () => document.querySelector(".share-status")?.textContent.includes("Password protected"), undefined, 15000);
  await c.reload({ waitUntil: "networkidle0" });
  await c.waitForSelector('.share-gate input[type="password"]');
  await c.type('.share-gate input[type="password"]', "wrong one");
  await c.click('.share-gate button[type="submit"]');
  await waitFor(c, () => document.querySelector(".share-gate .form-error")?.textContent.includes("Wrong password"));
  await c.click('.share-gate input[type="password"]', { clickCount: 3 });
  await c.type('.share-gate input[type="password"]', "harbor lights");
  await c.click('.share-gate button[type="submit"]');
  await c.waitForSelector(".share-title", { timeout: 15000 });
  check("a password-protected link asks for the password, and rejects a wrong one", true);

  await clickText(a, ".share-modal button", "Stop sharing");
  await waitFor(a, () => !document.querySelector(".share-link"), undefined, 15000);
  await clickText(a, ".share-modal button", "Cancel");
  await c.reload({ waitUntil: "networkidle0" });
  await waitFor(c, () => document.querySelector(".form-error")?.textContent.includes("sharing was turned off"));
  check("stopping sharing kills the link", true);
  await ctxC.close();

  // Dark mode screenshot.
  await a.evaluate(() => {
    const s = window.__drawkey.store;
    s.put({ ...s.settings(), theme: "dark" });
  });
  await a.evaluate((id) => history.pushState(null, "", `/n/${id}`) || dispatchEvent(new PopStateEvent("popstate")), page1.id);
  await sleep(1200);
  await a.screenshot({ path: `${SHOTS}/11-dark-doc.png` });
} catch (error) {
  failed++;
  console.log("FAIL  harness error —", error.message);
} finally {
  if (errors.length) {
    console.log("\nPage errors:");
    for (const e of [...new Set(errors)].slice(0, 15)) console.log("  ", e);
  }
  await browser.close();
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
}
