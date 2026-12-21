"use strict";
// Exercise the deployed ReaderView with an in-memory Obsidian host. This is
// deliberately not a pixel/layout assertion against native Obsidian.
const assert = require("node:assert/strict");
const test = require("node:test");
const Module = require("node:module");

class Element {
  constructor(doc, tag) {
    this.ownerDocument = doc; this.tagName = tag.toUpperCase();
    this.dataset = {}; this.attrs = {}; this.children = []; this.events = new Map();
    this.scrollTop = 0; this.hidden = false; this.style = { setProperty() {} };
    this.classList = new Set();
    this.classList.remove = name => this.classList.delete(name);
    this.classList.toggle = (name, on) => on ? this.classList.add(name) : this.classList.delete(name);
  }
  get isConnected() { return this.ownerDocument.root === this || !!this.parentElement?.isConnected; }
  get visible() { return this.isConnected && !this.hidden && (!this.parentElement || this.parentElement.visible); }
  get textContent() { return (this.text || "") + this.children.map(child => child.textContent).join(""); }
  set textContent(value) { this.replaceChildren(); this.text = String(value); }
  set innerHTML(_) { throw Error("Untrusted exercise content must never be parsed as HTML"); }
  appendChild(child) { child.remove(); this.children.push(child); child.parentElement = this; return child; }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = null;
  }
  replaceChildren() { for (const child of [...this.children]) child.remove(); this.text = ""; }
  getBoundingClientRect() { return { top: 0, width: this.visible ? 288 : 0, height: this.visible ? 350 : 0 }; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  querySelectorAll() { return []; } // fixture chapters have no images or segment markers
  focus() { this.ownerDocument.activeElement = this; }
  select() { this.selected = true; }
  addEventListener(type, handler) {
    if (!this.events.has(type)) this.events.set(type, new Set());
    this.events.get(type).add(handler);
  }
  removeEventListener(type, handler) { this.events.get(type)?.delete(handler); }
  dispatch(type, props = {}) {
    const event = { target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...props };
    return Promise.all([...this.events.get(type) || []].map(handler => handler(event)));
  }
}
class Component {
  constructor() { this.events = []; }
  addChild(child) { return child; }
  removeChild(child) { child.events.forEach(remove => remove()); }
  registerDomEvent(el, type, handler) {
    el.addEventListener(type, handler);
    this.events.push(() => el.removeEventListener(type, handler));
  }
}
const obsidian = {
  Component, Plugin: class {}, Modal: class {}, Notice: class {},
  ItemView: class extends Component {
    constructor(leaf) { super(); this.app = leaf.app; this.contentEl = leaf.doc.root; }
    async setState() {}
  },
  normalizePath: path => path.replace(/\\/g, "/").replace(/\/+/g, "/"),
  MarkdownRenderer: { render: (app, ...args) => app.render(...args) }
};
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  return name === "obsidian" ? obsidian : originalLoad.call(this, name, ...args);
};
let Reader;
try { Reader = require("./main.js"); } finally { Module._load = originalLoad; }
const { ReaderView, validBook, resolveUnit, migrateLibraryData } = Reader._testing;
const bookPath = "Demo/Book A", other = "Demo/Book B";
const q = { ask: "情境 <b>甲</b>", check: "只在首答后可见", retry: "换成情境乙", compare: "只在两次作答后可见" };
const answer = "<em>我选甲</em>", reason = "一段理由\n下一行理由";
function manifest(path, exercise = q) {
  return { title: path.split("/").pop(), bookPath: path, units: [
    { id: "a", title: "第一章", path: path + "/正文/01 甲.md", guidePath: path + "/guide.md", practice: exercise },
    { id: "b", title: "第二章", path: path + "/正文/02 乙.md", practice: q },
    { id: "c", title: "无题", path: path + "/正文/03 丙.md" }
  ] };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function find(el, predicate) {
  if (predicate(el)) return el;
  for (const child of el.children) { const match = find(child, predicate); if (match) return match; }
}
function control(panel, label) {
  const match = find(panel, el => el.attrs["aria-label"] === label);
  assert(match, "Missing control " + label);
  return match;
}
function input(el, value) { el.value = value; return el.dispatch("input"); }
function host(t) {
  const clipboard = [], saves = [], rendered = [], views = [];
  const books = new Map([[bookPath, manifest(bookPath)], [other, manifest(other)]]);
  const vault = {
    adapter: { read: async path => JSON.stringify(books.get(path.slice(0, -"/Assets/Reader/book.json".length))) },
    getAbstractFileByPath: path => path.endsWith(".md") || path.endsWith("/book.json") ? { path, extension: path.split(".").pop() } : null,
    read: async file => file.path.endsWith("/guide.md") ? "解说内容" : "本章正文"
  };
  const plugin = new Reader();
  plugin.app = { vault, render: async (text, article) => { rendered.push(text); article.textContent = text; } };
  plugin.libraryData = migrateLibraryData({}, bookPath);
  plugin.queueSave = plugin.flushSave = () => { saves.push(JSON.stringify(plugin.libraryData)); };
  function makeView() {
    const doc = {
      createElement: tag => new Element(doc, tag),
      defaultView: { navigator: { clipboard: { writeText: async text => clipboard.push(text) } } }
    };
    doc.root = doc.createElement("div");
    const view = new ReaderView({ app: plugin.app, doc }, plugin);
    views.push(view); return view;
  }
  t.after(async () => { for (const view of views) if (!view.closed) await view.onClose(); });
  return { plugin, books, clipboard, saves, rendered, makeView, view: makeView() };
}
async function opened(t) {
  const f = host(t); await f.view.onOpen();
  assert.equal(f.view.unit?.id, "a"); assert(!f.view.chapterLoadFailed);
  assert.equal(f.view.practiceSession, null);
  assert(!f.view.shell.textContent.includes(q.ask), "Reading does not show the exercise");
  return f;
}
async function enter(view) {
  await view.practiceButton.dispatch("click");
  assert(view.practiceSession?.panel.visible); assert(!view.scrollEl.visible); assert(!view.sidebar.visible);
  return view.practiceSession.panel;
}
test("Exercise fields are optional, plain, complete, and separate from chapter paths", () => {
  for (const key of Object.keys(q)) {
    for (const bad of [undefined, null, "", " \t\n ", 7, ["text"], {}]) {
      const book = validBook(manifest(bookPath, { ...q, [key]: bad }));
      assert(!book.units[0].practice); assert.deepEqual(book.units[1].practice, q);
    }
  }
  const book = validBook(manifest(bookPath, { ...q, secret: "ignored" }));
  assert.deepEqual(book.units[0].practice, q);
  for (const ref of ["b", "正文/02 乙.md", "正文\\02 乙", bookPath + "/正文/02 乙.md"]) {
    assert.equal(resolveUnit(book, ref), book.units[1]);
  }
  for (const ref of ["../正文/02 乙", "/正文/02 乙", "02 乙.md", other + "/正文/02 乙.md"]) assert(!resolveUnit(book, ref));
  book.units[2].path = book.units[1].path;
  assert(!resolveUnit(book, "正文/02 乙"), "An ambiguous chapter path is never guessed");
});
test("Two explicit reveals, empty input, stale events, keyboard and plain text copy", async t => {
  const { view, rendered, clipboard, saves } = await opened(t);
  const panel = await enter(view);
  const click = label => control(panel, label).dispatch("click");
  const first = control(panel, "锁定首答，查看提示");
  const a = control(panel, "你的判断"), r = control(panel, "你的理由");
  const record = view.practiceSession.record;
  assert(panel.textContent.includes(q.ask));
  for (const hidden of [q.check, q.retry, q.compare]) assert(!panel.textContent.includes(hidden));
  assert.equal(clipboard.length, 0);
  await input(a, " \n "); await first.dispatch("click"); assert.equal(panel.ownerDocument.activeElement, a);
  await input(a, answer); await first.dispatch("click"); assert.equal(panel.ownerDocument.activeElement, r);
  await input(r, reason);
  await r.dispatch("keydown", { key: "Enter", ctrlKey: true, isComposing: true });
  await r.dispatch("keydown", { key: "Enter" });
  assert.equal(record.attempts.length, 0);
  await click("复制记录");
  assert(clipboard[0].includes("草稿") && clipboard[0].includes(answer));
  for (const hidden of [q.check, q.retry, q.compare]) assert(!clipboard[0].includes(hidden));
  await r.dispatch("keydown", { key: "Enter", ctrlKey: true });
  await first.dispatch("click"); await input(a, "late");
  assert.equal(record.attempts.length, 1); assert(Object.isFrozen(record.attempts[0]));
  for (const shown of [answer, reason, q.check, q.retry]) assert(panel.textContent.includes(shown));
  assert(!panel.textContent.includes(q.compare)); assert(!panel.textContent.includes("late"));
  await click("复制记录"); assert(!clipboard[1].includes(q.compare)); assert(clipboard[1].includes(q.check));
  await click("锁定再答，查看对照"); assert.equal(record.attempts.length, 1);
  const secondAnswer = control(panel, "你的判断"), secondReason = control(panel, "你的理由");
  await input(secondAnswer, "我选乙"); await input(secondReason, "依据变了");
  await secondAnswer.dispatch("keydown", { key: "Enter", metaKey: true });
  await input(secondReason, "late");
  assert.equal(record.attempts.length, 2); assert(!find(panel, el => el.tagName === "TEXTAREA"));
  await click("复制记录");
  for (const shown of [answer, reason, q.check, q.retry, "我选乙", "依据变了", q.compare]) {
    assert(panel.textContent.includes(shown)); assert(clipboard[2].includes(shown));
  }
  assert(!rendered.some(text => text.includes(q.ask) || text.includes(answer)));
  await click("返回正文"); assert(view.scrollEl.visible);
  assert.equal(panel.ownerDocument.activeElement, view.practiceButton);
  assert((await enter(view)).textContent.includes(q.compare));
  assert(!JSON.stringify(view.getState()).includes(answer));
  await view.onClose(); assert.equal(view.practiceRecords.size, 0);
  assert(!saves.some(text => text.includes(answer) || text.includes(reason) || text.includes(q.check)));
});
test("Exercise scroll cannot replace the reading position or the guide, even during an async guide read", async t => {
  const { view, plugin } = await opened(t);
  const deferredGuide = deferred(), originalRead = plugin.app.vault.read;
  plugin.app.vault.read = file => file.path.endsWith("/guide.md") ? deferredGuide.promise : originalRead(file);
  const pending = view.toggleGuide(); assert(view.guideOpen);
  view.readState.sidebarOpen = true; view.readState.selectedTypes = ["e"];
  view.scrollEl.scrollTop = 451;
  await view.scrollEl.dispatch("scroll");
  const panel = await enter(view); assert(!view.guideOpen && view.guidePanel.hidden);
  deferredGuide.resolve("迟到的解说"); await pending;
  await view.toggleGuide(); await view.renderGuide();
  assert(!view.guideOpen && !view.guidePanel.textContent.includes("迟到的解说"));
  panel.scrollTop = 982; view.scrollEl.scrollTop = 0;
  view.resumeReading(); view.capturePosition(); view.setFont(1);
  await panel.dispatch("scroll");
  assert.equal(plugin.stateFor(bookPath).positions.a.top, 451);
  await view.shell.dispatch("keydown", { key: "Escape", isComposing: true });
  assert(view.practiceSession);
  await view.shell.dispatch("keydown", { key: "Escape" });
  assert(!view.practiceSession); assert(view.guideOpen && !view.guidePanel.hidden);
  assert.equal(view.scrollEl.scrollTop, 451); assert(view.readState.sidebarOpen);
  assert.deepEqual(view.readState.selectedTypes, ["e"]);
  view.scrollEl.scrollTop = 833;
  await enter(view); view.leavePractice();
  assert.equal(view.scrollEl.scrollTop, 833, "An immediate second visit preserves the latest scroll");
});
test("Skip preserves drafts, unknown is explicit, and chapters without practice retain normal reading", async t => {
  const { view } = await opened(t);
  const panel = await enter(view);
  await input(control(panel, "你的判断"), "我的草稿");
  await control(panel, "先跳过，返回正文").dispatch("click");
  const resumed = await enter(view);
  assert.equal(control(resumed, "你的判断").value, "我的草稿");
  await control(resumed, "还不知道，查看提示").dispatch("click");
  assert(resumed.textContent.includes("我的草稿")); assert(!resumed.textContent.includes(q.compare));
  await control(resumed, "还不知道，查看对照").dispatch("click");
  assert(view.practiceSession.record.attempts.every(attempt => attempt.unknown));
  assert(resumed.textContent.includes(q.compare));
  await view.openUnit("c"); view.enterPractice();
  assert.equal(view.practiceButton, null); assert(view.scrollEl.visible && !view.practiceSession);
  await view.openUnit("正文/02 乙"); assert.equal(view.unit.id, "b");
  await view.openUnit("unknown"); assert.equal(view.unit.id, "b");
  assert(!(await enter(view)).textContent.includes(q.compare));
});
test("Changing chapter, book, view or exercise isolates records and rejects detached handlers", async t => {
  const { view, books, makeView } = await opened(t);
  const oldToggle = view.practiceButton;
  const a = await enter(view);
  const oldInput = control(a, "你的判断"), oldAction = control(a, "还不知道，查看提示");
  await input(oldInput, answer);
  await view.openUnit("b");
  await oldToggle.dispatch("click"); assert(!view.practiceSession);
  const b = await enter(view); await oldAction.dispatch("click"); await input(oldInput, "迟到");
  assert.equal(control(b, "你的判断").value, "");
  await input(control(b, "你的判断"), "第二章的答案");
  await view.switchBook(other, "a"); assert(!view.practiceSession);
  assert.equal(control(await enter(view), "你的判断").value, "");
  await view.switchBook(bookPath, "b"); assert.equal(control(await enter(view), "你的判断").value, "第二章的答案");
  await view.openUnit("a"); assert.equal(control(await enter(view), "你的判断").value, answer);
  await view.refreshSources(); assert.equal(control(view.practiceSession.panel, "你的判断").value, answer);
  books.set(bookPath, manifest(bookPath, { ...q, retry: "另一个情境" }));
  await view.refreshSources(); assert(!view.practiceSession);
  assert.equal(control(await enter(view), "你的判断").value, "");
  books.set(bookPath, manifest(bookPath)); await view.refreshSources();
  assert.equal(control(await enter(view), "你的判断").value, answer);
  const sibling = makeView(); await sibling.onOpen();
  assert.equal(control(await enter(sibling), "你的判断").value, "");
});
test("Clipboard denial produces a selectable fallback, and stale rejection cannot update another chapter", async t => {
  const { view } = await opened(t);
  const panel = await enter(view); const api = panel.ownerDocument.defaultView.navigator.clipboard;
  const pending = deferred();
  api.writeText = async () => { throw Error("Denied"); };
  await input(control(panel, "你的判断"), answer);
  await control(panel, "复制记录").dispatch("click");
  const fallback = control(panel, "可手动复制的练习记录");
  assert(fallback.readOnly && fallback.selected && fallback.value.includes(answer) && !fallback.value.includes(q.retry));
  await fallback.dispatch("blur");
  api.writeText = () => pending.promise;
  const stale = control(panel, "复制记录").dispatch("click");
  await view.openUnit("b"); const next = await enter(view);
  pending.reject(Error("Denied")); await stale;
  assert(!next.textContent.includes("无法直接复制")); assert(!next.textContent.includes(answer));
});
test("An overlapping refresh, book switch or late renderer cannot put an old exercise on another chapter", async t => {
  const { view, plugin } = await opened(t);
  const readBook = plugin.readBook.bind(plugin), delay = deferred();
  plugin.readBook = async path => { await delay.promise; return readBook(path); };
  const oldRefresh = view.refreshSources();
  const oldSwitch = view.switchBook(other, "a");
  await view.openUnit("b"); const panel = await enter(view);
  await input(control(panel, "你的判断"), "本章");
  delay.resolve(); await Promise.all([oldRefresh, oldSwitch]);
  assert.equal(view.bookPath, bookPath); assert.equal(view.unit.id, "b"); assert.equal(view.practiceSession.panel, panel);
  const pending = deferred(), readUnit = plugin.readUnit.bind(plugin);
  plugin.readUnit = async unit => { if (unit.id === "a") await pending.promise; return readUnit(unit); };
  const oldChapter = view.openUnit("a");
  assert.equal(view.practiceButton, null); assert(!view.practiceSession);
  await view.openUnit("b"); const current = await enter(view);
  pending.resolve(); await oldChapter;
  assert.equal(view.unit.id, "b"); assert.equal(control(current, "你的判断").value, "本章");
});
test("Closing invalidates queued exercise events and pending book reads", async t => {
  const { view, plugin, makeView } = await opened(t);
  const panel = await enter(view);
  const stale = control(panel, "还不知道，查看提示");
  await view.onClose(); await stale.dispatch("click");
  assert.equal(view.practiceRecords.size, 0); assert(!view.practiceSession && !view.contentEl.children.length);
  const switcher = makeView(); await switcher.onOpen(); await enter(switcher);
  const loading = makeView(), pending = deferred(), readBook = plugin.readBook.bind(plugin);
  plugin.readBook = async path => { await pending.promise; return readBook(path); };
  const open = loading.onOpen(), change = switcher.switchBook(other, "a");
  await loading.onClose(); await switcher.onClose();
  pending.resolve(); await Promise.all([open, change]);
  for (const closed of [loading, switcher]) {
    assert.equal(closed.practiceRecords.size, 0); assert(!closed.contentEl.children.length);
    assert.equal(closed.bookPath, bookPath);
  }
});
test("State restoration during startup cannot attach book A to book B", async t => {
  const { view, plugin } = host(t);
  const original = plugin.readBook.bind(plugin), wait = deferred();
  plugin.readBook = async path => { if (path === bookPath) await wait.promise; return original(path); };
  const stale = view.onOpen();
  await view.setState({ bookPath: other, unitId: "正文/02 乙.md" });
  const panel = await enter(view);
  wait.resolve(); await stale;
  assert.equal(view.book.bookPath, other); assert.equal(view.unit.id, "b");
  assert.equal(view.practiceSession.panel, panel);
});
test("API path arguments respect current navigation and a newer request during reveal", async t => {
  const { view, plugin } = await opened(t);
  const leaf = { view }, delay = deferred();
  plugin.app.workspace = { getLeavesOfType: () => [leaf], revealLeaf: async () => delay.promise };
  const stale = plugin.openReader("a", "", bookPath);
  plugin.app.workspace.revealLeaf = async () => {};
  await plugin.openReader("正文/02 乙", "", bookPath);
  assert.equal(view.unit.id, "b");
  const panel = await enter(view);
  delay.resolve(); await stale;
  assert.equal(view.unit.id, "b"); assert.equal(view.practiceSession.panel, panel);
  await plugin.openReader(other + "/正文/01 甲.md", "", other);
  assert.equal(view.bookPath, other); assert.equal(view.unit.id, "a"); assert(!view.practiceSession);
});
test("Reordering chapters without IDs never assigns an identical exercise to the wrong file", async t => {
  const { view, books } = host(t);
  const units = books.get(bookPath).units;
  for (const unit of units) delete unit.id;
  const firstPath = units[0].path, secondPath = units[1].path;
  await view.onOpen();
  const panel = await enter(view);
  await input(control(panel, "你的判断"), answer);
  await input(control(panel, "你的理由"), reason);
  await control(panel, "锁定首答，查看提示").dispatch("click");
  [units[0], units[1]] = [units[1], units[0]];
  await view.refreshSources();
  assert.equal(view.unit.path, firstPath);
  assert(view.practiceSession.panel.textContent.includes(answer));
  await view.openUnit(secondPath);
  const otherPanel = await enter(view);
  assert(!otherPanel.textContent.includes(answer)); assert(!otherPanel.textContent.includes(q.check));
  await view.openUnit(firstPath);
  assert((await enter(view)).textContent.includes(answer));
});
test("A shelf request for the current book cancels a pending switch even without a unit", async t => {
  const { plugin, view } = await opened(t);
  const leaf = { view }, entered = deferred(), resume = deferred(), readBook = plugin.readBook.bind(plugin);
  plugin.app.workspace = { getLeavesOfType: () => [leaf], revealLeaf: async () => {} };
  plugin.readBook = async path => {
    if (path === other) { entered.resolve(); await resume.promise; }
    return readBook(path);
  };
  const old = plugin.openReader("", "", other);
  await entered.promise;
  await plugin.openReader("", "", bookPath);
  resume.resolve(); await old;
  assert.equal(view.bookPath, bookPath); assert.equal(plugin.libraryData.activeBook, bookPath);
  assert(!view.switchingBook);
});
test("Reusing the same explicit chapter ID and question on another file starts a new exercise", async t => {
  const { view, books } = await opened(t);
  const panel = await enter(view);
  await control(panel, "还不知道，查看提示").dispatch("click");
  books.get(bookPath).units[0].path = bookPath + "/正文/替换章节.md";
  await view.refreshSources();
  assert(!view.practiceSession); assert(!(await enter(view)).textContent.includes(q.check));
});
test("Same-exercise refresh keeps the composing second answer mounted, focused and scrolled", async t => {
  const { view, plugin } = await opened(t);
  view.scrollEl.scrollTop = 371;
  const panel = await enter(view);
  await control(panel, "还不知道，查看提示").dispatch("click");
  const draft = control(panel, "你的判断");
  await input(draft, "刚写的判断"); draft.focus(); draft.selectionStart = 1; draft.selectionEnd = 4;
  panel.scrollTop = 400;
  await draft.dispatch("compositionstart");
  const started = deferred(), resume = deferred(), render = plugin.app.render;
  plugin.app.render = async (...args) => { started.resolve(); await resume.promise; return render(...args); };
  const refreshing = view.refreshSources();
  await started.promise;
  try {
    assert(draft.isConnected); assert.equal(panel.ownerDocument.activeElement, draft);
    await input(draft, "正在组合输入");
  } finally { resume.resolve(); await refreshing; }
  assert.equal(view.practiceSession.panel, panel);
  assert.equal(panel.scrollTop, 400); assert.equal(panel.ownerDocument.activeElement, draft);
  assert.equal(draft.selectionStart, 1); assert.equal(draft.selectionEnd, 4);
  assert.equal(view.practiceSession.record.draft.answer, "正在组合输入");
  await draft.dispatch("compositionend");
  await input(draft, "最终的再答"); await input(control(panel, "你的理由"), reason);
  await control(panel, "锁定再答，查看对照").dispatch("click");
  assert(panel.textContent.includes("最终的再答")); assert(panel.textContent.includes(q.compare));
  await view.practiceButton.dispatch("click");
  assert.equal(view.scrollEl.scrollTop, 371); assert(!view.practiceSession);
});
