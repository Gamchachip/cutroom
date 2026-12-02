"""Exercise GLB depth, part animation, compositing and random access on a real WebGL surface."""
import base64
import json
import struct
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

from project_edit import launch


ROOT = Path(__file__).resolve().parents[1]


def triangle_glb(external=False):
    positions = struct.pack("<9f", -1, -.8, 0, 1, -.8, 0, 0, 1, 0)
    doc = {
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0, 1]}],
        "nodes": [
            {"name": "Front.red", "mesh": 0, "translation": [0, 0, .3]},
            {"name": "Rear:blue", "mesh": 1, "translation": [0, 0, -.3]},
        ],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "material": i}]} for i in range(2)],
        "buffers": [{"byteLength": len(positions)}],
        "bufferViews": [{"buffer": 0, "byteLength": len(positions)}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
                       "min": [-1, -.8, 0], "max": [1, 1, 0]}],
        "extensionsUsed": ["KHR_materials_unlit"], "extensionsRequired": ["KHR_materials_unlit"],
        "materials": [{"doubleSided": True, "extensions": {"KHR_materials_unlit": {}},
                       "pbrMetallicRoughness": {"baseColorFactor": rgba}}
                      for rgba in [[1, 0, 0, 1], [0, 0, 1, 1]]],
    }
    if external:
        doc["buffers"][0]["uri"] = "https://unused.example/buffer.bin"
    data = json.dumps(doc).encode()
    data += b" " * (-len(data) % 4)
    chunks = struct.pack("<I4s", len(data), b"JSON") + data
    chunks += struct.pack("<I4s", len(positions), b"BIN\0") + positions
    return base64.b64encode(struct.pack("<4sII", b"glTF", 2, len(chunks) + 12) + chunks).decode()


class Scene3D(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)
        cls.page = cls.browser.new_page()
        for src in ["vendor/three-glb.min.js", "scene-3d.js", "scene-model.js", "scene-renderer.js"]:
            cls.page.add_script_tag(path=ROOT / src)
        cls.page.context.set_offline(True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def test_seeking_depth_camera_and_duplicate_instances(self):
        result = self.page.evaluate("""async b64 => {
          const glb = await CutThree.parseGLB(Uint8Array.from(atob(b64), c=>c.charCodeAt(0)).buffer);
          window.CutSceneModels = {resolve: () => glb};
          const layer = {id:'props',type:'scene3d',model:'triangles',shadow:false,
            camera:{position:[0,0,5],target:[0,0,0],keys:[{f:12,position:[0,0,-5],ease:'hold'}]},
            parts:[{name:'Front.red',in:2,motion:'drop',travel:3,impact:2,peak:3,duration:5}]};
          const scene = {version:1,name:'test',fps:30,startFrame:0,frames:18,layers:[layer]};
          const models = new Map([['triangles',new Set(glb.nodes)]]);
          CutScene.validate(scene,new Set(),new Set(),models);
          const c = document.createElement('canvas'); c.width=200; c.height=120;
          const ctx = c.getContext('2d',{willReadFrequently:true}), effect = {start:0,scene};
          async function sample(f) {
            ctx.clearRect(0,0,c.width,c.height);
            const frames = await CutSceneRender.prepare(effect,f/30,()=>null,c);
            CutSceneRender.draw(ctx,effect,f/30,frames);
            return [...ctx.getImageData(100,60,1,1).data];
          }
          const colors = [];
          for (const f of [0,2,4,12]) colors.push(await sample(f));
          const late = c.toDataURL();
          await sample(3); await sample(12);
          const repeat = c.toDataURL() === late;
          scene.layers = [{...layer,id:'base',parts:[]},{...layer,id:'inset',w:.3,h:.3,x:.15,y:.15}];
          const uncovered = await sample(0);
          const inset = [...ctx.getImageData(30,18,1,1).data];
          const corner = [...ctx.getImageData(199,119,1,1).data];
          let badNode = false;
          try {
            CutScene.validate({...scene,layers:[{...layer,parts:[{name:'Front_red'}]}]},new Set(),new Set(),models);
          } catch { badNode = true; }
          CutThree.disposeGLB(glb);
          return {nodes:glb.nodes, colors, uncovered, inset, corner, repeat, badNode};
        }""", triangle_glb())
        red, blue = [255, 0, 0, 255], [0, 0, 255, 255]
        self.assertEqual(set(result["nodes"]), {"Front.red", "Rear:blue"})
        self.assertEqual(result["colors"], [blue, blue, red, blue])
        self.assertEqual(result["uncovered"], red)
        self.assertEqual(result["inset"], blue)
        self.assertEqual(result["corner"], [0, 0, 0, 0])
        self.assertTrue(result["repeat"] and result["badNode"])

    def test_external_uri_fails_before_request(self):
        requests = []
        self.page.on("request", lambda req: requests.append(req.url))
        message = self.page.evaluate("""async b64 => {
          try {await CutThree.parseGLB(Uint8Array.from(atob(b64),c=>c.charCodeAt(0)).buffer);}
          catch (err) {return err.message;} return '';
        }""", triangle_glb(external=True))
        self.assertIn("GLB", message)
        self.assertFalse(requests)


if __name__ == "__main__":
    unittest.main()
