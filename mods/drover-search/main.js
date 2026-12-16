// Search everything: tab, space and terminal names, what is on screen or in the scrollback of
// every terminal, and what was said in Claude Code sessions. Cmd+P.
//
// Terminals are read straight from their views when the search opens (a few ms each, spread
// over short slices), and then matched in memory on every key. Claude Code sessions come from
// a SQLite full-text index kept by index.py (only new transcript lines are read each time).
// Enter goes to the terminal, or resumes the session in a new tab. Esc leaves.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { terminals, terminalRows, panes, spaces, run, exec, home, appHome, theme, settings, props, closeOverlay, notify } from "herdr";

const SCREEN_ROWS = 3000; // most recent rows read per terminal
const LIST_H = 430;
const H = { head: 26, hit: 48 };
const MAX_SESSIONS = 20;
const DB = () => `${home()}/.cache/drover-search/index.db`;

const words = (q) => q.toLowerCase().split(/\s+/).filter(Boolean);
const sqlq = (s) => `'${s.replace(/'/g, "''")}'`;
const ftsq = (ws) => sqlq(ws.map((w) => `"${w.replace(/"/g, '""')}"`).join(" "));

// Everything on a terminal's screen and scrollback, as lines (wrapped rows joined).
function readLines(addr) {
  const head = terminalRows(addr, 0, 1);
  if (!head) return null;
  const start = Math.max(0, head.total - SCREEN_ROWS);
  const lines = [];
  let cur = "";
  for (let from = start; from < head.total; from += 128) {
    const r = terminalRows(addr, from, Math.min(128, head.total - from));
    if (!r) break;
    for (const row of r.rows) {
      let s = "";
      for (const c of row.cells) s += c.text || " ";
      cur += row.wrapped ? s : s.trimEnd();
      if (!row.wrapped) {
        if (cur.trim()) lines.push(cur);
        cur = "";
      }
    }
  }
  if (cur.trim()) lines.push(cur);
  return lines;
}

