// Highlight text in any terminal and a small bar appears beside the pointer with two actions:
//
//   Ask in side chat  splits the pane and starts an agent beside it, with the highlighted text
//                     already in its input (not sent), so you type the question.
//   Quote             puts the text in the input of the terminal you highlighted in, as a
//                     "> " block, ready for your reply.
//
// One mod does both jobs. Mounted in the layout (a zero-size block) it watches for the left
// button letting go with a selection in place, and opens a window of itself at the pointer;
// opened that way (props().overlay) it draws the bar. The window never takes the keyboard, so
// typing carries on in the terminal, and it closes when the selection goes.
//
// Quote goes through the clipboard (terminal.paste, so the agent sees an ordinary paste and
// doesn't submit it); the clipboard's old text is put back afterwards.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { terminalRows, terminals, panes, focused, run, props, shared, setShared, openOverlay, closeOverlay, theme, exec, home, nextCommand, notify } from "herdr";

const BAR = { w: 214, h: 34 };
const MAX_CHARS = 20000;
const KEY = "drover-selection";
const DRAG_PX = 6; // how far the pointer has to go with the button down to count as a drag

const before = (a, b) => a.row < b.row || (a.row === b.row && a.col <= b.col);
const empty = (s) => !s || (s.start.row === s.end.row && s.start.col === s.end.col);

// The highlighted text, read from the terminal's rows (cells hold one grapheme each; a wide
// one covers two columns and its spacer cell is left out).
function selectedText(terminal, sel) {
  const [a, b] = before(sel.start, sel.end) ? [sel.start, sel.end] : [sel.end, sel.start];
  const lines = [];
  for (let from = a.row; from <= b.row; from += 128) {
    const got = terminalRows(terminal, from, Math.min(128, b.row - from + 1));
    if (!got) return null;
    got.rows.forEach((row, i) => {
      const n = from + i;
      const lo = n === a.row ? a.col : 0;
      const hi = n === b.row ? b.col : Infinity;
      let col = 0;
      let text = "";
      for (const c of row.cells) {
        if (col >= lo && col <= hi) text += c.text || " ";
        col += c.wide ? 2 : 1;
      }
      lines.push({ text: row.wrapped ? text : text.trimEnd(), wrapped: row.wrapped });
    });
  }
  // Soft-wrapped rows are one line; the rest are lines.
  let out = "";
  lines.forEach((l, i) => { out += l.text + (i < lines.length - 1 && !l.wrapped ? "\n" : ""); });
  // Agents indent their messages; take off what every line shares.
  const rows = out.split("\n");
  const indent = Math.min(...rows.filter((r) => r.trim()).map((r) => r.match(/^ */)[0].length), Infinity);
  const body = rows.map((r) => r.slice(Number.isFinite(indent) ? indent : 0)).join("\n").trim();
  return body.length > MAX_CHARS ? body.slice(0, MAX_CHARS) + "…" : body;
}

const quoted = (text) => text.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n") + "\n\n";

// Pastes text into a terminal's input without sending it.
async function paste(terminal, text, cx) {
  const old = cx.read_from_clipboard();
  cx.write_to_clipboard(text);
  // The bar has only just closed, and keyboard focus can settle after it: focus the target
  // once that is done, and again just before the paste.
  await cx.sleep(200);
  run("pane.focus", { terminal });
  await cx.sleep(150);
  run("pane.focus", { terminal });
  await cx.sleep(50);
  run("terminal.paste");
  await cx.sleep(400);
  if (old !== undefined) cx.write_to_clipboard(old);
}

async function doCmd(name, args) {
  const r = await exec(`${home()}/.local/bin/herdr-app`, ["do", name, JSON.stringify(args)]);
  try { return JSON.parse(r.stdout); } catch { return { error: r.stderr || r.stdout }; }
}

// Waits for a freshly started agent to be ready for its first message.
async function ready(terminal, cx) {
  for (let t = 0; t < 20000; t += 250) {
    const r = await exec("hc", ["get", terminal, "--json"]);
    try {
      const s = JSON.parse(r.stdout);
      if (s.status?.state === "idle") return true;
    } catch {}
    await cx.sleep(250);
  }
  return false;
}

async function sideChat(from, text, cx) {
  const src = terminals().find((t) => t.address === from);
  const program = src?.program?.key === "codex" ? "codex" : "claude";
  const made = await doCmd("pane.split", { direction: "right", pane: panes().find((p) => p.terminal === from)?.pane, argv: [program] });
  const terminal = made.terminal ?? made.address;
  if (made.error || !terminal) return;
  if (!(await ready(terminal, cx))) {
    // Waiting on something (a trust prompt, a login): leave it for the person to answer.
    notify({ title: "Side chat isn't ready", body: "Answer its prompt, then use Quote to add the text.", level: "info", timeout: 5000 });
    return;
  }
  await paste(terminal, `Side question about this, from another session:\n\n${quoted(text)}`, cx);
  run("terminal.clear_selection", { terminal: from });
}

