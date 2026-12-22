#!/usr/bin/env python3
"""Claude Code subagents still running, per Herdr agent.

Usage: claude-subagents.py '["t14t", "t159"]'   (addresses of claude-code agents)
Prints {"t14t": [{"id", "type", "desc", "model", "started"}], ...}.

Claude Code runs subagents inside its own process, so Herdr has no terminal
for them. Claude Code writes them down instead:
  <config>/sessions/<pid>.json              which session a claude process is in
  <project>/<session>/subagents/agent-<id>.meta.json   type, description, toolUseId
  <project>/<session>.jsonl                 gets a <task-notification> with
                                            <task-id>id</task-id> when a
                                            background one finishes, or the
                                            tool_result for a foreground one.
"""
import glob
import json
import mmap
import os
import subprocess
import sys
import time

CACHE = os.path.expanduser("~/.cache/herdr-claude-subagents.json")
RECENT_S = 12 * 3600  # subagents started longer ago than this are not looked at


def load_cache():
    try:
        with open(CACHE) as f:
            return json.load(f)
    except Exception:
        return {"pids": {}, "done": []}


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except Exception:
        return False


def pid_of(addr, cache):
    pid = cache["pids"].get(addr)
    if pid and alive(pid):
        return pid
    try:
        out = subprocess.run(["hc", "get", addr, "--json"], capture_output=True, text=True, timeout=5).stdout
        d = json.loads(out)
        pid = (d.get("foreground") or {}).get("pid") or d.get("pid")
    except Exception:
        pid = None
    if pid:
        cache["pids"][addr] = pid
    return pid


def session_of(pid):
    dirs = glob.glob(os.path.expanduser("~/.claude*/"))
    if os.environ.get("CLAUDE_CONFIG_DIR"):
        dirs.append(os.environ["CLAUDE_CONFIG_DIR"])
    for config in dirs:
        path = os.path.join(config, "sessions", f"{pid}.json")
        if os.path.exists(path):
            try:
                with open(path) as f:
                    sid = json.load(f).get("sessionId")
            except Exception:
                continue
            if sid:
                hits = glob.glob(os.path.join(config, "projects", "*", f"{sid}.jsonl"))
                if hits:
                    return hits[0]
    return None


def contains(path, needles):
    try:
        with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
            return [m.find(n.encode()) >= 0 for n in needles]
    except Exception:
        return [False for _ in needles]


def running(transcript, cache):
    folder = transcript[: -len(".jsonl")]
    now = time.time()
    done = set(cache["done"])
    out = []
    for meta_path in glob.glob(os.path.join(folder, "subagents", "agent-*.meta.json")):
        aid = os.path.basename(meta_path)[len("agent-"):-len(".meta.json")]
        if aid in done:
            continue
        started = os.path.getmtime(meta_path)
        if now - started > RECENT_S:
            continue
        try:
            with open(meta_path) as f:
                meta = json.load(f)
        except Exception:
            continue
        if meta.get("requestShape") == "background":
            needle = f"<task-id>{aid}</task-id>"
        else:
            needle = f'"tool_use_id":"{meta.get("toolUseId")}"'
        if contains(transcript, [needle])[0]:
            cache["done"].append(aid)
            continue
        out.append({
            "id": aid,
            "type": meta.get("agentType") or "agent",
            "desc": meta.get("description") or "",
            "model": meta.get("model"),
            "started": int(started * 1000),
            "path": meta_path[: -len(".meta.json")] + ".jsonl",
        })
    out.sort(key=lambda a: a["started"])
    return out


def main():
    addrs = json.loads(sys.argv[1]) if len(sys.argv) > 1 else []
    cache = load_cache()
    result = {}
    for addr in addrs:
        pid = pid_of(addr, cache)
        transcript = pid and session_of(pid)
        if transcript:
            kids = running(transcript, cache)
            if kids:
                result[addr] = kids
    cache["done"] = cache["done"][-2000:]
    try:
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        with open(CACHE, "w") as f:
            json.dump(cache, f)
    except Exception:
        pass
    print(json.dumps(result))


if __name__ == "__main__":
    main()
