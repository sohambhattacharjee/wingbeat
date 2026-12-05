"""Embed the compiled simulation and web assets in a portable HTML file."""

from base64 import b64encode
from pathlib import Path
import sys

root = Path(__file__).resolve().parent.parent
web = root / "web"
drought = root / "data" / "drought"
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
    ("WINGBEAT_DROUGHT_STYLES", (web / "drought.css").read_text(encoding="utf-8")),
    ("WINGBEAT_DROUGHT_WORKSPACE", (web / "drought.html").read_text(encoding="utf-8")),
    ("WINGBEAT_UI", (web / "ui.js").read_text(encoding="utf-8")),
    ("WINGBEAT_DROUGHT_RENDERER", (web / "drought-map.js").read_text(encoding="utf-8")),
    ("WINGBEAT_DROUGHT_UI", (web / "drought.js").read_text(encoding="utf-8")),
    ("WINGBEAT_APP", (web / "app.js").read_text(encoding="utf-8")),
    ("WINGBEAT_DROUGHT_MAP", (drought / "map-v1.json").read_text(encoding="utf-8")),
    ("WINGBEAT_DROUGHT_MONITOR", b64encode((drought / "monitor-v1.bin").read_bytes()).decode("ascii")),
    ("WINGBEAT_DROUGHT_RELIEF", b64encode((drought / "relief-v1.png").read_bytes()).decode("ascii")),
    ("WINGBEAT_WORKER", worker),
]:
    result = result.replace("/* " + marker + " */", content)
destination.parent.mkdir(parents=True, exist_ok=True)
destination.write_text(result, encoding="utf-8")
print(destination)
