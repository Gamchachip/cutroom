from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from project_edit import launch


ROOT = Path(__file__).resolve().parents[1]


class ProjectFonts(unittest.TestCase):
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
        page.route("https://fonts.test/**", lambda r: r.fulfill(
            path=ROOT / (urlsplit(r.request.url).path.lstrip("/") or "index.html")))
        page.goto("https://fonts.test/")
        page.evaluate("window.cutroomReady")
        return page

    def test_archive_reopens_in_a_fresh_editor_with_same_title_pixels(self):
        page = self.editor()
        self.assertTrue(page.evaluate("typeof CUTROOM_AI.importFont === 'function'"))
        page.evaluate("""async () => {
          const file = async name => new File([await (await fetch('ui/'+name+'.woff2')).blob()],name+'.woff2');
          await CUTROOM_AI.importFont('제목 글꼴',await file('SongMyung'));
          const c = document.createElement('canvas');
          await CutProject.importMedia([new File([await new Promise(r => c.toBlob(r))],'plate.png',{type:'image/png'})]);
          const layer={id:'name',type:'text',text:'신호의 끝',fontAsset:'제목 글꼴',weight:400,size:.35};
          CutProject.apply({action:'cut',message:'',observations:[],shots:[{source:'M1',frames:6,
            sourceSeconds:0,layout:'clean',title:'',accent:'#123456',distortion:'none',distortionFrames:0,
            panelSources:[],volume:1,layers:[{id:'card',type:'group',prerender:true,layers:[layer]}]}]},'');
          window.replaceFont = async() => CUTROOM_AI.importFont('제목 글꼴',await file('BlackHanSans'));
        }""")
        preview = """async () => {const id=CUTROOM_AI.context().scenes[0].id;
          return CUTROOM_AI.preview(CUTROOM_AI.get(id),0,id);}"""
        first = page.evaluate(preview)
        with TemporaryDirectory() as temp:
            project = Path(temp)/"portable.cutroom"
            page.click("#projectMenuBtn")
            with page.expect_download() as download:
                page.click("#saveProjectFile")
            download.value.save_as(project)
            page.evaluate("replaceFont()")
            self.assertNotEqual(page.evaluate(preview), first)
            other = self.editor()
            other.set_input_files("#projectFile", project)
            other.wait_for_function("document.querySelector('#toast').textContent.includes('원본 미디어를 열었습니다')")
            self.assertEqual(other.evaluate("CutProject.context().fonts"), ["제목 글꼴"])
            self.assertEqual(other.evaluate(preview), first)
            other.reload()
            other.evaluate("window.cutroomReady")
            self.assertEqual(other.evaluate(preview), first)

    def test_bad_files_and_missing_font_alias_are_rejected(self):
        page = self.editor()
        self.assertTrue(page.evaluate("typeof CUTROOM_AI.importFont === 'function'"))
        results = page.evaluate("""async () => {
          const invalid = new File([new Uint8Array([119,79,70,50,0,1,2,3])],'broken.woff2');
          const errors = [];
          for(const alias of ['test','bad"name']) {
            try {await CUTROOM_AI.importFont(alias,invalid);errors.push(false)}catch{errors.push(true)}
          }
          try { CUTROOM_AI.validate({version:1,name:'x',fps:30,startFrame:0,frames:2,layers:[
            {id:'name',type:'text',text:'x',fontAsset:'absent'}]});errors.push(false) }
          catch{errors.push(true)}
          return [errors,CutProject.context().fonts];
        }""")
        self.assertEqual(results, [[True,True,True],[]])
