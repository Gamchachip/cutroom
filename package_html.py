"""Build a portable, offline CUTROOM.html using only the Python standard library."""

import base64
import html
import json
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parent


def read(path):
    return path.read_text(encoding="utf-8-sig")


def data_url(path, mime):
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def build():
    page = read(ROOT / "index.html")
    css = read(ROOT / "studio.css")
    resources = {}
    for path in sorted((ROOT / "vendor").glob("*.js")):
        # Classic scripts are inlined below. Only dynamically loaded codecs need data URLs.
        if f'<script src="vendor/{path.name}"></script>' in page:
            continue
        resources[path.relative_to(ROOT).as_posix()] = data_url(path, "application/javascript")

    def stylesheet_asset(match):
        path = match.group(1)
        encoded = resources.get(path) or data_url(ROOT / path, "font/woff2")
        return f'url("{encoded}")'

    css = re.sub(r"url\(['\"]((?:assets|ui)/[^'\"]+)['\"]\)", stylesheet_asset, css)
    page, count = re.subn(r'<link rel="stylesheet" href="studio\.css"\s*/?>', lambda _: f"<style>{css}</style>", page)
    if count != 1:
        raise ValueError("Expected one editor stylesheet")

    def inline_script(match):
        path = ROOT / match.group(1)
        if path.parent == ROOT / "vendor":
            # Keep third-party source bytes (including shader literals) intact.
            return f'<script src="{data_url(path, "application/javascript")}"></script>'
        source = read(path)
        source = re.sub(r"</script", lambda _: r"<\/script", source, flags=re.IGNORECASE)
        return f"<script>{source}</script>"

    page = re.sub(r'<script src="([^"]+)"></script>', inline_script, page)
    resource_script = "<script>window.CutroomResources=" + json.dumps(resources, separators=(",", ":")) + ";</script>"
    notices = [ROOT / "vendor/NOTICE.md"]
    notices.extend(sorted((ROOT / "ui").glob("*LICENSE*")))
    notices.extend(p for p in sorted((ROOT / "vendor/licenses").glob("*")) if p.is_file())
    credits = "\n\n".join(path.name + "\n" + read(path) for path in notices)
    page = page.replace("</head>", resource_script + "</head>", 1)
    page = page.replace("</body>", '<template id="licenses"><pre>' + html.escape(credits) + "</pre></template></body>", 1)
    output = ROOT / "CUTROOM.html"
    output.write_text(page, encoding="utf-8")
    print(f"{output.name}: {output.stat().st_size:,} bytes")


if __name__ == "__main__":
    build()