// A window of `line` around the first of `ws` found in it, and where the matches are.
function around(line, ws, width = 96) {
  const low = line.toLowerCase();
  let at = -1;
  for (const w of ws) {
    const i = low.indexOf(w);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  const s = line.trim();
  const off = line.indexOf(s);
  at = Math.max(0, at - off);
  const from = Math.max(0, Math.min(at - 24, s.length - width));
  return (from > 0 ? "…" : "") + s.slice(from, from + width);
}

function marks(text, ws) {
  const low = text.toLowerCase();
  const spans = [];
  for (const w of ws) {
    for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) spans.push([i, i + w.length]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const out = [];
  let at = 0;
  for (const [a, b] of spans) {
    if (b <= at) continue;
    if (a > at) out.push([text.slice(at, a), false]);
    out.push([text.slice(Math.max(a, at), b), true]);
    at = b;
  }
  if (at < text.length) out.push([text.slice(at), false]);
  return out;
}

const when = (ts) => {
  const d = new Date(ts);
  if (isNaN(d)) return "";
  const days = Math.floor((Date.now() - d) / 86400000);
  if (days < 1) return "today";
  if (days < 2) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

export default class Search extends View {
  init(_props, cx) {
    this.filter = "";
    this.at = 0;
    this.scroll = 0;
    this.seq = 0;
    this.screens = new Map(); // address -> { lines, low }
    this.sessions = [];
    this.searching = false;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Search terminals, tabs and Claude sessions…" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = 0;
      this.scroll = 0;
      this.findSessions(cx);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.go(this.pickable()[this.at], cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());

    // Bring the session index up to date, then read the terminals in short slices.
    exec("python3", [`${appHome()}/mods/drover-search/index.py`]).then(() => { if (this.filter) this.findSessions(cx); }, () => {});
    cx.spawn(async (cx) => {
      const live = terminals().filter((t) => t.state === "live");
      let n = 0;
      for (const t of live) {
        const lines = readLines(t.address);
        if (lines) {
          const text = lines.join("\n");
          const low = text.toLowerCase();
          // A few characters change length when lowercased; those terminals keep the lowercase text.
          this.screens.set(t.address, { text: low.length === text.length ? text : low, low });
        }
        if (++n % 4 === 0) {
          await cx.sleep(1);
          if (this.filter) cx.notify();
        }
      }
      if (this.filter) cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Transcript hits, newest first, one row per session.
  findSessions(cx) {
    const ws = words(this.filter).filter((w) => w.length >= 3);
    const seq = ++this.seq;
    if (!ws.length) {
      this.sessions = [];
      return;
    }
    cx.spawn(async (cx) => {
      await cx.sleep(70);
      if (seq !== this.seq) return;
      const sql = `select session, cwd, ts, role, substr(text, max(1, instr(lower(text), ${sqlq(ws[0])}) - 30), 140) s from msgs where msgs match ${ftsq(ws)} order by rank limit 120`;
      let rows = [];
      try {
        const r = await exec("sqlite3", ["-json", DB(), sql]);
        if (r.code === 0 && r.stdout.trim()) rows = JSON.parse(r.stdout);
      } catch {}
      if (seq !== this.seq) return;
      const by = new Map();
      for (const r of rows) {
        const e = by.get(r.session);
        if (!e) by.set(r.session, { ...r, n: 1 });
        else {
          e.n++;
          if (r.ts > e.ts) Object.assign(e, { ts: r.ts, s: r.s, role: r.role });
        }
      }
      this.sessions = [...by.values()].sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, MAX_SESSIONS);
      cx.notify();
    });
  }

  // Terminals that match, metadata hits first.
  terminalHits() {
    const ws = words(this.filter);
    const sp = spaces();
    const tabs = new Map();
    for (const s of sp) for (const t of s.tabs) tabs.set(t.id, { space: s.name, tab: t.name });
    const pn = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p]));
    const order = { blocked: 0, done: 1, working: 2, idle: 3 };
    const out = [];
    for (const t of terminals()) {
      if (t.state !== "live") continue;
      const p = pn.get(t.address);
      const where = tabs.get(t.labels?.["herdr.tab"]) ?? { space: "", tab: "" };
      const title = p?.name || p?.title || t.title || t.name || t.program?.name || t.address;
      const meta = [where.tab, where.space, title, t.name, p?.cwd ?? t.cwd, p?.branch, t.program?.name].filter(Boolean).join("  ");
      const status = p?.status ?? (typeof t.status === "string" ? t.status : t.status?.state) ?? null;
      const hit = { address: t.address, tab: where.tab, space: where.space, title, status, program: t.program?.name ?? "", cwd: p?.cwd ?? t.cwd ?? "", tabId: t.labels?.["herdr.tab"], meta, by: order[status] ?? 4 };
      if (!ws.length) {
        out.push({ ...hit, rank: 1 });
        continue;
      }
      const m = meta.toLowerCase();
      const scr = this.screens.get(t.address);
      const inMeta = ws.every((w) => m.includes(w));
      const body = scr?.low ?? "";
      if (!inMeta && !ws.every((w) => m.includes(w) || body.includes(w))) continue;
      let line = null;
      let more = 0;
      if (scr) {
        const first = ws.find((w) => body.includes(w)) ?? ws[0];
        const i = body.indexOf(first);
        if (i >= 0) {
          const a = body.lastIndexOf("\n", i) + 1;
          const b = body.indexOf("\n", i);
          line = around(scr.text.slice(a, b < 0 ? undefined : b), ws);
          for (let j = i; j >= 0 && more < 99; j = body.indexOf(first, j + first.length)) more++;
          more--;
        }
      }
      out.push({ ...hit, line, more, rank: inMeta ? 0 : 1 });
    }
    return out.sort((a, b) => a.rank - b.rank || a.by - b.by);
  }

  items() {
    const th = this.terminalHits();
    const items = [];
    if (th.length) items.push({ kind: "head", label: this.filter ? `Terminals · ${th.length}` : "Terminals" });
    for (const h of th) items.push({ kind: "terminal", h });
    if (this.sessions.length) items.push({ kind: "head", label: "Claude sessions" });
    for (const s of this.sessions) items.push({ kind: "session", s });
    return items;
  }

  pickable() {
    return this.items().filter((i) => i.kind !== "head");
  }

  go(it, cx) {
    if (!it) return;
    this.close();
    if (it.kind === "terminal") {
      if (it.h.tabId) run("tab.select", { id: it.h.tabId });
      run("pane.focus", { terminal: it.h.address });
    } else {
      const s = it.s;
      run("terminal.open", { argv: [`${home()}/.local/bin/claude`, "--resume", s.session], folder: s.cwd || undefined, place: "tab" });
    }
  }

  text(t, str, ws, color) {
    if (!ws.length) return div().truncate().text_color(color).child(str);
    return h_flex().overflow_hidden().text_color(color).children(marks(str, ws).map(([s, m]) => div().flex_none().when(m, (d) => d.text_color(t.accent).font_semibold()).child(s.replace(/ /g, " "))));
  }

  render() {
    const t = theme();
    const ws = words(this.filter);
    const items = this.items();
    const pick = items.filter((i) => i.kind !== "head");
    this.at = Math.max(0, Math.min(this.at, pick.length - 1));
    const sel = pick[this.at];

    const tops = [];
    let y = 0;
    for (const it of items) {
      tops.push(y);
      y += H[it.kind === "head" ? "head" : "hit"];
    }
    const total = y;
    const hOf = (it) => H[it.kind === "head" ? "head" : "hit"];
    const maxScroll = Math.max(0, total - LIST_H);
    const si = items.indexOf(sel);
    if (si >= 0) {
      if (tops[si] < this.scroll) this.scroll = tops[si] - (si > 0 && items[si - 1].kind === "head" ? H.head : 0);
      if (tops[si] + hOf(sel) > this.scroll + LIST_H) this.scroll = tops[si] + hOf(sel) - LIST_H;
    }
    this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));

    const glyph = (st) => div().w(12).flex_none().text_color(st === "working" ? t.working : (t[st] ?? t.dim)).child(st === "idle" ? "○" : st ? "●" : "·");

    const row = (it, i) => {
      const top = tops[i] - this.scroll;
      const place = (el) => el.absolute().left(0).right(0).top(top).h(hOf(it));
      if (it.kind === "head") {
        return place(h_flex().px(14).items_end().pb(4).text_size(11).font_semibold().text_color(t.dim).child(it.label));
      }
      const on = it === sel;
      const base = (id) => place(v_flex().id(id).mx(4).px(10).py(5).gap(2).justify_center().rounded(7).cursor_pointer().when(on, (e) => e.bg(t.hover)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.go(it, cx)));
      if (it.kind === "terminal") {
        const h = it.h;
        const sub = h.line ? this.text(t, h.line, ws, t.muted) : div().truncate().text_color(t.dim).child(h.cwd.replace(home(), "~"));
        return base(`s-${h.address}`)
          .child(h_flex().gap(8).items_center().child(glyph(h.status)).child(div().flex_1().truncate().text_color(t.foreground).font_semibold().child(h.tab && h.tab !== h.title ? `${h.tab}  ·  ${h.title}` : h.title)).when(h.more > 0, (e) => e.child(div().text_size(11).text_color(t.dim).child(`+${h.more}`))).child(div().text_size(11).text_color(t.dim).child([h.space, h.program].filter(Boolean).join(" · "))))
          .child(h_flex().pl(20).text_size(12).child(div().flex_1().min_w(0).child(sub)));
      }
      const s = it.s;
      const snip = String(s.s ?? "").replace(/\s+/g, " ").trim();
      const proj = (s.cwd || "").split("/").filter(Boolean).pop() || "session";
      return base(`s-${s.session}`)
        .child(h_flex().gap(8).items_center().child(div().w(12).flex_none().text_color(t.dim).child("◇")).child(div().flex_1().truncate().text_color(t.foreground).font_semibold().child(proj)).when(s.n > 1, (e) => e.child(div().text_size(11).text_color(t.dim).child(`${s.n} matches`))).child(div().text_size(11).text_color(t.dim).child(`${s.role === "user" ? "you" : "Claude"} · ${when(s.ts)}`)))
        .child(h_flex().pl(20).text_size(12).child(h_flex().flex_1().min_w(0).overflow_hidden().text_color(t.muted).children(marks(snip, ws).map(([x, m]) => div().flex_none().when(m, (d) => d.text_color(t.accent).font_semibold()).child(x.replace(/ /g, "\u00a0"))))));
    };

    const empty = !items.length;
    return v_flex()
      .id("search")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down" || (k === "n" && e.modifiers.control)) this.at = (this.at + 1) % Math.max(1, pick.length);
        else if (k === "up" || (k === "p" && e.modifiers.control)) this.at = (this.at + pick.length - 1) % Math.max(1, pick.length);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        h_flex().h(38).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
          .child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(t.foreground)),
      )
      .child(
        div()
          .id("search-list")
          .relative()
          .h(Math.min(LIST_H, Math.max(total, 40)))
          .min_h(0)
          .overflow_hidden()
          .on_scroll_wheel((e, cx) => {
            this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, maxScroll));
            cx.notify();
          })
          .children(
            empty
              ? [div().px(14).py(8).text_color(t.dim).child(this.filter ? "Nothing matches yet" : "Type to search")]
              : items.map((it, i) => (tops[i] + hOf(it) > this.scroll && tops[i] < this.scroll + LIST_H ? row(it, i) : null)).filter(Boolean),
          ),
      );
  }
}
