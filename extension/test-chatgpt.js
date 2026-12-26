// Quick Node smoke test for providers/chatgpt.js (run: node test-chatgpt.js).
// Not shipped.
//
// Why this exists: every ChatGPT bug fixed in 1.5.1 was a READING bug, not a
// parsing one - the parser was fine, the text handed to it was wrong. ChatGPT
// renders code blocks with CodeMirror, which emits one element per line and NO
// newline characters at all, so a naive read glued a whole script onto one line
// ("your code block was empty"), and past a few thousand characters CodeMirror
// stops rendering the rest of a long line, so commands ran truncated. Those are
// exactly the regressions this file guards.
//
// The provider is a browser IIFE, so it is evaluated here against a minimal
// stub DOM (below) - just enough of the Node/Element surface that textWithout
// walks. No jsdom, no npm install: the repo has no dependencies and this test
// keeps it that way.
const fs = require("fs");

// ── Stub DOM ────────────────────────────────────────────────────────────────
// el("div", {class, attrs}, children) / txt("…"). Only the members textWithout
// touches are implemented; anything else stays undefined on purpose so a future
// change that needs more DOM fails loudly here instead of silently passing.
function txt(v) {
  return { nodeType: 3, nodeValue: v, childNodes: [] };
}
function el(tag, opts, children) {
  const o = opts || {};
  const classes = (o.class || "").split(/\s+/).filter(Boolean);
  const attrs = o.attrs || {};
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    childNodes: (children || []).map((c) => (typeof c === "string" ? txt(c) : c)),
    classList: { contains: (c) => classes.includes(c) },
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    closest: () => null,
    matches: (sel) => classes.some((c) => sel.split(",").map((s) => s.trim()).includes("." + c)),
  };
  node.querySelector = (sel) => {
    const hit = (n) => {
      if (n.nodeType !== 1) return null;
      if (n.matches(sel)) return n;
      for (const c of n.childNodes) { const r = hit(c); if (r) return r; }
      return null;
    };
    for (const c of node.childNodes) { const r = hit(c); if (r) return r; }
    return null;
  };
  return node;
}

// ── Load the provider against the stub globals ──────────────────────────────
const queryResults = new Map();
global.document = {
  querySelector: () => null,
  querySelectorAll: (selector) => queryResults.get(selector) || [],
  addEventListener: () => {},
  dispatchEvent: () => {},
  documentElement: { classList: { contains: () => false } },
  body: null,
};
global.window = { location: { pathname: "/" }, addEventListener: () => {} };
global.location = global.window.location;
global.CustomEvent = class { constructor(t) { this.type = t; } };
global.MutationObserver = class { observe() {} disconnect() {} };
global.getComputedStyle = () => ({});
const P = new Function(
  fs.readFileSync(__dirname + "/providers/chatgpt.js", "utf8") + "; return ZTProvider;"
)();

const ok = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + "  " + name); if (!cond) process.exitCode = 1; };

// ── The CodeMirror line collapse (the 1.5.1 headline bug) ───────────────────
// A code block is <div class="cm-content"> with one <div class="cm-line"> per
// source line and no newline text nodes anywhere. Reading it with textContent
// returns `###LUA###return 1+1###END_LUA###` - one line, unparseable. Every
// cm-line must terminate.
const cmBlock = (lines, attrs) =>
  el("div", { class: "cm-content", attrs: attrs || {} },
     lines.map((l) => el("div", { class: "cm-line" }, l === "" ? [] : [l])));

const collapsed = P.textWithout(cmBlock(["###LUA###", "return 1+1", "###END_LUA###"]));
ok("cm-lines are newline-terminated", collapsed.includes("###LUA###\nreturn 1+1\n###END_LUA###"));

// A blank source line is an EMPTY cm-line. Swallowing it shifts every Luau
// error line number reported afterwards, so it must survive as "\n".
const blanks = P.textWithout(cmBlock(["local a = 1", "", "return a"]));
ok("empty cm-line survives as a blank line", /local a = 1\n\nreturn a/.test(blanks));

// ── The MAIN-world tap wins over the rendered lines ─────────────────────────
// Past ~2000-4000 chars CodeMirror renders only PART of a long line, so the
// visible lines are a truncated copy. providers/chatgpt-cm.js publishes the
// editor's true document on data-zt-cm; when present it must be used verbatim
// and the (short) rendered subtree ignored - this is what made a 21k-character
// command stop executing cut off.
const full = '{"command":"multi_edit","params":{"edits":[{"old_string":"a","new_string":"' + "x".repeat(5000) + '"}]}}';
const tapped = P.textWithout(cmBlock(['{"command":"multi_edit","params":{"edits":[{"old_str'], { "data-zt-cm": full }));
ok("data-zt-cm tap is preferred over rendered lines", tapped.includes(full));
ok("tapped block parses as JSON", (() => {
  const s = tapped.slice(tapped.indexOf("{"), tapped.lastIndexOf("}") + 1);
  try { return JSON.parse(s).params.edits[0].new_string.length === 5000; } catch { return false; }
})());
// An EMPTY tap value is still a real document (an empty editor), not a missing
// attribute: getAttribute must be checked against null, never falsiness.
const emptyTap = P.textWithout(cmBlock(["stale rendered text"], { "data-zt-cm": "" }));
ok("empty tap value is honoured, not treated as absent", !emptyTap.includes("stale"));

