import puppeteer from "puppeteer-core";

const CHROME = "/usr/bin/google-chrome";
const URL = "http://127.0.0.1:5173";

const results = [];
let failed = 0;
const pageErrors = [];

function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(page, fn, timeout = 5000, label = "condition") {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await page.evaluate(fn);
    if (last) return last;
    await sleep(60);
  }
  throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(last)})`);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const page = await browser.newPage();
page.on("pageerror", (e) => pageErrors.push(e.stack || e.message));
await page.setViewport({ width: 1440, height: 900 });
await page.goto(URL, { waitUntil: "networkidle0" });

await waitFor(page, () => !!window.__drawkey, 8000, "app boot");

// The app now boots behind a password gate, and creating a document needs the
// control plane. Fail loudly rather than letting every later assertion fail
// for an unrelated reason.
const apiReachable = await fetch("http://127.0.0.1:8787/api/docs/__probe__")
  .then((r) => r.ok || r.status === 404)
  .catch(() => false);
if (!apiReachable) {
  console.error(
    "FAIL  control plane is not reachable on :8787 — start it with `npm run worker:dev`",
  );
  await browser.close();
  process.exit(1);
}

// Expose the selectors so page.evaluate() callbacks can use them.
await page.evaluate(() => {
  window.__first = ".rt-block .ProseMirror";
  window.__active = '.rt-block[data-active="true"] .ProseMirror';
});

const activeEditor = '.rt-block[data-active="true"] .ProseMirror';
const firstEditor = ".rt-block .ProseMirror";

/* ----------------------------------------------------------- through the gate */

const gateForm = await page.$(".gate");
check("app boots behind a password gate", !!gateForm);

// Leave nothing out: this document gets both keys, so the read-only tier can
// be exercised against a real document later rather than a fixture.
await page.type('.gate input[name="editPassword"]', "harness-edit-pass");
await page.type('.gate input[name="viewPassword"]', "harness-view-pass");

const beforeCreate = await page.evaluate(() => document.querySelectorAll(".rt-block").length);
check("canvas is inert behind the gate", beforeCreate === 0, `${beforeCreate} blocks`);

await page.click(".gate-submit");
await waitFor(page, () => !!window.__drawkey.session(), 8000, "document created");

const unlocked = await page.evaluate(() => ({
  session: window.__drawkey.session(),
  url: window.location.pathname,
  gateGone: !document.querySelector(".gate"),
}));
check("created document reports edit capability", unlocked.session?.capability === "edit", JSON.stringify(unlocked.session));
check("URL carries the memorable link", /^\/d\/[a-z0-9-]+$/.test(unlocked.url), unlocked.url);
check("gate dismissed once unlocked", unlocked.gateGone);

const pasteIntoActive = async (payload) => {
  await page.evaluate((p) => {
    const pm = document.querySelector('.rt-block[data-active="true"] .ProseMirror');
    const dt = new DataTransfer();
    if (p.text) dt.setData("text/plain", p.text);
    dt.setData("text/html", p.html ?? "");
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, payload);
  await sleep(450);
};

/* ---------------------------------------------------------------- layout */

const layout = await page.evaluate(() => {
  const host = document.querySelector(".canvas-host");
  const hostRect = host.getBoundingClientRect();
  const roots = [...host.children].filter((el) => el !== document.querySelector(".rich-layer"));
  const rootRect = roots[0]?.getBoundingClientRect();
  return {
    vw: window.innerWidth,
    vh: window.innerHeight,
    host: { w: hostRect.width, h: hostRect.height },
    root: rootRect ? { w: rootRect.width, h: rootRect.height } : null,
    canvasCount: host.querySelectorAll("canvas").length,
  };
});

check(
  "canvas host fills the viewport",
  Math.abs(layout.host.w - layout.vw) < 2 && Math.abs(layout.host.h - layout.vh) < 2,
  JSON.stringify(layout.host),
);
check(
  "Excalidraw root fills the host",
  !!layout.root && Math.abs(layout.root.w - layout.host.w) < 2 && Math.abs(layout.root.h - layout.host.h) < 2,
  JSON.stringify(layout.root),
);
check("Excalidraw mounted a canvas", layout.canvasCount >= 1, `${layout.canvasCount} canvases`);

/* ---------------------------------------------------------- create a block */

// Read the seed slot in the same tick as the click. `createBlock(false)` has
// no `await` before `updateScene`, so the element is written synchronously;
// waiting for the editor to mount instead would race that editor's own
// initial report, which fills the slot within milliseconds.
const seedSlot = await page.evaluate(() => {
  [...document.querySelectorAll(".btn-primary")][0].click();
  const el = window.__drawkey
    .api()
    .getSceneElements()
    .find((e) => e.customData?.kind === "richtext");
  return el ? { hasDoc: Object.prototype.hasOwnProperty.call(el.customData, "doc"), doc: el.customData.doc } : null;
});

await waitFor(
  page,
  () =>
    document.querySelectorAll(".rt-block").length === 1 &&
    !!document.querySelector(".rt-block .ProseMirror"),
  5000,
  "block mount",
);

const created = await page.evaluate(() => {
  const api = window.__drawkey.api();
  const elements = api.getSceneElements();
  const state = api.getAppState();
  const block = document.querySelector(".rt-block");
  const r = block.getBoundingClientRect();
  const host = document.querySelector(".canvas-host").getBoundingClientRect();
  const el = elements.find((e) => e.customData?.kind === "richtext");
  return {
    elementCount: elements.length,
    richtextCount: elements.filter((e) => e.customData?.kind === "richtext").length,
    element: el ? { x: el.x, y: el.y, w: el.width, h: el.height, doc: el.customData.doc } : null,
    screenLeft: r.left - host.left,
    screenTop: r.top - host.top,
    expectedLeft: (el.x + state.scrollX) * state.zoom.value,
    expectedTop: (el.y + state.scrollY) * state.zoom.value,
    activeId: window.__drawkey.activeId(),
    focused: document.activeElement?.classList?.contains("ProseMirror"),
    focusedType: document.activeElement?.getAttribute("data-type"),
  };
});

check("exactly one element after create", created.elementCount === 1, `${created.elementCount}`);
check("element tagged as rich text", created.richtextCount === 1);
check(
  "new block starts with doc:null (seed slot)",
  seedSlot !== null && seedSlot.hasDoc && seedSlot.doc === null,
  JSON.stringify(seedSlot),
);
check(
  "block lands where we computed it",
  Math.abs(created.screenLeft - created.expectedLeft) < 2 && Math.abs(created.screenTop - created.expectedTop) < 2,
  `got ${created.screenLeft},${created.screenTop} want ${created.expectedLeft},${created.expectedTop}`,
);
check("block auto-enters edit mode", created.activeId !== null, String(created.activeId));
check("ProseMirror is focused on create", created.focused, `data-type=${created.focusedType}`);
check('editor carries data-type="wysiwyg"', created.focusedType === "wysiwyg");

/* ---------------------------------------------------------------- typing */

await page.keyboard.type("Hello world");
await sleep(400);

const typed = await page.evaluate(() => {
  const api = window.__drawkey.api();
  const elements = api.getSceneElements();
  return {
    pmText: document.querySelector(window.__first)?.textContent ?? "",
    elements: elements.map((e) => ({ type: e.type, kind: e.customData?.kind })),
    doc: elements.find((e) => e.customData?.kind === "richtext")?.customData?.doc ?? null,
  };
});

check("typed text appears in the block", typed.pmText.includes("Hello world"), typed.pmText);
check(
  "typing did not create Excalidraw elements",
  typed.elements.every((e) => e.kind === "richtext"),
  JSON.stringify(typed.elements),
);
check("doc committed back onto the element", JSON.stringify(typed.doc ?? "").includes("Hello world"));

// The real keyboard-isolation assertion: `r` and `f` are Excalidraw tool
// shortcuts. They must land in the editor while the tool stays put.
await page.keyboard.press("KeyR");
await page.keyboard.press("KeyF");
await sleep(250);
const afterShortcuts = await page.evaluate(() => ({
  tool: window.__drawkey.api().getAppState().activeTool?.type,
  text: document.querySelector(window.__first)?.textContent ?? "",
}));
check(
  "r/f reach the editor; Excalidraw tool stays on selection",
  afterShortcuts.tool === "selection" && afterShortcuts.text.includes("Hello worldrf"),
  JSON.stringify(afterShortcuts),
);

await page.keyboard.press("Backspace");
await sleep(300);
const afterBackspace = await page.evaluate(() => ({
  count: window.__drawkey.api().getSceneElements().length,
  text: document.querySelector(window.__first)?.textContent ?? "",
}));
check(
  "Backspace edits text instead of deleting the element",
  afterBackspace.count === 1 && afterBackspace.text === "Hello worldr",
  JSON.stringify(afterBackspace),
);

/* ------------------------------------------- single-paragraph paste (inline) */

await pasteIntoActive({ text: " and a tail" });
const inlinePaste = await page.evaluate(() => {
  const pm = document.querySelector(window.__active);
  return { paragraphs: pm.querySelectorAll("p").length, html: pm.innerHTML };
});
check(
  "a plain sentence pastes inline (no spurious paragraph split)",
  inlinePaste.paragraphs === 1 && inlinePaste.html.includes("Hello worldr and a tail"),
  inlinePaste.html,
);

// The subtle one. Prose paste must NOT go through markdown-it: that path
// strips leading whitespace, so " and a tail" would arrive as "and a tail".
const inlineText = await page.evaluate(
  () => document.querySelector(window.__active).textContent,
);
check(
  "plain prose paste keeps its exact whitespace",
  inlineText === "Hello worldr and a tail",
  JSON.stringify(inlineText),
);

/* -------------------------------------------------------- markdown paste */

await pasteIntoActive({
  text: "# Title\n\n- alpha\n- beta\n\n**bold** and a [link](https://example.com)",
});
await sleep(300);

const pasted = await page.evaluate(() => {
  const pm = document.querySelector(window.__active);
  const firstP = pm.querySelector("p");
  return {
    html: pm.innerHTML,
    h1: pm.querySelectorAll("h1").length,
    li: pm.querySelectorAll("li").length,
    strong: pm.querySelectorAll("strong").length,
    link: pm.querySelector("a")?.getAttribute("href") ?? null,
    firstPText: firstP?.textContent ?? "",
    h1InsideP: !!pm.querySelector("p h1"),
    markdown: document.querySelector(".inspector-body")?.textContent ?? "",
  };
});

check("pasted markdown became a real heading", pasted.h1 >= 1, pasted.html.slice(0, 300));
check("heading is not swallowed into the preceding paragraph", !pasted.h1InsideP && pasted.firstPText === "Hello worldr and a tail",
  `firstP=${JSON.stringify(pasted.firstPText)}`);
check("pasted markdown rendered a list", pasted.li >= 2, `${pasted.li} li`);
check("pasted markdown rendered emphasis", pasted.strong >= 1);
check("pasted markdown rendered a link", pasted.link === "https://example.com", String(pasted.link));
check(
  "inspector shows round-tripped markdown",
  pasted.markdown.includes("# Title") && pasted.markdown.includes("[link](https://example.com)"),
  JSON.stringify(pasted.markdown),
);

/* ------------------------------------------------------------ auto-height */

const beforeGrow = await page.evaluate(() => window.__drawkey.api().getSceneElements()[0].height);
await page.evaluate(() => document.querySelector(window.__active).focus());
await page.keyboard.down("Control");
await page.keyboard.press("End");
await page.keyboard.up("Control");
for (let i = 0; i < 6; i++) {
  await page.keyboard.press("Enter");
  await page.keyboard.type(`line ${i} of a longer writing block that should force the card to grow`);
}
await sleep(600);
const afterGrow = await page.evaluate(() => {
  const el = window.__drawkey.api().getSceneElements()[0];
  const pm = document.querySelector(window.__active);
  return { height: el.height, offsetHeight: pm.offsetHeight };
});
check(
  "block grows to fit its content",
  afterGrow.height > beforeGrow,
  `${beforeGrow} -> ${afterGrow.height} (pm offsetHeight ${afterGrow.offsetHeight})`,
);

/* --------------------------------------------------------- exit + readonly */

await page.keyboard.press("Escape");
await sleep(400);
const exited = await page.evaluate(() => ({
  activeId: window.__drawkey.activeId(),
  pointerEvents: getComputedStyle(document.querySelector(".rt-block")).pointerEvents,
  blockCount: window.__drawkey.api().getSceneElements().length,
}));
check("Escape leaves edit mode", exited.activeId === null, String(exited.activeId));
check("inactive block is click-through", exited.pointerEvents === "none", exited.pointerEvents);
check("Escape did not delete the block", exited.blockCount === 1, `${exited.blockCount}`);

/* ------------------------------------------------------ double-click enters */

const box = await page.evaluate(() => {
  const r = document.querySelector(".rt-block").getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await page.mouse.click(box.x, box.y, { clickCount: 2 });
await sleep(400);
const reopened = await page.evaluate(() => ({
  activeId: window.__drawkey.activeId(),
  focused: document.activeElement?.classList?.contains("ProseMirror"),
  text: document.querySelector(window.__first)?.textContent ?? "",
}));
check("double-click re-enters edit mode", reopened.activeId !== null, String(reopened.activeId));
check("editor refocused on double-click", reopened.focused);
check("content survived the round trip", reopened.text.includes("Hello worldr"), reopened.text.slice(0, 90));

await page.mouse.click(400, 830);
await sleep(400);
const clickAway = await page.evaluate(() => ({
  activeId: window.__drawkey.activeId(),
  count: window.__drawkey.api().getSceneElements().length,
}));
check("clicking the canvas exits edit mode", clickAway.activeId === null, String(clickAway.activeId));
check("clicking the canvas did not delete the block", clickAway.count === 1, `${clickAway.count}`);

/* ------------------------------------------------------------- zoom sync */

await page.evaluate(() => {
  window.__drawkey.api().updateScene({ appState: { zoom: { value: 2 } } });
});
await sleep(400);
const zoomed = await page.evaluate(() => {
  const el = window.__drawkey.api().getSceneElements()[0];
  const state = window.__drawkey.api().getAppState();
  const host = document.querySelector(".canvas-host").getBoundingClientRect();
  const r = document.querySelector(".rt-block").getBoundingClientRect();
  return {
    zoom: state.zoom.value,
    got: { left: r.left - host.left, top: r.top - host.top },
    want: { left: (el.x + state.scrollX) * state.zoom.value, top: (el.y + state.scrollY) * state.zoom.value },
    widthRatio: r.width / (el.width * state.zoom.value),
    // `overflow: hidden` would make this layer a scroll container, and the
    // browser scrolls it to reveal a caret that grew off-screen. That drift
    // shifts every block relative to the canvas, so pin it directly.
    layerScrollTop: document.querySelector(".rich-layer").scrollTop,
  };
});
check(
  "overlay tracks zoom",
  Math.abs(zoomed.got.left - zoomed.want.left) < 3 &&
    Math.abs(zoomed.got.top - zoomed.want.top) < 3 &&
    Math.abs(zoomed.widthRatio - 1) < 0.02,
  JSON.stringify(zoomed),
);
check("overlay layer can never scroll out of alignment", zoomed.layerScrollTop === 0, `${zoomed.layerScrollTop}`);

/* -------------------------------------------------- second block isolation */

await page.evaluate(() => [...document.querySelectorAll(".btn-primary")][0].click());
await sleep(600);
const twoBlocks = await page.evaluate(() => ({
  blocks: document.querySelectorAll(".rt-block").length,
  active: window.__drawkey.activeId(),
  elements: window.__drawkey.api().getSceneElements().length,
  pmContents: [...document.querySelectorAll(".ProseMirror")].map((p) => p.textContent),
}));
check("second block created", twoBlocks.blocks === 2 && twoBlocks.elements === 2, JSON.stringify(twoBlocks));
check("the new block is the active one", twoBlocks.active !== null);
check(
  "the two editors keep separate content",
  twoBlocks.pmContents.filter((t) => t.includes("Hello worldr")).length === 1,
  JSON.stringify(twoBlocks.pmContents.map((t) => t.slice(0, 30))),
);

/* --------------------------------------------------- Shift+V raw markdown */

// Shift+V is the standard "paste without formatting" escape hatch. It must
// bypass the markdown parser entirely and land as literal text.
await page.keyboard.down("Shift");
await pasteIntoActive({ text: "# Not a heading\n\n- not a list" });
await page.keyboard.up("Shift");
await sleep(250);
const shiftPaste = await page.evaluate(() => {
  const pm = document.querySelector(window.__active);
  return { text: pm.textContent ?? "", headings: pm.querySelectorAll("h1,h2,h3").length };
});
check(
  "Shift+V pastes markdown verbatim (no parsing)",
  shiftPaste.headings === 0 && shiftPaste.text.includes("# Not a heading"),
  JSON.stringify(shiftPaste),
);

/* ---------------------------------------------- heuristics: prose is prose */

// Words joined by underscores are everywhere in real prose and code. Treating
// them as emphasis would corrupt ordinary pastes, so this is a regression lock
// on the heuristic, not just a unit detail.
await page.evaluate(() => {
  const pm = document.querySelector(window.__active);
  pm.focus();
  const range = document.createRange();
  range.selectNodeContents(pm);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
});
await pasteIntoActive({ text: "the file_name and snake_case values" });
await sleep(250);
const underscorePaste = await page.evaluate(() => {
  const pm = document.querySelector(window.__active);
  return {
    text: pm.textContent ?? "",
    em: pm.querySelectorAll("em,i").length,
  };
});
check(
  "prose with underscores is not mistaken for emphasis",
  underscorePaste.em === 0 && underscorePaste.text.includes("file_name"),
  JSON.stringify(underscorePaste),
);

/* ------------------------------------------------------- save and reload */

// The promise the product makes: edit it, come back to the link, and it is
// still there. Waiting on the revision is the only honest way to know the
// save actually reached the server rather than merely being scheduled.
await waitFor(
  page,
  () => window.__drawkey.saveState() === "saved" && window.__drawkey.session().revision >= 2,
  15000,
  "autosave",
);
const beforeReload = await page.evaluate(() => ({
  slug: window.__drawkey.session().slug,
  revision: window.__drawkey.session().revision,
  text: document.querySelector(".rt-block .ProseMirror")?.textContent ?? "",
  headings: document.querySelectorAll(".rt-block .ProseMirror h1").length,
  lists: document.querySelectorAll(".rt-block .ProseMirror ul").length,
}));
check("edits autosaved to the server", beforeReload.revision >= 2, `revision ${beforeReload.revision}`);

await page.goto(`${URL}/d/${beforeReload.slug}`, { waitUntil: "networkidle0" });
await waitFor(page, () => !!window.__drawkey, 8000, "app boot on reload");

const gateOnReload = await page.evaluate(() => ({
  promptIsOpen: !!document.querySelector(".gate"),
  title: document.querySelector(".gate-title")?.textContent ?? "",
  // Nothing may render before the password arrives.
  blocks: document.querySelectorAll(".rt-block").length,
}));
check("reloading the link returns to a password prompt", gateOnReload.promptIsOpen);
check("gate asks to open rather than create", /open/i.test(gateOnReload.title), gateOnReload.title);
check("nothing is revealed before unlocking", gateOnReload.blocks === 0, `${gateOnReload.blocks} blocks`);

await page.type('.gate input[type="password"]', "harness-edit-pass");
await page.click(".gate-submit");
await waitFor(page, () => !!window.__drawkey.session(), 15000, "document reopened");

// Sit past the save debounce first: a redundant write is scheduled on load,
// and checking too early would miss it landing a moment later.
await sleep(2500);

const afterReload = await page.evaluate(() => ({
  session: window.__drawkey.session(),
  text: document.querySelector(".rt-block .ProseMirror")?.textContent ?? "",
  headings: document.querySelectorAll(".rt-block .ProseMirror h1").length,
  lists: document.querySelectorAll(".rt-block .ProseMirror ul").length,
}));

check(
  "reopened the same document",
  afterReload.session?.slug === beforeReload.slug,
  `${afterReload.session?.slug} vs ${beforeReload.slug}`,
);
check("reopened with edit rights", afterReload.session?.capability === "edit");
check(
  "reopening does not rewrite the document",
  afterReload.session?.revision === beforeReload.revision,
  `revision ${beforeReload.revision} -> ${afterReload.session?.revision}`,
);
check(
  "written content survived the round trip through encryption",
  afterReload.text === beforeReload.text && afterReload.text.length > 40,
  `${afterReload.text.length} chars`,
);
check(
  "rich structure survived, not just plain text",
  afterReload.headings === beforeReload.headings && afterReload.lists === beforeReload.lists,
  JSON.stringify({ before: beforeReload, after: afterReload }),
);

/* ------------------------------------------------------------- view tier */

// The same document opened with the read-only password: readable, visibly
// read-only, and structurally incapable of producing a write. This is the
// tier the second password exists for, so it gets exercised against a real
// document rather than a fixture.
await page.goto(`${URL}/d/${beforeReload.slug}`, { waitUntil: "networkidle0" });
await waitFor(page, () => !!window.__drawkey, 8000, "app boot for view password");
await page.type('.gate input[type="password"]', "harness-view-pass");
await page.click(".gate-submit");
await waitFor(page, () => !!window.__drawkey.session(), 15000, "document opened read-only");

// Sit past the save debounce so a stray write would have time to land.
await sleep(2500);

const viewer = await page.evaluate(() => {
  const block = document.querySelector(".rt-block");
  const r = block.getBoundingClientRect();
  return {
    session: window.__drawkey.session(),
    text: document.querySelector(".rt-block .ProseMirror")?.textContent ?? "",
    headings: document.querySelectorAll(".rt-block .ProseMirror h1").length,
    lists: document.querySelectorAll(".rt-block .ProseMirror ul").length,
    createDisabled: document.querySelector(".btn-primary")?.disabled ?? null,
    box: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
  };
});

check(
  "view password opens the document as read-only",
  viewer.session?.capability === "view",
  JSON.stringify(viewer.session),
);
check(
  "a viewer can read the content, structure included",
  viewer.text.length > 40 &&
    viewer.headings === beforeReload.headings &&
    viewer.lists === beforeReload.lists,
  `${viewer.text.length} chars, ${viewer.headings} h1, ${viewer.lists} ul`,
);
check("create is disabled for a viewer", viewer.createDisabled === true, String(viewer.createDisabled));

// The real test of read-only: the gesture that normally hands over an editor
// must do nothing at all.
await page.mouse.click(viewer.box.x, viewer.box.y, { clickCount: 2 });
await sleep(600);
const viewerAttempt = await page.evaluate(() => ({
  activeId: window.__drawkey.activeId(),
  focused: document.activeElement?.classList?.contains("ProseMirror"),
}));
check(
  "double-click does not open the editor for a viewer",
  viewerAttempt.activeId === null && !viewerAttempt.focused,
  JSON.stringify(viewerAttempt),
);

check(
  "a viewer cannot change the revision",
  viewer.session?.revision === beforeReload.revision,
  `${beforeReload.revision} -> ${viewer.session?.revision}`,
);

// A wrong password must not open it, and must not look like a crash.
await page.goto(`${URL}/d/${beforeReload.slug}`, { waitUntil: "networkidle0" });
await waitFor(page, () => !!window.__drawkey, 8000, "app boot for wrong password");
await page.type('.gate input[type="password"]', "definitely-wrong");
await page.click(".gate-submit");
await sleep(2500);
const rejected = await page.evaluate(() => ({
  error: document.querySelector(".gate-error")?.textContent ?? "",
  blocks: document.querySelectorAll(".rt-block").length,
  stillGated: !!document.querySelector(".gate"),
}));
check("a wrong password is refused with a clear message", /password/i.test(rejected.error), rejected.error);
check("a wrong password reveals nothing", rejected.blocks === 0 && rejected.stillGated);

/* ------------------------------------------------------------ runtime health */

check("no uncaught page errors", pageErrors.length === 0, pageErrors[0] ?? "");

await browser.close();

console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed) {
  console.log("FAILURES:");
  for (const r of results.filter((x) => !x.ok)) console.log(`  - ${r.name}: ${r.detail}`);
}
process.exit(failed ? 1 : 0);
