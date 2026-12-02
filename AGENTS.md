# CUTROOM 프로젝트 채팅 작업 지침

일반 대화에서 사용자가 티저 제작이나 편집을 요청하면 **현재 채팅의 너 자신이 영상 편집자**다. 사용자는 파일과 원하는 결과만 제공한다. 분석·편집안 작성·렌더링·검수까지 직접 수행한다. 편집기 채팅을 따로 실행하거나 별도의 모델 호출, API 키, 수동 JSON 작성을 사용자에게 요구할 필요가 없다.

## 소재와 환경

- 채팅에 첨부한 파일과 명시한 경로를 먼저 사용하고, 없으면 `media/`와 `references/`를 살핀다. 작업 영상과 스타일 참고 영상을 구분한다. 기존 프로젝트에서는 사용자가 채택한 버전만 스타일 기준으로 사용한다. 제작할 게임 소재가 없고 참조 영상만 있다면 필요한 소재를 한 번만 묻는다.
- 후속 편집은 직전 결과의 `teaser.cutroom`을 `--project`로 연다. 사용자 자료와 이전 결과는 보존한다. 다음 결과는 `output/v002`처럼 새 디렉터리에 만든다.
- 설치된 Python으로 `import playwright.sync_api`를 확인한다. 필요하면 프로젝트의 `.venv`를 만들고 그 Python으로 `-m pip install -r requirements.txt`를 실행한다. 아래 명령의 python은 해당 인터프리터다. 사용 가능한 Edge/Chrome이 없으면 `python -m playwright install chromium`을 사용한다.
- `CUTROOM.html`은 배포본에 들어 있다. 편집기 소스를 수정했다면 렌더 전에 `python package_html.py`를 실행한다.

## 실제 작업 순서

1. `python project_edit.py inspect --out .cutroom-work/inspect-001`을 실행한다. 첨부 경로라면 `--reference "경로" --media "영상1" "영상2"`를 추가한다. 재편집 시 `--project "output/v001/teaser.cutroom"`을 사용한다.
2. 생성된 **reference 및 game JPG를 이미지 보기 도구로 직접 열어 본다**. 각 칸에 찍힌 초와 소재 ID를 기준으로 컷 길이, 마스크 형태, 글자 등장 순서, 화면 변위가 어떤 사건에서 쓰이는지 살핀다. 빠른 전환은 inspect에 `--range 시작초 끝초`를 더해 확대 관찰한다. 이미지 자료로 소리까지 들었다고 말하지 않는다.
3. `context.json`에서 실제 게임 소재의 ID·길이와 현재 컷 목록을 읽는다. 요청에 맞춘 편집안을 UTF-8 JSON으로 작업 디렉터리에 직접 작성한다. 참고 영상은 출력의 소스로 넣지 않는다.
4. `python project_edit.py render --plan ".cutroom-work/plan-001.json" --out "output/v001"`를 실행한다. inspect 때 사용한 `--media` 순서나 `--project` 인자를 동일하게 넘긴다. 기본 출력은 1080p, 30fps다. 필요하면 `--height 540` 또는 720으로 먼저 확인한다.
5. 생성된 `preview.jpg`를 열어 검은 화면, 글자 잘림, 화면비, 컷 배치와 제목을 확인한다. CLI는 내보낸 MP4를 다시 디코딩해 미리보기를 만든다. 문제가 있으면 수정하고 다시 렌더한다. 최종 답변에는 MP4와 .cutroom 링크, 적용한 편집을 짧게 남긴다.

## 편집안 형식

다음은 형식 예시다. 파일명, 컷 시간, 대사는 매 작업에서 실제 자료에 맞춰 정한다. 모든 필드를 채운다.

```json
{
  "action": "cut",
  "message": "붉은 띠 안에서 첫 장면을 공개합니다.",
  "observations": [],
  "shots": [
    {
      "target": "", "source": "M1", "sourceSeconds": 0, "frames": 60,
      "layout": "reveal", "title": "", "accent": "#E44167",
      "distortion": "bands", "distortionFrames": 3, "panelSources": [],
      "volume": 1, "extraLayersJson": "[]"
    }
  ]
}
```

