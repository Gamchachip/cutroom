"""Inspect footage and render a Codex-authored edit with the CUTROOM browser engine."""
import argparse
import base64
import json
import os
from pathlib import Path
import sys
import tempfile

from playwright.sync_api import Error as BrowserError, sync_playwright

ROOT = Path(__file__).resolve().parent
FORMATS = {".mp4", ".webm", ".mov", ".m4v", ".png", ".jpg", ".jpeg", ".webp"}


def sources(paths, directory, formats):
    files = paths if paths is not None else sorted(
        (p for p in directory.glob("*") if p.suffix.lower() in formats), key=lambda p: p.name.casefold()
    )
    for p in files:
        if not p.is_file():
            raise ValueError(f"Missing input: {p}")
    return [str(p.resolve()) for p in files]


def launch(pw):
    channels = ["msedge", "chrome", None] if os.name == "nt" else ["chrome", None]
    for channel in channels:
        try:
            return pw.chromium.launch(channel=channel, headless=True)
        except BrowserError:
            pass
    raise RuntimeError("Install Edge or Chrome, or run: python -m playwright install chromium")


def attach(page, files, expression):
    field = page.locator("#automationFiles")
    field.set_input_files(files)
    page.evaluate(f"async () => {{const f = Array.from(document.querySelector('#automationFiles').files); {expression} }}")


def write_image(data, path):
    prefix = "data:image/jpeg;base64,"
    if not data.startswith(prefix):
        raise RuntimeError("The editor returned an invalid preview.")
    path.write_bytes(base64.b64decode(data[len(prefix):], validate=True))


def render(page, args, work):
    plan = json.loads(args.plan.read_text(encoding="utf-8-sig"))
    if plan.get("action") not in ("cut", "revise"):
        raise ValueError("Rendering needs a cut or revise plan.")
    page.evaluate("([plan,request])=>CutProject.apply(plan,request)", [plan, args.request])
    page.click("#projectMenuBtn")
    with page.expect_download(timeout=180000) as download:
        page.click("#saveProjectFile")
    download.value.save_as(work / "teaser.cutroom")
    page.click("#exportBtn")
    page.select_option("#exportSize", str(args.height))
    page.select_option("#exportFps", "30")
    page.locator("#dialogActions button").first.click()
    page.wait_for_function("""() => document.querySelector('#finishExport') ||
        document.querySelector('#progressLabel').textContent.includes('오류')""", timeout=1800000)
    if not page.locator("#finishExport").count():
        raise RuntimeError(page.locator("#progressLabel").inner_text())
    with page.expect_download(timeout=120000) as download:
        page.get_by_role("button", name="다시 다운로드").click()
    movie = work / "teaser.mp4"
    download.value.save_as(movie)
    attach(page, [str(movie)], "await CUTROOM_AI.openReference(f[0]);")
    info = page.evaluate("CUTROOM_AI.context().reference")
    if info["duration"] <= 0 or not info["width"]:
        raise RuntimeError("Export could not be decoded.")
    write_image(page.evaluate("d=>CUTROOM_AI.referenceSheet(0,d,12)", info["duration"]), work / "preview.jpg")
    return info


