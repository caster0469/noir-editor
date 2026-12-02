"""Run the packaged app against tauri-driver and exercise a native GTK picker."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError


def until(check, detail):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.12)
    raise AssertionError(detail)


class WebDriver:
    def __init__(self, base, app):
        self.base = base
        session = self.send("POST", "/session", {
            "capabilities": {"alwaysMatch": {"tauri:options": {"application": str(app)}}}
        })
        self.session = "/session/" + session["sessionId"]

    def send(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        request = Request(
            self.base + path, data=data, method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urlopen(request, timeout=25) as response:
                return json.load(response).get("value")
        except HTTPError as error:
            raise RuntimeError(error.read().decode()) from error

    def js(self, source, *args, asynchronous=False):
        endpoint = "/execute/async" if asynchronous else "/execute/sync"
        return self.send("POST", self.session + endpoint, {"script": source, "args": args})

    def operation(self, operation, value=None):
        return self.js("""
          const [operation, input, done] = arguments;
          const request = input === null ? { operation } : { operation, input };
          window.__TAURI_INTERNALS__.invoke("noir", { request }).then(done, (error) => {
            done({ bridgeError: String(error) });
          });
        """, operation, value, asynchronous=True)

    def click(self, selector, text):
        return self.js("""
          const [selector, text] = arguments;
          const button = [...document.querySelectorAll(selector)]
            .find((element) => element.textContent.trim() === text);
          button?.click();
          return Boolean(button);
        """, selector, text)

    def handle(self):
        return self.send("GET", self.session + "/window")

    def handles(self):
        return self.send("GET", self.session + "/window/handles")

    def switch(self, handle):
        self.send("POST", self.session + "/window", {"handle": handle})

    def close(self):
        self.send("DELETE", self.session)


def xdo(*args):
    return subprocess.check_output(["xdotool", *args], text=True, timeout=15).strip()


def check_preview(driver, workspace):
    def observed():
        path = workspace / "observed.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def hosts(visible=False):
        args = ["xdotool", "search"] + (["--onlyvisible"] if visible else []) + ["--name", "^Noir · http://"]
        return subprocess.run(args, capture_output=True, text=True, check=False).stdout.splitlines()

    def button(text):
        return driver.click(".run-manager button:not(:disabled)", text)

    driver.js("""document.querySelector('button[aria-label="Run Manager"]').click()""")
    assert not hosts() and not observed()
    editor = xdo("search", "--onlyvisible", "--name", "^Noir$").splitlines()[-1]
    until(lambda: button("Run"), "Run did not become available")
    dialog = until(lambda: set(xdo("search", "--onlyvisible", "--name", "^Noir$").splitlines()) - {editor},
                   "No confirmation for fixture command")
    xdo("windowfocus", "--sync", dialog.pop())
    xdo("key", "--clearmodifiers", "alt+y")
    until(lambda: driver.js("return !!document.querySelector('.run-command option[value^=http]')"), "No fixture URL")
    assert not hosts() and not observed()
    assert button("Show preview")
    host = until(lambda: hosts(True), "Native preview did not open")[0]
    first = until(lambda: next((r for r in observed() if "ipc" in r), None), "No preview page report")
    assert first["ipc"] in ("denied", "unavailable") and first["visits"] == "1", first
    until(lambda: any("redirect" in r for r in observed()), "No redirect attempt")
    assert driver.operation("project")["ok"], "Editor lost IPC while preview was open"
    # The fixture is the first Run in this fresh application instance.
    url = driver.js("return document.querySelector('.run-command option[value^=http]').value")
    def preview(request):
        return driver.js("""
          const [request, done] = arguments;
          window.__TAURI_INTERNALS__.invoke('live_preview', {request}).then(done, error => done(String(error)));
        """, request, asynchronous=True)
    token = preview({"operation": "show", "id": 1, "url": url})
    assert isinstance(token, int), token
    first_window = driver.handle()
    known = set(driver.handles())
    assert driver.operation("newWindow")["ok"]
    second = until(lambda: set(driver.handles()) - known, "No second editor")
    driver.switch(second.pop())
    until(lambda: driver.js("return !!document.querySelector('.welcome h1')"), "Second editor was not ready")
    assert preview({"operation": "destroy", "token": token}) == "missing"
    assert preview({"operation": "resize", "token": token, "width": 45}) == "missing"
    assert preview({"operation": "show", "id": 1, "url": url}) == "missing"
    driver.switch(first_window)
    assert hosts(True) == [host]
    xdo("windowsize", "--sync", host, "620", "420")
    until(lambda: any(int(r.get("width", 10000)) < int(first["width"]) for r in observed()), "Child did not resize")
    assert button("Hide preview")
    until(lambda: not hosts(True), "Preview stayed visible")
    assert button("Show preview")
    until(lambda: hosts(True) == [host], "Show did not reuse the hidden preview")
    assert button("Reload preview")
    until(lambda: any(r.get("visits") == "2" for r in observed()), "Reload did not reuse the private store")
    assert button("Close preview")
    until(lambda: not hosts(), "Preview was not destroyed")
    assert button("Test child preview")
    until(lambda: hosts(True), "Embedded request did not fall back to its own window")
    assert driver.operation("project")["ok"], "Editor lost IPC after fallback"
    until(lambda: sum(r.get("visits") == "1" for r in observed()) == 2, "New preview reused old storage")
    assert button("Stop")
    until(lambda: not hosts(), "Run termination did not destroy its preview")
    assert not [r for r in observed() if "unexpected" in r], observed()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("application", type=Path)
    parser.add_argument("--driver", default="http://127.0.0.1:4444")
    parser.add_argument("--check-window-close", action="store_true", help="Exercise Alt+F4 using an X11 window manager")
    parser.add_argument("--preview-only", action="store_true", help="Run the child WebView regression with a local HTTP fixture")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="noir-native-") as temporary:
        workspace = Path(temporary).resolve() / "workspace"
        workspace.mkdir()
        file = workspace / "main.ts"
        outside = workspace.parent / "outside.txt"
        file.write_bytes('\ufeffconst title = "日本語";\r\n'.encode())
        if args.preview_only:
            (workspace / "preview.mjs").write_bytes(Path(__file__).with_name("preview.mjs").read_bytes())
        (workspace / "package.json").write_text(json.dumps({
            "packageManager": "npm@11.0.0",
            "scripts": {"dev": "node preview.mjs" if args.preview_only else "node main.ts", "test": "node --check main.ts"},
        }), encoding="utf8")
        outside.write_text("private", encoding="utf8")
        driver = WebDriver(args.driver, args.application.resolve())
        try:
            until(lambda: driver.js("return document.querySelector('.welcome h1')?.textContent"), "Noir never reached the welcome screen")
            # Exercise the real Tauri ACL: valid calls must reach Rust, not be denied by IPC.
            detected = driver.js("""
              const done = arguments[0];
              window.__TAURI_INTERNALS__.invoke('detect_environment', {tool: 'node', refresh: false})
                .then(value => done({value}), error => done({error: String(error)}));
            """, asynchronous=True)
            assert "value" in detected, detected
            rejected = driver.js("""
              const done = arguments[0];
              window.__TAURI_INTERNALS__.invoke('open_local_url', {id: 1, url: 'https://example.com'})
                .then(() => done('unexpected success'), error => done(String(error)));
            """, asynchronous=True)
            assert rejected == "invalid", rejected
            first_window = driver.handle()
            assert driver.operation("read", str(file)) == {"ok": False, "error": "outside"}
            assert driver.operation("terminalOpen", {"size": {"cols": 80, "rows": 24}}) == {"ok": False, "error": "outside"}
            assert driver.operation("settings", {"locale": "en"})["ok"]
            until(lambda: driver.click(".welcome-actions button", "Open FolderCtrl ⇧ O"), "The Open Folder button did not appear")
            # The GTK chooser is outside the WebView and is operated through X11.
            chooser = xdo("search", "--sync", "--onlyvisible", "--name", "^Open Folder$").splitlines()[-1]
            xdo("windowfocus", "--sync", chooser)
            # Enter a directory in browse mode. GTK starts on Recent with no selection.
            xdo("key", "--clearmodifiers", "alt+Home")
            time.sleep(0.4)
            xdo("key", "--clearmodifiers", "ctrl+l")
            time.sleep(0.2)
            xdo("type", "--clearmodifiers", str(workspace))
            xdo("key", "--clearmodifiers", "End", "Return")
            until(lambda: driver.click(".tree button", file.name), "The chosen folder did not open")
            if args.preview_only:
                check_preview(driver, workspace)
                print("Native preview smoke passed")
                return
            document = until(lambda: driver.js("return document.querySelector('.cm-content')?.textContent"), "The editor did not mount")
            assert "日本語" in document
            project = driver.operation("detectProject")["value"]
            assert project["packageManager"] == "npm", project
            assert project["commands"] == [
                {"kind": "run", "program": "npm", "args": ["run", "dev"]},
                {"kind": "test", "program": "npm", "args": ["run", "test"]},
            ], project
            missing = driver.js("""
              const done = arguments[0];
              window.__TAURI_INTERNALS__.invoke('project_process', {
                request: {operation: 'status', id: 1}
              }).then(() => done('unexpected success'), error => done(String(error)));
            """, asynchronous=True)
            assert missing == "missing", missing
            assert driver.operation("read", str(outside)) == {"ok": False, "error": "outside"}
            assert driver.operation("read", str(file))["value"]["eol"] == "crlf"
            first_xid = xdo("search", "--onlyvisible", "--name", "^Noir$").splitlines()[-1]
            xdo("windowfocus", "--sync", first_xid)
            xdo("key", "--clearmodifiers", "ctrl+grave")
            until(lambda: driver.js("""
                const button = document.querySelector('button[aria-label="New Terminal"]');
                if (!button || button.disabled) return false;
                button.click();
                return true;
            """), "The integrated terminal could not be started")
            until(lambda: driver.js("return document.activeElement?.matches('.xterm-helper-textarea')"),
                  "The terminal input did not receive focus")
            xdo("type", "--clearmodifiers", r"printf '\033[31m%s%s\033[0m\n' noir-pty -ready")
            xdo("key", "--clearmodifiers", "Return")
            until(lambda: driver.js("""
                return [...document.querySelectorAll('.xterm-rows > div')].some((row) =>
                  [...row.querySelectorAll('.xterm-fg-1')].map(span => span.textContent).join('').includes('noir-pty-ready'));
            """), "The native terminal did not display ANSI shell output")
            xdo("key", "--clearmodifiers", "ctrl+grave")
            driver.js("document.querySelector('.cm-content').focus()")
            xdo("key", "--clearmodifiers", "ctrl+Home", "End")
            xdo("type", "--clearmodifiers", " // saved")
            xdo("key", "--clearmodifiers", "ctrl+s")
            until(lambda: b"// saved" in file.read_bytes(), "The native save did not reach disk")
            assert file.read_bytes().startswith(b"\xef\xbb\xbf") and b"\r\n" in file.read_bytes()

            xdo("type", "--clearmodifiers", " pending")
            until(lambda: driver.js("return document.querySelector('.statusbar').textContent.includes('Unsaved')"), "The edited buffer was not marked dirty")
            replacement = workspace / "replacement"
            replacement.write_text("external update", encoding="utf8")
            os.replace(replacement, file)
            until(lambda: driver.js("return document.querySelector('.disk-notice')?.textContent"), "No watcher notification arrived")
            xdo("key", "--clearmodifiers", "ctrl+s")
            until(lambda: driver.js("return document.querySelector('[role=alert]')?.textContent"), "No save-conflict error appeared")
            assert file.read_text() == "external update"

            assert driver.operation("newWindow")["ok"], "Creating a second window failed"
            handles = until(lambda: [handle for handle in driver.handles() if handle != first_window], "No second WebView appeared")
            driver.switch(handles[0])
            until(lambda: driver.js("return document.querySelector('.welcome h1')?.textContent"), "Second window did not reach the welcome screen")
            assert driver.operation("read", str(file)) == {"ok": False, "error": "outside"}
            assert driver.operation("terminalRead", 1) == {"ok": False, "error": "missing"}
            assert driver.operation("settings", {"theme": "light"})["ok"]
            driver.switch(first_window)
            until(lambda: driver.js("return document.documentElement.dataset.theme === 'light'"), "Settings did not propagate")
            assert "pending" in driver.js("return document.querySelector('.cm-content').textContent")
            assert driver.operation("terminalClose", 1)["ok"]
            if args.check_window_close:
                xdo("windowactivate", "--sync", first_xid)
                known_windows = set(xdo("search", "--onlyvisible", "--name", "^Noir$").splitlines())
                xdo("key", "--clearmodifiers", "alt+F4")
                modal = until(lambda: next(iter(
                    set(xdo("search", "--onlyvisible", "--name", "^Noir$").splitlines()) - known_windows
                ), None), "No native unsaved-changes dialog appeared")
                xdo("windowfocus", "--sync", modal)
                xdo("key", "--clearmodifiers", "Escape")
                until(lambda: modal not in xdo("search", "--onlyvisible", "--name", "^Noir$").splitlines(),
                      "The unsaved-changes dialog did not cancel")
                assert "pending" in driver.js("return document.querySelector('.cm-content').textContent")
            print("Native WebKitGTK smoke passed")
        finally:
            driver.close()


if __name__ == "__main__":
    main()