export default class Selection extends View {
  init(_props, cx) {
    this.at = null; // the open bar's overlay id
    if (props()?.overlay) return;
    // Commands for keys.json, for a selection made or extended from the keyboard:
    // "drover-selection.open" shows the bar at the pointer, ".quote" and ".side-chat" do
    // its two actions on the selection straight away.
    cx.spawn(async () => {
      for (;;) {
        const c = String(await nextCommand()).replace(/^drover-selection\./, "");
        if (c === "open") this.show(null);
        else if (c === "quote" || c === "side-chat") this.act(c, cx);
        else if (c === "job-quote" || c === "job-side-chat") this.job(c.slice(4), cx);
      }
    });
  }

  // ---- the bar ----
  bar() {
    const t = theme();
    const p = props();
    // The bar is closed as soon as a button is pressed, and closing a mod ends its running tasks,
    // so the work goes to the mounted watcher: the job in shared state, then a command.
    const act = (label, command) =>
      div()
        .px(10).h(26).flex().items_center().rounded(7)
        .text_size(12.5).text_color(t.foreground)
        .hover((s) => s.bg(t.hover))
        .cursor_pointer()
        .on_mouse_down("left", (e, cx) => cx.stop_propagation())
        .on_click(() => {
          setShared("drover-selection.job", { terminal: p.terminal, text: p.text });
          run(`drover-selection.${command}`);
          closeOverlay(p.overlay);
        })
        .child(label);
    return h_flex()
      .id("bar").w(BAR.w).h(BAR.h).px(4).gap(2).items_center()
      .rounded(10).bg(t.popover).border(1).border_color(t.input)
      .shadow_lg()
      .child(act("Ask in side chat", "job-side-chat"))
      .child(div().w(1).h(16).bg(t.border))
      .child(act("Quote", "job-quote"));
  }

  // ---- the watcher ----
  // Herdr's own selection is read straight away. A program that takes the mouse (Claude Code in
  // fullscreen mode) draws its own highlight and copies it to the clipboard on release, so for a
  // drag that left Herdr with no selection, text that newly arrived in the clipboard counts.
  dragging(pos, cx) {
    if (!this.drag) {
      this.drag = { from: pos, clip: cx.read_from_clipboard(), far: false };
      this.close(); // a new drag, so the old bar is done
    } else if (Math.hypot(pos.x - this.drag.from.x, pos.y - this.drag.from.y) > DRAG_PX) this.drag.far = true;
  }

  released(pos, cx) {
    const drag = this.drag;
    this.drag = null;
    // A click on the bar itself is the bar's.
    if (this.rect && pos.x >= this.rect.x && pos.x <= this.rect.x + BAR.w && pos.y >= this.rect.y && pos.y <= this.rect.y + BAR.h) return;
    cx.spawn(async (cx) => {
      await cx.sleep(60); // the terminal ends its selection as the button comes up
      if (this.show(pos, cx)) return;
      if (drag?.far && focused()?.terminal) {
        await cx.sleep(150);
        const now = cx.read_from_clipboard();
        const text = now && now !== drag.clip ? now.replace(/\s+$/, "") : null;
        if (text) {
          this.open(pos, focused().terminal, text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) + "…" : text, true);
          return;
        }
      }
      this.close();
    });
  }

  close() {
    if (this.at) closeOverlay(this.at);
    this.at = null;
    this.clip = false;
  }

  open(pos, terminal, text, clip) {
    this.close();
    this.clip = clip;
    const at = pos ? { x: Math.max(8, Math.round(pos.x - BAR.w / 2)), y: Math.max(8, Math.round(pos.y - BAR.h - 14)) } : "pointer";
    this.rect = pos ? at : null;
    this.at = openOverlay({ mod: "drover-selection", kind: "window", key: KEY, frame: "none", props: { terminal, text }, at });
  }

  // A button of the bar was pressed: its terminal and text are in shared state.
  job(kind, cx) {
    const j = shared("drover-selection.job");
    if (!j?.terminal || !j.text) return;
    this.do(kind, j.terminal, j.text, cx);
  }

  do(kind, terminal, text, cx) {
    cx.spawn(async (cx) => {
      if (kind === "quote") {
        await paste(terminal, quoted(text), cx);
        run("terminal.clear_selection", { terminal });
      } else await sideChat(terminal, text, cx);
    });
  }

  // The two actions on whatever is selected now.
  act(kind, cx) {
    const f = focused();
    if (!f?.terminal || empty(f.selection)) return;
    const text = selectedText(f.terminal, f.selection);
    if (!text) return;
    this.do(kind, f.terminal, text, cx);
  }

  // Opens the bar for Herdr's own selection. True when it did.
  show(pos) {
    const f = focused();
    const sel = f?.selection;
    if (!f?.terminal || empty(sel)) return false;
    const text = selectedText(f.terminal, sel);
    if (!text) return false;
    this.open(pos, f.terminal, text, false);
    return true;
  }

  render() {
    if (props()?.overlay) return this.bar();
    // Once Herdr's selection is gone (a click, typing), so is the bar.
    if (this.at && !this.clip && empty(focused()?.selection)) this.close();
    return div()
      .on_window_mouse_move((e, cx) => { if (e.pressed_button === "left") this.dragging(e.position, cx); })
      .on_window_mouse_up("left", (e, cx) => this.released(e.position, cx));
  }
}
