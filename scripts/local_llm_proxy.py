#!/usr/bin/env python3
"""Minimal Ollama-compatible proxy in front of llama.cpp llama-server."""
import json
import os
import sys
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LLAMA = os.environ.get("LLAMA_SERVER_URL", "http://127.0.0.1:8080").rstrip("/")
MODEL = os.environ.get("LOCAL_LLM_MODEL", "qwen4-35b")


def llamacpp(payload: dict, stream: bool):
    req = urllib.request.Request(
        LLAMA + "/v1/chat/completions",
        data=json.dumps(payload, ensure_ascii=False).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    return urllib.request.urlopen(req, timeout=600)


def collect(payload: dict) -> str:
    with llamacpp(payload, False) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    return body.get("choices", [{}])[0].get("message", {}).get("content", "") or ""


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def send_json(self, obj, status=200):
        raw = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.rstrip("/") == "/api/tags":
            self.send_json({"models": [{"name": MODEL, "model": MODEL}]})
            return
        if self.path.rstrip("/") in ("/health", "/"):
            self.send_json({"ok": True, "model": MODEL})
            return
        self.send_json({"error": "not found"}, 404)

    def do_POST(self):
        if self.path.rstrip("/") not in ("/api/generate", "/api/chat"):
            self.send_json({"error": "not found"}, 404)
            return
        length = int(self.headers.get("Content-Length", "0"))
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except Exception as exc:
            self.send_json({"error": f"bad json: {exc}"}, 400)
            return
        prompt = body.get("prompt") or ""
        options = body.get("options") or {}
        payload = {
            "model": MODEL,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": options.get("temperature", 0.15),
            "max_tokens": options.get("num_predict", 512),
            "stream": bool(body.get("stream")),
        }
        try:
            if not payload["stream"]:
                text = collect(payload)
                self.send_json({"response": text, "done": True})
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "close")
            self.end_headers()
            with llamacpp(payload, True) as resp:
                for raw in resp:
                    line = raw.decode("utf-8", "replace").strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        obj = json.loads(data)
                    except Exception:
                        continue
                    delta = obj.get("choices", [{}])[0].get("delta", {})
                    text = delta.get("content") or ""
                    if text:
                        self.wfile.write((json.dumps({"response": text, "done": False}, ensure_ascii=False) + "\n").encode())
                        self.wfile.flush()
            self.wfile.write(b'{"response":"","done":true}\n')
            self.wfile.flush()
        except urllib.error.HTTPError as exc:
            self.send_json({"error": f"llama-server HTTP {exc.code}"}, 502)
        except Exception as exc:
            self.send_json({"error": str(exc)}, 502)


if __name__ == "__main__":
    port = int(os.environ.get("PROXY_PORT", "11434"))
    print(f"local llm proxy {MODEL} -> {LLAMA} on 127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
