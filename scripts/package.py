"""Embed the compiled simulation and web assets in a portable HTML file."""

from base64 import b64encode
from pathlib import Path
import sys

root = Path(__file__).resolve().parent.parent
web = root / "web"
destination = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "dist" / "index.html"
wasm = root / "target" / "wasm32-unknown-unknown" / "release" / "wingbeat.wasm"
worker = (web / "worker.js").read_text(encoding="utf-8").replace(
    "WINGBEAT_WASM_PAYLOAD", b64encode(wasm.read_bytes()).decode("ascii")
)
result = (web / "index.html").read_text(encoding="utf-8")
license_text = (root / "LICENSE").read_text(encoding="utf-8").strip()
result = result.replace("<!doctype html>", f"<!doctype html>\n<!--\n{license_text}\n-->", 1)
for marker, content in [
    ("WINGBEAT_STYLES", (web / "styles.css").read_text(encoding="utf-8")),
    ("WINGBEAT_UI", (web / "ui.js").read_text(encoding="utf-8")),
    ("WINGBEAT_WORKER", worker),
]:
    result = result.replace("/* " + marker + " */", content)
destination.parent.mkdir(parents=True, exist_ok=True)
destination.write_text(result, encoding="utf-8")
print(destination)