- `cut`은 전체 컷을 순서대로 구성한다. `revise`는 바꿀 컷만 반환하며 `target`에 기존 컷 ID(예: `C2`)를 넣는다. 부분 수정은 현재 컷의 `settings`를 복사하고 요청한 필드만 고친다.
- `source`는 M1 등 게임 소재 ID, `sourceSeconds`는 원본 시작 초, `frames`는 30fps 길이다. 끝이 원본 길이를 넘지 않게 한다. `volume`은 0~1이다. 참조 영상의 음원은 포함하지 않는다.
- `layout`은 clean, reveal, panels, nameplate, typography, logo, wave, assembly 중 하나다. assembly는 원본을 무대로, `panelSources`를 차례로 배치할 소재로 쓴다. panels에서는 분할 패널의 소재다. `distortion`은 none, bands, slices, wave, rgb 중 하나이며 `distortionFrames`는 적용 길이다. `title`은 선택한 레이아웃에 표시할 문구다.
- 더 세밀한 효과는 `extraLayersJson`에 레이어 배열을 JSON **문자열**로 넣는다. 지원 형식과 키프레임은 `scene-model.js`, 조합 예시는 `scene-templates.js`를 따른다. 시간은 부모 시작 기준 프레임이고 배열 순서는 아래에서 위다. 미디어 레이어의 assetId에는 M 별칭을 쓴다.

## 참고 화면의 소품 움직임을 대화로 편집할 때

1. 기본 inspect는 장면 개요와 전환, 한 부분에서 변화가 컸던 영역의 연속 프레임을 뽑는다. 사용자가 가리킨 물체나 스타일을 대표하는 구간은 다시 확대한다. 예를 들어 `inspect --reference "참고.mp4" --range 24.54 24.78 --motion-fps 29.97003 --region .85 0 .15 .71 --out .cutroom-work/detail-02`를 사용한다. `--region`은 왼쪽, 위, 폭, 높이의 0~1 좌표다. 파일 경로·구간·좌표는 실제 작업에서 AI가 고른다.
2. 물체의 단서와 벽 같은 고정 기준점이 마지막 샘플에 보이면 각각 `--track X Y W H`를 붙인다. `motion.json`의 dx/dy는 trackingSize 좌표에서 **마지막 모습에 상대적인** 이동량이다. null은 신뢰할 일치점이 없다는 뜻이다. 반복 무늬·회전·가림은 오인할 수 있으므로 영역 JPG도 직접 본다. 책상처럼 위·아래 윤곽이 함께 변하는 소재는 중심점·폭·높이도 비교한다. 카메라 이동, 물체 이동, 제자리 공개, 펼침을 구별한다.
3. 투명 원본이 있으면 사용하고, 영상만 있으면 게임 화면에서 분리 가능한 소재와 빈 배경을 확보한다. 같은 물체가 배경에도 남아 두 번 보이지 않게 한다. 오브젝트마다 다른 시작·착지·반등 프레임을 준다. 카메라는 그룹, 고정 제목은 그 밖에 둔다. 원본 서체가 확인되지 않으면 한글 대체 후보로 명시한다.
4. 새 편집안에는 `layers`에 일반 JSON 배열을 바로 넣을 수 있다. `extraLayersJson`과 동시에 작성하지 않는다. 아래는 레이어 한 개의 예다. 부모 컷 길이는 마지막 키프레임을 포함해야 한다.

```json
{"id":"tower","type":"object","assetId":"M2","motion":"drop","in":4,"x":0.32,"y":0.56,"w":0.15,"h":0.28,"travel":0.43,"impact":2,"peak":3,"duration":5,"rebound":0.017}
```

