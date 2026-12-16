#!/usr/bin/env python3
"""Keeps a full-text index of what was said in Claude Code sessions.

Reads ~/.claude/projects/*/*.jsonl, only what was added since the last run, and stores
the text of user and assistant messages (not tool output) in a SQLite FTS5 trigram index
at ~/.cache/drover-search/index.db, so a substring search takes milliseconds.
Exits at once when another copy is running.
"""
import fcntl, glob, json, os, sqlite3, sys, time

HOME = os.path.expanduser("~")
DB = os.path.join(HOME, ".cache", "drover-search", "index.db")
SRC = os.path.join(HOME, ".claude", "projects", "*", "*.jsonl")
MAX_TEXT = 6000

def texts(d):
    m = d.get("message") or {}
    c = m.get("content")
    if isinstance(c, str):
        yield c
    elif isinstance(c, list):
        for b in c:
            if isinstance(b, dict) and b.get("type") == "text" and b.get("text"):
                yield b["text"]

def main():
    os.makedirs(os.path.dirname(DB), exist_ok=True)
    lock = open(DB + ".lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return
    db = sqlite3.connect(DB, timeout=30)
    db.execute("pragma journal_mode=wal")
    db.execute("pragma synchronous=off")
    db.execute("create table if not exists files(path text primary key, off integer)")
    db.execute(
        "create virtual table if not exists msgs using fts5("
        "text, session unindexed, cwd unindexed, ts unindexed, role unindexed, tokenize='trigram')"
    )
    done = dict(db.execute("select path, off from files"))
    started = time.time()
    n = 0
    for path in glob.glob(SRC):
        try:
            size = os.path.getsize(path)
        except OSError:
            continue
        off = done.get(path, 0)
        if size < off:  # rewritten: start over for this session
            db.execute("delete from msgs where session = ?", (os.path.basename(path)[:-6],))
            off = 0
        if size == off:
            continue
        session = os.path.basename(path)[:-6]
        try:
            f = open(path, "rb")
        except OSError:
            continue
        f.seek(off)
        buf = f.read()
        f.close()
        end = buf.rfind(b"\n") + 1  # only whole lines
        if end == 0:
            continue
        rows = []
        for line in buf[:end].split(b"\n"):
            if b'"type":"user"' not in line and b'"type":"assistant"' not in line:
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if d.get("isMeta") or d.get("isSidechain"):
                continue
            role = d.get("type")
            for t in texts(d):
                t = t.strip()
                if len(t) < 3 or t.startswith("<system-reminder>") or t.startswith("<command-name>") or t.startswith("<local-command"):
                    continue
                rows.append((t[:MAX_TEXT], session, d.get("cwd") or "", d.get("timestamp") or "", role))
        db.executemany("insert into msgs(text, session, cwd, ts, role) values (?,?,?,?,?)", rows)
        db.execute("insert or replace into files(path, off) values (?,?)", (path, off + end))
        n += len(rows)
        if n and n % 20000 < len(rows):
            db.commit()
        if "--quick" in sys.argv and time.time() - started > 8:
            break
    db.commit()
    db.close()

main()
