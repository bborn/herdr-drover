#!/usr/bin/env python3
"""Follow a Claude Code subagent's transcript in a terminal, readably.

Usage: claude-subagent-view.py <subagents/agent-<id>.jsonl>

Prints the task it was given, what it says, and one line per tool call, then
keeps following the file as the subagent works. Ctrl+C ends it.
"""
import json
import os
import shutil
import sys
import time

DIM, BOLD, CYAN, RED, RESET = "\033[2m", "\033[1m", "\033[36m", "\033[31m", "\033[0m"
KEYS = ("command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "skill")


def width():
    return max(40, shutil.get_terminal_size((100, 30)).columns)


def one_line(s, room):
    s = " ".join(str(s).split())
    return s if len(s) <= room else s[: room - 1] + "…"


def tool_line(block):
    name = block.get("name", "tool")
    inp = block.get("input") or {}
    detail = next((inp[k] for k in KEYS if isinstance(inp.get(k), str) and inp.get(k)), "")
    if not detail and inp:
        detail = json.dumps(inp)
    return f"{CYAN}→ {name}{RESET} {DIM}{one_line(detail, width() - len(name) - 4)}{RESET}"


def show(entry, first):
    msg = entry.get("message") or {}
    role = msg.get("role") or entry.get("type")
    content = msg.get("content")
    blocks = [{"type": "text", "text": content}] if isinstance(content, str) else (content or [])
    for b in blocks:
        kind = b.get("type")
        if role == "user" and kind == "text" and first[0]:
            first[0] = False
            print(f"{BOLD}Task{RESET}")
            print(b.get("text", "").strip())
            print(f"{DIM}{'─' * min(width(), 80)}{RESET}")
        elif role == "assistant" and kind == "text" and b.get("text", "").strip():
            print()
            print(b["text"].strip())
        elif role == "assistant" and kind == "tool_use":
            print(tool_line(b))
        elif role == "user" and kind == "tool_result" and b.get("is_error"):
            text = b.get("content")
            if isinstance(text, list):
                text = " ".join(x.get("text", "") for x in text if isinstance(x, dict))
            print(f"  {RED}{one_line(text or 'error', width() - 4)}{RESET}")
    sys.stdout.flush()


def main():
    path = sys.argv[1]
    meta_path = path[: -len(".jsonl")] + ".meta.json"
    try:
        with open(meta_path) as f:
            meta = json.load(f)
        print(f"{BOLD}{meta.get('description', '')}{RESET}  {DIM}{meta.get('agentType', '')} · {meta.get('model', '')}{RESET}\n")
    except Exception:
        pass
    first = [True]
    pos, buf = 0, ""
    while True:
        try:
            with open(path) as f:
                f.seek(pos)
                chunk = f.read()
                pos = f.tell()
        except FileNotFoundError:
            chunk = ""
        buf += chunk
        *lines, buf = buf.split("\n")
        for line in lines:
            if line.strip():
                try:
                    show(json.loads(line), first)
                except Exception:
                    pass
        time.sleep(0.5)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