def run(args):
    directory = args.out.resolve()
    if directory.exists():
        raise ValueError(f"Output already exists: {directory}. Choose a new revision directory.")
    files = sources(args.media, ROOT / "media", FORMATS) if args.media or not args.project else []
    references = []
    if args.command == "inspect":
        references = sources([args.reference] if args.reference else None, ROOT / "references", {".mp4",".mov",".webm",".m4v"})
        if len(references) > 1:
            raise ValueError("Multiple reference videos found. Choose one with --reference.")
    if not files and not args.project and not references and not args.font and not args.model:
        raise ValueError("Add footage with --media, a GLB with --model, or open a --project.")
    directory.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=directory.parent) as temporary, sync_playwright() as pw:
        work = Path(temporary) / "result"
        work.mkdir()
        browser = launch(pw)
        try:
            page = browser.new_page(accept_downloads=True)
            page.set_default_timeout(180000)
            page.goto((ROOT / "CUTROOM.html").as_uri())
            page.evaluate("window.cutroomReady")
            page.evaluate("""() => {const f=document.createElement('input'); f.type='file';
                f.multiple=true; f.id='automationFiles'; f.hidden=true; document.body.append(f);}""")
            if args.project:
                page.set_input_files("#projectFile", str(args.project.resolve()))
                page.wait_for_function("""() => /프로젝트와 원본 미디어를 열었습니다|프로젝트 파일 열기 오류/.test(document.querySelector('#toast').textContent)""")
                if "오류" in page.locator("#toast").inner_text():
                    raise ValueError(page.locator("#toast").inner_text())
            if files:
                attach(page, files, "await CutProject.importMedia(f);")
            for name, path in args.font or []:
                file = Path(path).resolve(strict=True)
                attach(page, [str(file)], f"await CUTROOM_AI.importFont({json.dumps(name)},f[0]);")
            for name, path in args.model or []:
                file = Path(path).resolve(strict=True)
                attach(page, [str(file)], f"await CUTROOM_AI.importModel({json.dumps(name)},f[0]);")
            if references:
                attach(page, references, "await CUTROOM_AI.openReference(f[0]);")
            if args.command == "inspect":
                context = page.evaluate("CutProject.context()")
                (work / "context.json").write_text(json.dumps(context, ensure_ascii=False, indent=2), encoding="utf8")
                if args.range:
                    if not references:
                        raise ValueError("--range requires a reference.")
                    write_image(page.evaluate("([a,b])=>CUTROOM_AI.referenceSheet(a,b,16)", args.range), work / "detail.jpg")
                    if args.motion_fps is not None or args.region or args.track:
                        options = {"fps": args.motion_fps if args.motion_fps is not None else 30,
                                   "regions": args.region or [[0, 0, 1, 1]], "tracks": args.track or []}
                        motion = page.evaluate("([a,b,o])=>CUTROOM_AI.referenceMotion(a,b,o)", [*args.range, options])
                        for sheet in motion.pop("sheets"):
                            write_image(sheet["image"], work / f"region-{sheet['region']:02d}-{sheet['page']:02d}.jpg")
                        (work / "motion.json").write_text(json.dumps(motion, ensure_ascii=False, indent=2), encoding="utf8")
                else:
                    if args.motion_fps is not None or args.region or args.track:
                        raise ValueError("--motion-fps, --region and --track require --range.")
                    sheets = page.evaluate("sampleProjectFrames(CutProject.context())")
                    for i, sheet in enumerate(sheets):
                        kind = sheet["label"].split(" ", 1)[0].lower()
                        write_image(sheet["image"], work / f"{i+1:02d}-{kind}.jpg")
                result = {"media":len(context["media"]), "clips":len(context["clips"]), "models":len(context["models"])}
            else:
                result = render(page,args,work)
        finally:
            browser.close()
        work.rename(directory)
    print(json.dumps({"output":str(directory), **result},ensure_ascii=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("inspect", "render"):
        sub = commands.add_parser(command)
        sub.add_argument("--media", type=Path, nargs="+", help="Game footage, in stable M1, M2 order")
        sub.add_argument("--project", type=Path, help="Existing editable .cutroom file")
        sub.add_argument("--font", nargs=2, action="append", metavar=("NAME", "FILE"),
                         help="Embed a WOFF2, TTF or OTF under a layer fontAsset name (repeatable)")
        sub.add_argument("--model", nargs=2, action="append", metavar=("NAME", "FILE"),
                         help="Embed a self-contained GLB 2.0 under a scene3d model name (repeatable)")
        sub.add_argument("--out", type=Path, required=True, help="New output directory")
        if command == "inspect":
            sub.add_argument("--reference", type=Path)
            sub.add_argument("--range", type=float, nargs=2, metavar=("START","END"))
            sub.add_argument("--motion-fps", type=float, help="Sample the selected half-open interval at this rate")
            sub.add_argument("--region", type=float, nargs=4, action="append", metavar=("X","Y","W","H"),
                             help="Contact sheet for this normalized crop (repeat for independent objects)")
            sub.add_argument("--track", type=float, nargs=4, action="append", metavar=("X","Y","W","H"),
                             help="Track a distinct patch visible in the last sample, within a vertical corridor")
        else:
            sub.add_argument("--plan", type=Path, required=True)
            sub.add_argument("--height", type=int, choices=[540,720,1080], default=1080)
            sub.add_argument("--request", default="프로젝트 채팅 편집")
    try:
        run(parser.parse_args())
    except (OSError, ValueError, RuntimeError, BrowserError) as exc:
        sys.exit(str(exc))


if __name__ == "__main__":
    main()

