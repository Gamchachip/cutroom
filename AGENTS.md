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
- `layout`은 clean, reveal, panels, nameplate, typography, logo, wave 중 하나다. `panelSources`는 분할 패널에 사용할 소재 ID 배열이다. `distortion`은 none, bands, wave, rgb 중 하나이며 `distortionFrames`는 적용 길이다. `title`은 선택한 레이아웃에 표시할 문구다.
- 더 세밀한 효과는 `extraLayersJson`에 레이어 배열을 JSON **문자열**로 넣는다. 지원 형식과 키프레임은 `scene-model.js`, 조합 예시는 `scene-templates.js`를 따른다. 시간은 부모 시작 기준 프레임이고 배열 순서는 아래에서 위다. 미디어 레이어의 assetId에는 M 별칭을 쓴다.

