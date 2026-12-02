"""Regression tests for the declarative renderer on a real Chromium canvas."""
from pathlib import Path
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from project_edit import launch


ROOT = Path(__file__).resolve().parents[1]


class SceneRendering(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)
        cls.page = cls.browser.new_page()

        def serve(route):
            path = urlsplit(route.request.url).path.lstrip("/")
            if not path:
                route.fulfill(content_type="text/html", body='<link rel="stylesheet" href="studio.css">')
            else:
                route.fulfill(path=ROOT / path)

        cls.page.route("http://scene.test/**", serve)
        cls.page.goto("http://scene.test/")
        for name in ["scene-model.js", "scene-renderer.js"]:
            cls.page.add_script_tag(path=ROOT / name)
        cls.page.evaluate("""() => {
          window.scene = layers => ({version:1, name:'test', fps:30, startFrame:0, frames:30, layers});
          window.canvas = document.createElement('canvas');
          canvas.width = 320; canvas.height = 128;
          window.draw = async (layers, frame = 0, read = () => null) => {
            const ctx = canvas.getContext('2d', {willReadFrequently:true});
            ctx.clearRect(0,0,320,128);
            const effect = {scene:scene(layers), start:0};
            const frames = await CutSceneRender.prepare(effect,frame/30,read);
            CutSceneRender.draw(ctx,effect,frame/30,frames);
            return ctx.getImageData(0,0,320,128).data;
          };
          window.px = (d,x,y) => [...d.slice((y*320+x)*4,(y*320+x)*4+4)];
          window.alpha = d => d.reduce((sum,v,i) => sum + (i%4 === 3 ? v : 0),0);
        }""")

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def test_fonts_load_in_first_scene_frame(self):
        self.assertEqual(self.page.evaluate("""async () => {
          const families = ['Song Myung','Black Han Sans'];
          await draw(families.map((font,i) => ({id:String(i),type:'text',text:'승리',font})));
          return families.map(name => [...document.fonts].some(face =>
            face.family.replace(/['"]/g,'') === name && face.status === 'loaded'));
        }"""), [True, True])

    def test_word_step_reveals_whole_words_at_final_positions(self):
        first, before, second, left_equal = self.page.evaluate("""async () => {
          const layers = [{id:'t',type:'text',align:'center',text:'XX   XX',wordStep:4,size:.5}];
          const a = await draw(layers,0), b = await draw(layers,3), c = await draw(layers,4);
          return [alpha(a),alpha(b),alpha(c), a.every((v,i) =>
            Math.floor(i/4)%320 >= 160 || v === c[i])];
        }""")
        self.assertGreater(first, 0)
        self.assertEqual(before, first)
        self.assertGreater(second, first * 1.9)
        self.assertTrue(left_equal)

    def test_typographic_treatment_changes_ink_and_preserves_background(self):
        results = self.page.evaluate("""async () => {
          const layer = {id:'t',type:'text',text:'XX',size:.6,color:'#ffffff'};
          const base = await draw([layer]);
          const styled = [];
          for (const extra of [{tracking:.3},{skewX:18},{stroke:'#ffffff',strokeWidth:.21},
              {shadow:{color:'#ff0000',x:.15,y:.2,blur:0}},{distress:1}]) {
            const a = await draw([{...layer,...extra}]);
            styled.push({diff:a.some((v,i) => v !== base[i]),alpha:alpha(a)});
          }
          const blue = {id:'back',type:'rect',color:'#0000ff'};
          const d = await draw([blue,{...layer,distress:1}]);
          return {base:alpha(base),styled,opaque:d.every((v,i)=>i%4!==3||v===255)};
        }""")
        self.assertTrue(all(row["diff"] for row in results["styled"]))
        self.assertLess(results["styled"][-1]["alpha"], results["base"])
        self.assertTrue(results["opaque"])

    def test_reveal_starts_at_named_edge(self):
        result = self.page.evaluate("""async () => {
          const out = [];
          for (const wipe of ['left','right','up','down']) {
            const d = await draw([{id:'r',type:'rect',color:'#ffffff',wipe,progress:.25}]);
            out.push([[32,64],[288,64],[160,16],[160,112]].map(([x,y])=>px(d,x,y)[3]));
          }
          return out;
        }""")
        self.assertEqual(result, [[255,0,0,0],[0,255,0,0],[0,0,255,0],[0,0,0,255]])

    def test_foot_pivot_and_local_mask_move_with_object(self):
        result = self.page.evaluate("""async () => {
          const d = await draw([{id:'desk',type:'rect',x:.75,y:.5,w:.4,h:.5,scaleY:.5,pivotY:1,
            localMask:[[0,0],[.5,0],[.5,1],[0,1]],color:'#ffffff'}]);
          return [[200,58],[200,65],[200,94],[200,99],[258,80],[165,80]].map(([x,y])=>px(d,x,y)[3]);
        }""")
        self.assertEqual(result, [0,255,255,0,0,0])

    def test_prerender_samples_frame_zero_even_when_first_seen_late(self):
        times, first, second = self.page.evaluate("""async () => {
          const layers = [{id:'plate',type:'group',prerender:true,layers:[
            {id:'red',type:'rect',color:'#ff0000',out:2},
            {id:'blue',type:'rect',color:'#0000ff',in:2},
            {id:'media',type:'media',assetId:'m',sourceSeconds:2}]}];
          const times = [];
          const read = (id,t) => {times.push(t); return null;};
          const a = await draw(layers,9,read), b = await draw(layers,4,read);
          return [times,px(a,160,64),px(b,160,64)];
        }""")
        self.assertTrue(times and all(t == 2 for t in times))
        self.assertEqual(first, [255,0,0,255])
        self.assertEqual(second, first)

    def test_spring_overshoots_settles_and_quadratic_in_accelerates(self):
        spring, start, end, mid = self.page.evaluate("""() => {
          const v = (ease,f) => CutScene.value({x:0,keys:{x:[{f:20,v:1,ease}]}},'x',f);
          return [Math.max(...Array.from({length:20},(_,i)=>v('spring',i))),v('spring',0),
            v('spring',20),v('in',10)];
        }""")
        self.assertGreater(spring, 1.01)
        self.assertEqual([start,end,mid], [0,1,.25])

    def test_distortion_edges_tint_and_irregular_strip_heights(self):
        result = self.page.evaluate("""async () => {
          const base = [{id:'field',type:'rect',color:'#888888'},
            {id:'stripe',type:'rect',w:.04,color:'#ffffff'}];
          const render = async (mode,extra) => draw([...base,{type:'distortion',id:'d',mode,
            strength:1,bands:12,...extra}],3);
          const wave = await render('wave',{edge:'extend',tint:'#4499ff'});
          const slices = await render('slices',{rgb:.8});
          const runs = [];
          let last;
          for (let y=0;y<128;y++) {
            const row = slices.slice(y*320*4,(y+1)*320*4);
            if (last && row.every((v,i)=>v===last[i])) runs[runs.length-1]++;
            else runs.push(1);
            last = row;
          }
          const opaque = d => d.every((v,i)=>i%4!==3 || v===255);
          return [opaque(wave),opaque(slices),px(wave,4,64),runs];
        }""")
        self.assertTrue(result[0] and result[1])
        self.assertGreater(result[2][2], result[2][0])
        self.assertGreater(len(set(result[3])), 2)

    def test_wave_tint_preserves_shadows_and_transparency(self):
        pixels = self.page.evaluate("""async () => {
          const d = await draw([{id:'field',type:'rect',w:.5,color:'#000000'},
            {id:'wave',type:'distortion',mode:'wave',tint:'#0099ff',strength:1}]);
          return [px(d,4,64),px(d,160,64)];
        }""")
        self.assertEqual(pixels, [[0,0,0,0], [0,0,0,255]])

    def test_scoped_validation_and_legacy_default(self):
        results = self.page.evaluate("""() => {
          const t = {id:'t',type:'text',text:'이름'};
          const ok = layer => {try { CutScene.validate(scene([layer]),new Set()); return true; }
            catch { return false; }};
          return [ok(t), ok({...t,font:'Song Myung',tracking:-.03,skewX:-8,distress:.4,wordStep:3,
            shadow:{color:'#010203',x:.1,y:.1,blur:.1},wipe:'left',keys:{progress:[{f:3,v:1,ease:'spring'}]}}),
            ok({...t,tracking:Infinity}),ok({...t,wordStep:1.5}),ok({...t,wipe:'diagonal'}),
            ok({...t,shadow:{color:'red'}}),ok({...t,localMask:[[0,0]]})];
        }""")
        self.assertEqual(results, [True,True,False,False,False,False,False])


if __name__ == "__main__":
    unittest.main()