// ── Ordinary prose is untouched ─────────────────────────────────────────────
// Block elements break lines; inline text must not gain stray newlines, or the
// core's marker matching sees a shape the model never wrote.
const prose = P.textWithout(
  el("div", {}, [
    el("p", {}, ["Running the command now:"]),
    el("p", {}, ["Done ", el("strong", {}, ["with"]), " no gaps."]),
  ])
);
ok("blocks separate, inline text stays joined", /Running the command now:\nDone with no gaps\./.test(prose));
// (A block closes with a trailing newline of its own - hence the optional \n.)
ok("a <br> is a newline", /^a\nb\n?$/.test(P.textWithout(el("p", {}, ["a", el("br", {}), "b"]))));

// ── excludeSel ──────────────────────────────────────────────────────────────
// The core passes ".zt-chip" so its own injected chip never counts as model
// output (a chip echoing a tool name would otherwise re-trigger the call).
const withChip = P.textWithout(
  el("div", {}, [el("p", {}, ["real reply"]), el("div", { class: "zt-chip" }, ["execute_luau · 2s"])]),
  ".zt-chip"
);
ok("excluded subtree is skipped", withChip.includes("real reply") && !withChip.includes("execute_luau"));

// ── Composer selector compatibility ────────────────────────────────────────
const modernSelector =
  'form[data-chatgpt-composer] [data-composer-markdown][contenteditable="true"]';
const genericSelector = 'form [contenteditable="true"]';
const makeEditor = (bottom) => ({
  tagName: "DIV", isContentEditable: true, isConnected: true, type: "text",
  hasAttribute: () => false, getAttribute: (name) => name === "contenteditable" ? "true" : null,
  closest: () => null,
  getBoundingClientRect: () => ({ width: 520, height: 42, bottom }),
});
const modernEditor = makeEditor(900);
const genericEditor = makeEditor(880);
const legacyEditor = makeEditor(860);
queryResults.set(modernSelector, [modernEditor]);
ok("modern ChatGPT composer selector is supported", P.getEditor() === modernEditor);
queryResults.clear();
queryResults.set(genericSelector, [genericEditor]);
ok("generic contenteditable composer fallback is supported", P.getEditor() === genericEditor);
queryResults.clear();
queryResults.set('[contenteditable="true"][data-lexical-editor="true"]', [modernEditor]);
ok("Lexical ChatGPT editor selector is supported", P.getEditor() === modernEditor);
queryResults.clear();
queryResults.set('[data-testid="prompt-textarea"]', [legacyEditor]);
ok("prompt-textarea test ID is supported without an ID attribute", P.getEditor() === legacyEditor);
queryResults.clear();
const textareaEditor = {
  tagName: "TEXTAREA", type: "textarea", value: "draft text", isConnected: true,
  hasAttribute: () => false, getAttribute: () => null, closest: () => null,
  getBoundingClientRect: () => ({ width: 480, height: 38, bottom: 860 }),
};
queryResults.set('[data-testid="prompt-textarea"]', [textareaEditor]);
ok("textarea prompt editor is read through its value", P.editorText() === "draft text");
queryResults.clear();
const lockedMarkdownSelector = 'form[data-chatgpt-composer] [data-composer-markdown][data-zt-locked="1"]';
const lockedEditor = {
  tagName: "DIV", isContentEditable: false, isConnected: true, type: "text",
  hasAttribute: (name) => name === "data-zt-locked",
  getAttribute: (name) => ({
    "contenteditable": "false",
    "data-zt-locked": "1",
  })[name] ?? null,
  closest: () => null,
  getBoundingClientRect: () => ({ width: 482, height: 26, bottom: 900 }),
};
queryResults.set(lockedMarkdownSelector, [lockedEditor]);
ok("ZeroTalent-locked ChatGPT markdown editor remains discoverable", P.getEditor() === lockedEditor);
queryResults.clear();
const externallyDisabledEditor = {
  ...lockedEditor,
  hasAttribute: () => false,
  getAttribute: (name) => name === "contenteditable" ? "false" : null,
};
queryResults.set(lockedMarkdownSelector, [externallyDisabledEditor]);
ok("an externally non-editable markdown node is rejected", P.getEditor() === null);
queryResults.clear();
