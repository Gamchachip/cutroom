"""Model registration through the editor, portable project and chat entry points."""
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import Error, sync_playwright

from project_edit import launch


ROOT = Path(__file__).resolve().parents[1]


def triangle_glb(name="카드.TXT", color=(1, 0, 0), external=False):
    positions = struct.pack("<9f", -1, -1, 0, 1, -1, 0, 0, 1, 0)
    doc = {
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
        "nodes": [{"name": name, "mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "material": 0}]}],
        "materials": [{"doubleSided": True, "pbrMetallicRoughness": {
            "baseColorFactor": [*color, 1], "metallicFactor": 0}}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
                       "min": [-1, -1, 0], "max": [1, 1, 0]}],
        "bufferViews": [{"buffer": 0, "byteLength": len(positions)}],
        "buffers": [{"byteLength": len(positions)}],
    }
    if external:
        doc["buffers"][0]["uri"] = "https://unavailable.invalid/model.bin"
    data = json.dumps(doc, ensure_ascii=False).encode()
    data += b" " * (-len(data) % 4)
    return (struct.pack("<4sIIII", b"glTF", 2, 28 + len(data) + len(positions), len(data), 0x4E4F534A)
            + data + struct.pack("<II", len(positions), 0x004E4942) + positions)


class ProjectModels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def editor(self):
        page = self.browser.new_page(accept_downloads=True)
        self.addCleanup(page.close)
        page.route("https://models.test/**", lambda route: route.fulfill(
            path=ROOT / (urlsplit(route.request.url).path.lstrip("/") or "index.html")))
        page.goto("https://models.test/")
        page.evaluate("window.cutroomReady")
        page.evaluate("""() => {const input = document.createElement('input');
          input.id = 'testFiles'; input.type = 'file'; document.body.append(input)}""")
        return page

    def import_model(self, page, name, data):
        page.set_input_files("#testFiles", {"name": "model.glb", "mimeType": "model/gltf-binary", "buffer": data})
        page.evaluate("name => CUTROOM_AI.importModel(name, document.querySelector('#testFiles').files[0])", name)

    def test_archive_preserves_glb_bytes_chat_and_history(self):
        page = self.editor()
        red = triangle_glb()
        self.import_model(page, "단말기", red)
        self.import_model(page, "Second alias", red)
        desc = page.evaluate("CutProject.context().models")
        self.assertEqual([m["name"] for m in desc], ["단말기", "Second alias"])
        self.assertEqual(desc[0]["nodes"], ["카드.TXT"])
        self.assertEqual(desc[0]["bounds"], {"min": [-1, -1, 0], "max": [1, 1, 0]})
        self.assertTrue(page.evaluate("(async () => (await sampleProjectFrames(CutProject.context())).every("
                                     "s => s.label.startsWith('MODEL') && s.image.startsWith('data:image/jpeg;')))()"))
        page.evaluate("""async () => {
          const canvas = document.createElement('canvas');
          await CutProject.importMedia([new File([await new Promise(r => canvas.toBlob(r))], 'plate.png',{type:'image/png'})]);
          const shot = {source:'M1',frames:20,sourceSeconds:0,layout:'clean',title:'',accent:'#123456',
            distortion:'none',distortionFrames:0,panelSources:[],volume:1,
            layers:[{id:'frozen',type:'group',prerender:true,layers:[{id:'m',type:'scene3d',model:'단말기',
              parts:[{name:'카드.TXT',in:0}]}]}]};
          CutProject.apply({action:'cut',message:'',observations:[],shots:[shot]},'3D');
        }""")
        preview = """async () => {const id = CUTROOM_AI.context().scenes[0].id;
          return CUTROOM_AI.preview(CUTROOM_AI.get(id),0,id)}"""
        first = page.evaluate(preview)
        with TemporaryDirectory() as directory:
            archive = Path(directory) / "shared.cutroom"
            page.click("#projectMenuBtn")
            with page.expect_download() as download:
                page.click("#saveProjectFile")
            download.value.save_as(archive)
            data = archive.read_bytes()
            length = struct.unpack_from("<I", data, 8)[0]
            manifest = json.loads(data[16:16 + length])
            glbs = [e for e in manifest["files"] if e["id"].startswith("model-")]
            self.assertEqual(len(glbs), 1)
            offset = 16 + length + glbs[0]["offset"]
            self.assertEqual(data[offset:offset + glbs[0]["size"]], red)

            with self.assertRaisesRegex(Error, r"parts\[0\]"):
                self.import_model(page, "단말기", triangle_glb(name="다른 부품"))
            self.assertEqual(page.evaluate(preview), first)
            self.import_model(page, "단말기", triangle_glb(color=(0, 0, 1)))
            blue = page.evaluate(preview)
            self.assertNotEqual(blue, first)
            page.click("#undo")
            self.assertEqual(page.evaluate(preview), first)
            page.click("#redo")
            self.assertEqual(page.evaluate(preview), blue)
            other = self.editor()
            other.set_input_files("#projectFile", archive)
            other.wait_for_function("document.querySelector('#toast').textContent.includes('원본 미디어를 열었습니다')")
            self.assertEqual(other.evaluate("CutProject.context().models"), desc)
            self.assertEqual(other.evaluate(preview), first)
            other.reload()
            other.evaluate("window.cutroomReady")
            self.assertEqual(other.evaluate(preview), first)
            other.click("#projectMenuBtn")
            other.click("#newProject")
            other.locator("#dialogActions button").first.click()
            other.wait_for_function("CutProject.context().models.length === 0")
            other.reload()
            other.evaluate("window.cutroomReady")
            self.assertEqual(other.evaluate("CutProject.context().models"), [])

    def test_editor_picker_and_rejected_inputs(self):
        page = self.editor()
        with self.assertRaises(Error):
            self.import_model(page, "broken", b"invalid")
        with self.assertRaises(Error):
            self.import_model(page, "linked", triangle_glb(external=True))
        self.assertEqual(page.evaluate("CutProject.context().models"), [])
        page.click("#openScene")
        picker = page.locator("#sceneModelFile")
        picker.set_input_files({"name": "책상.glb", "mimeType": "model/gltf-binary", "buffer": triangle_glb()})
        page.wait_for_function("document.querySelector('#layerKind').value === 'scene3d'")
        page.click("#addLayer")
        self.assertEqual(page.locator("#sceneModel").input_value(), "책상")
        page.locator("#dialogActions button").first.click()
        self.assertEqual(page.evaluate("CUTROOM_AI.get(CUTROOM_AI.context().scenes[0].id).layers"
                                       ".filter(l => l.type === 'scene3d').map(l => l.model)"), ["책상"])


if __name__ == "__main__":
    unittest.main()