- `drop`과 `rise`의 x/y는 최종 중심, travel·rebound는 부모 높이의 비율이다. impact·peak·duration은 각각 그 레이어가 등장한 뒤 첫 도착·반동 정점·정착 프레임이다. `approach`로 첫 도착까지의 보간을 지정한다. `unfold`는 세로 배율을 바꾸며, `scaleY`는 초기 배율, `rebound`는 초과 배율이다. `pivotY:.5`는 중심, `pivotY:1`은 하단을 고정한다. 결과는 일반 media 키프레임으로 저장되어 다음 대화에서 수정할 수 있다.
- 거친 경고 문구에는 `font:"Song Myung"`, `distress`를 시험한다. 굵은 소개 제목은 `font:"Black Han Sans"`, `skewX:-12`, `stroke`, `strokeWidth`, `shadow:{color,x,y,blur}`로 수평 기준선 위에서 획만 기울인다. `tracking`은 em, `wordStep:4`는 다음 단어까지 4프레임이다. 글자별 색은 `highlights`에 시각을 각각 준다.
- 사용자가 제공한 프로젝트 서체는 inspect와 render에 `--font "게임제목" "경로/제목.woff2"`로 등록하고 텍스트에 `fontAsset:"게임제목"`을 지정한다. 여러 서체를 등록할 때는 옵션을 반복한다. 제목용 OTF·TTF도 사용할 수 있다. 저장한 .cutroom을 다시 열면 등록한 글꼴도 함께 복원된다.
- 이름표의 밑띠, 색 띠, 글자에 다른 `in`과 `wipe:"right",progress:0,keys:{progress:[{f:6,v:1,ease:"out"}]}`를 준다. 왜곡을 걸 대상과 `mode:"slices"`를 한 그룹에 넣고 읽혀야 할 제목은 그 뒤에 그린다. 전체 화면 엔딩은 마지막에 `mode:"wave",edge:"extend",tint:"#168aca"`를 둔다.
- 완성 MP4를 다시 디코딩해 첫 등장·착지·반등·정착·다음 컷 첫 프레임을 원본과 비교한다. 단어 추가 시 기존 글자의 위치, 소품이 움직일 때 고정 기준점, 이름표 안의 글자 위치가 유지되는지 확인한다. 사용자는 원하는 수정만 말하면 된다.

## 대화로 3D 소품을 만들거나 배치할 때

1. 첨부된 GLB, 현재 프로젝트의 `models`, 연결된 Blender MCP에서 쓸 수 있는 컬렉션을 확인한다. 소품 제작 요청이고 MCP가 연결되어 있으면 Blender 버전·현재 장면·모드를 읽고 새 컬렉션에 작업한다. 카트리지·모니터처럼 독립적으로 움직일 부품은 이름 있는 부모 오브젝트와 기준점을 갖게 한다. 이미지를 재질로 썼다면 원본 이미지를 포함해 내보낸다.
2. MCP에서 로컬 경로의 `blender_model.py`를 `runpy.run_path`로 열고 반환된 `export_model(collection_name, output_path)`을 호출한다. 이 함수는 지정한 컬렉션만 GLB로 내보낸다. 저장된 .blend가 있으면 `blender -b 작업.blend --python-exit-code 1 --python blender_model.py -- --collection "컬렉션 이름" --out 소품.glb`도 사용할 수 있다.
3. 사용자가 한 장의 이미지로 입체를 복원해 달라고 하면 [TripoSR 생성 환경](docs/triposr.md)을 확인한다. 채팅에서 생성용 Python으로 `reconstruct_prop.py "media/prop.png" --out ".cutroom-work/props/prop.glb"`를 실행한다. 만들어진 모델의 정면·옆면과 원본을 대조해 텍스처·방향·바닥 위치를 확인하고, 같은 GLB 등록 및 합성 경로로 이어간다.
4. `project_edit.py inspect`에 `--model "소품 이름" 소품.glb`를 추가한다. 기존 게임 컷 수정 시에는 `--project`도 함께 준다. 출력된 `models`에서 등록명과 실제 부품 이름을 읽고 `render`에도 같은 모델 인자를 준다. 저장된 프로젝트에 이미 있는 모델은 재등록할 필요가 없다.
5. 샷의 `layers`에 3D 레이어를 넣는다. 예를 들어 `{"id":"dock","type":"scene3d","model":"단말기","parts":[{"name":"CardTXT","in":8,"motion":"drop","travel":2,"impact":2,"peak":3,"duration":5,"rebound":0.08}]}`는 컷 F8에 TXT 카트리지를 공개하고 F10에 착지시킨다. 거리 단위는 모델 공간에서 확인하고 `camera.position`과 `camera.target`은 glTF의 Y축을 위로 두는 좌표를 쓴다. 등장 프레임은 레이어 시작 기준이다.
6. 배경, 3D 장면, 2D 전경, 화면 고정 제목 순으로 필요한 레이어를 배치한다. 같은 공간에서 서로 가려지는 물체는 한 GLB 장면 안에 둔다. 서체를 지정받으면 기존 컷의 `font`와 `fontAsset`을 재사용한다. 저장한 프로젝트를 다시 열어 소품의 첫 프레임과 착지 프레임을 확인한다.

