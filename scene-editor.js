(() => {
  'use strict';
  let host,
    reference,
    referenceRequest = 0;
  const labels = CutSceneTemplates.names;
  const $ = (id) => document.getElementById(id);
  function snapshot() {
    const state = host.snapshot();
    if (state.busy) throw new Error('미디어를 읽거나 영상을 내보내고 있습니다.');
    return state;
  }
  function sourceContext() {
    const { project, assets, at } = snapshot();
    let clipStart = 0;
    const clips = project.clips.map((c) => {
      const start = clipStart;
      clipStart += c.duration;
      return { id: c.id, assetId: c.assetId, start, end: clipStart, sourceSeconds: c.sourceStart ?? 0 };
    });
    return {
      version: 1,
      fonts: (project.sceneFonts ?? []).map(font => font.name),
      models: CutSceneModels.describe(project.sceneModels),
      clips,
      reference: reference ? { ...reference.info } : null,
      project: project.name,
      aspect: project.aspect,
      playheadSeconds: at,
      media: project.media.map(({ id, name }) => {
        const a = assets.get(id);
        return {
          id,
          name,
          kind: a?.isStill ? 'image' : a?.width ? 'video' : 'audio',
          duration: a?.duration,
          width: a?.width,
          height: a?.height,
        };
      }),
      scenes: project.effects
        .filter((e) => e.type === 'scene')
        .map((e) => ({ id: e.id, name: e.scene.name, start: e.start, end: e.end })),
    };
  }
  function find(id) {
    const e = snapshot().project.effects.find((e) => e.type === 'scene' && e.id === id);
    if (!e) throw new Error('장면 ID를 찾을 수 없습니다.');
    return e;
  }
  function get(id) {
    const e = find(id),
      s = structuredClone(e.scene);
    s.startFrame = Math.round(e.start * s.fps);
    const trim = Math.min(s.frames - 1, Math.round((e.sourceStart ?? 0) * s.fps));
    const end = Math.min(s.frames, trim + Math.max(1, Math.round((e.end - e.start) * s.fps)));
    delete s.trimIn;
    delete s.trimOut;
    if (trim) s.trimIn = trim;
    if (end < s.frames) s.trimOut = end;
    return s;
  }
  function validate(input) {
    const scene = structuredClone(input);
    const context = sourceContext();
    const ids = new Set(
      context.media.filter((m) => m.kind !== 'audio')
        .map((m) => m.id),
    );
    const nodes = new Map(context.models.map(model => [model.name, new Set(model.nodes)]));
    return CutScene.validate(scene, ids, new Set(context.fonts), nodes);
  }
  function effectFor(scene, id) {
    const trim = scene.trimIn ?? 0,
      span = (scene.trimOut ?? scene.frames) - trim;
    return {
      id,
      type: 'scene',
      preset: 'composition',
      scene,
      sourceStart: trim / scene.fps,
      start: scene.startFrame / scene.fps,
      end: (scene.startFrame + span) / scene.fps,
    };
  }
  function apply(input, id) {
    if (id !== undefined) find(id);
    const scene = validate(input),
      effect = effectFor(scene, id ?? crypto.randomUUID());
    host.write(effect);
    return { id: effect.id, start: effect.start, end: effect.end };
  }
  function flat(layers, depth = 0) {
    return layers.flatMap((l) => [
      { layer: l, depth, siblings: layers },
      ...(l.layers ? flat(l.layers, depth + 1) : []),
    ]);
  }
  function updateLayer(id, layerId, changes) {
    const scene = get(id),
      item = flat(scene.layers).find((o) => o.layer.id === layerId);
    if (!item) throw new Error('레이어 ID를 찾을 수 없습니다.');
    if (!changes || Array.isArray(changes) || typeof changes !== 'object')
      throw new Error('수정할 필드를 객체로 전달하세요.');
    const updated = { ...item.layer, ...changes };
    item.siblings[item.siblings.indexOf(item.layer)] = updated;
    return apply(scene, id);
  }
  function template(key, mediaIds, startFrame) {
    const context = sourceContext();
    return CutSceneTemplates.template(
      key,
      mediaIds ?? context.media.filter((m) => m.kind !== 'audio').map((m) => m.id),
      startFrame ?? Math.round(context.playheadSeconds * 30),
    );
  }
  const help = {
    version: 1,
    entry: 'window.CUTROOM_AI',
    templates: labels,
    commands: {
      context: 'context() → 소재 ID·종류·길이, 장면 ID·배치, 화면 비율, 재생 위치',
      template: 'template(key, mediaIds?, startFrame?) → 수정 가능한 장면 명세. 소재 순서대로 배치.',
      validate: 'validate(scene) → 검증한 복사본. 오류에는 문제가 있는 필드가 표시됩니다.',
      apply:
        'apply(scene) → 새 장면 {id,start,end}. apply(scene, id) → 기존 장면 교체. 각 호출은 한 번의 실행 취소 단위.',
      get: 'get(id) → 현재 장면 JSON. 편집하려면 이 결과를 수정하고 같은 ID로 적용.',
      importModel: 'await importModel(name,file) → GLB 2.0 파일과 텍스처를 프로젝트에 보관. context().models에서 별칭과 노드 이름 확인.',
      modelSheet: 'await modelSheet(name) → ±Z, ±X와 양쪽 사선에서 본 모델 JPEG. 원본 이미지와 비교해 정면을 고르세요.',
      updateLayer:
        'updateLayer(sceneId, layerId, {text, ...}) → 해당 레이어 필드만 변경. 배열은 통째로 교체.',
      remove: 'remove(sceneId) → 선택 장면 삭제',
      openReference: 'await openReference(file) → 브라우저가 읽을 수 있는 로컬 File을 참고 전용으로 연결',
      referenceFrame:
        'await referenceFrame(seconds) → 참고 전용으로 연 영상의 JPEG. 참고 영상은 타임라인과 프로젝트에 추가되지 않습니다.',
      referenceSheet:
        'await referenceSheet(startSeconds,endSeconds,count=12) → 실제 원본 시각이 표시된 연속 프레임 JPEG. 전체를 먼저 살펴보고 장면 변화 구간을 좁혀 다시 샘플링하세요.',
      referenceMotion: 'await referenceMotion(start,end,{fps,regions,tracks}) → 영역별 연속 프레임과 마지막 샘플의 무늬에 상대적인 dx,dy. [x,y,w,h]는 0~1. 벽과 소품을 각각 추적하며 모호한 매치는 null.',
      placeObject: 'placeObject({id,assetId,motion:"drop"|"rise"|"unfold",x,y,in,duration,travel,rebound,impact,peak,pivotY},parentFrames) → 편집 가능한 미디어 레이어. x,y는 착지 지점.',
      mediaFrame: 'await mediaFrame(assetId, seconds) → 프로젝트 소재의 JPEG data URL',
      preview:
        'await preview(scene, localFrame, existingSceneId?) → 기존 타임라인과 합성한 JPEG data URL. 프로젝트를 수정하지 않음.',
    },
    format: {
      scene:
        '{version:1,name,fps:24|30|60,startFrame,frames,layers,trimIn?,trimOut?}. 시작은 프로젝트 기준, 길이와 트림은 장면 기준.',
      layer:
        'id는 장면 전체에서 고유. 배열 순서는 아래에서 위. in 포함, out 제외. 생략하면 부모 전체 구간. 그룹 자식의 시간은 그룹 등장부터.',
      types: CutScene.properties,
      numeric: CutScene.ranges,
      coords:
        'x,y는 부모 기준 중앙점(기본 .5,.5), w,h는 상대 크기(기본 1), rotation은 도. mask는 부모 좌표의 [[x,y],...]로 내용과 독립. 그룹은 자식 전체를 변환. blur는 화면 높이 비율, saturation=0은 흑백.',
      animation:
        'keys:{x:[{f:0,v:0},{f:12,v:.5,ease:"spring"}]}. 로컬 프레임, linear/hold/out/in/spring. scaleY·pivotY로 펼침의 기준점을 조절. wipe는 공개 시작 가장자리 left/right/up/down, keys.progress는 0~1.',
      media:
        'assetId는 context의 시각 소재 ID. fit=cover|contain, sourceSeconds, freeze, zoom, focusX/Y. 원본 끝에서는 마지막 프레임 유지. PNG 알파 지원.',
      text: 'font는 내장 Song Myung / Black Han Sans 또는 범용 serif/sans-serif/monospace. wordStep은 단어 시작 간격(프레임). tracking·strokeWidth는 em, skewX는 도, shadow는 {color,x,y,blur}(em), distress는 0~1. reveal 또는 keys.visible로 글자 공개. highlights:[{from,to,at,color}], 코드포인트 인덱스, to 제외.',
      scope:
        'distortion은 같은 그룹에서 앞서 그린 레이어에 적용. 루트는 기존 편집 화면을 포함. mode=bands|slices|wave|rgb, strength 0~1, bands 2~160, speed 0~12, rgb 0~1. 색조는 tint, 가장자리 연장은 edge:"extend".',
    },
  };
  function dims(aspect) {
    return aspect === 'portrait' ? [270, 480] : aspect === 'square' ? [384, 384] : [640, 360];
  }
  async function renderPreview(scene, local, id, canvas) {
    const { project, assets } = snapshot();
    const effect = effectFor(validate(scene), id ?? '__preview__');
    if (!Number.isInteger(local) || local < (scene.trimIn ?? 0) || local >= (scene.trimOut ?? scene.frames))
      throw new Error('미리보기 프레임이 장면 재생 구간 밖입니다.');
    const effects = [...project.effects];
    if (id) {
      find(id);
      effects[effects.findIndex((e) => e.id === id)] = effect;
    } else effects.push(effect);
    [canvas.width, canvas.height] = dims(project.aspect);
    return StudioRender.draw(
      canvas,
      { ...project, effects },
      effect.start + (local - (scene.trimIn ?? 0)) / scene.fps,
      assets,
      MediaIO.frame,
    );
  }
  async function preview(scene, frame = scene.trimIn ?? 0, id) {
    const canvas = document.createElement('canvas');
    await renderPreview(scene, frame, id, canvas);
    return canvas.toDataURL('image/jpeg', 0.86);
  }
  async function modelSheet(name) {
    const { project } = snapshot();
    const model = CutSceneModels.describe(project.sceneModels).find(m => m.name === name);
    if (!model) throw new Error('프로젝트 3D 모델을 찾을 수 없습니다 · ' + name);
    const { min, max } = model.bounds;
    const center = min.map((v, i) => (v + max[i]) / 2);
    const radius = Math.hypot(...max.map((v, i) => v - min[i])) / 2;
    const distance = radius / Math.sin(Math.PI / 9) * 1.1;
    const view = document.createElement('canvas'), sheet = document.createElement('canvas');
    view.width = 320;
    view.height = 240;
    sheet.width = 3 * view.width;
    const rowHeight = view.height + 20;
    sheet.height = 26 + 2 * rowHeight;
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = '#111418';
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = '#ffffff';
    ctx.font = '16px sans-serif';
    ctx.fillText(name, 8, 20);
    const directions = [[0, 0, 1], [1, 0, 0], [1, .55, 1], [0, 0, -1], [-1, 0, 0], [-1, .55, -1]];
    const labels = ['+Z', '+X', '+X / +Y / +Z', '−Z', '−X', '−X / +Y / −Z'];
    for (const [i, dir] of directions.entries()) {
      const position = center.map((v, axis) => v + distance * dir[axis] / Math.hypot(...dir));
      const layers = [{ id: 'model', type: 'scene3d', model: name, camera: { position, target: center, fov: 40 } }];
      const scene = { version: 1, name, fps: 30, startFrame: 0, frames: 1, layers };
      const effect = effectFor(scene, '__inspect__');
      await StudioRender.draw(view, { effects: [effect], sceneModels: project.sceneModels }, 0, new Map(), () => null);
      const x = (i % 3) * view.width, y = 26 + Math.floor(i / 3) * rowHeight;
      ctx.drawImage(view, x, y);
      ctx.fillText(labels[i], x + 8, y + rowHeight - 4);
    }
    return sheet.toDataURL('image/jpeg', .86);
  }
  async function still(asset, seconds) {
    if (!asset?.width || !Number.isFinite(seconds) || seconds < 0 || seconds > asset.duration)
      throw new Error('시각 소재와 원본 시각을 확인하세요.');
    const img = await MediaIO.frame(asset, seconds),
      canvas = document.createElement('canvas');
    const scale = Math.min(1, 640 / Math.max(img.width, img.height));
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.86);
  }
  async function mediaFrame(id, seconds = 0) {
    return still(snapshot().assets.get(id), seconds);
  }
  async function openReference(file) {
    const ticket = ++referenceRequest;
    const asset = await MediaIO.load(file);
    if (ticket !== referenceRequest || !asset.width || asset.isStill) {
      MediaIO.dispose(asset);
      if (ticket === referenceRequest) throw new Error('참고할 동영상 파일을 선택하세요.');
      return;
    }
    if (reference) MediaIO.dispose(reference.asset);
    reference = {
      asset,
      info: { name: file.name, duration: asset.duration, width: asset.width, height: asset.height },
    };
  }
  function refAsset() {
    if (!reference) throw new Error('AI 장면에서 참고 영상 파일을 여세요.');
    return reference.asset;
  }
  async function referenceSheet(start = 0, end = refAsset().duration, count = 12) {
    const a = refAsset();
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end <= start ||
      end > a.duration ||
      !Number.isInteger(count) ||
      count < 2 ||
      count > 48
    )
      throw new Error('원본 범위 안에서 시작·끝 초와 2~48개의 프레임을 선택하세요.');
    const thumbWidth = 240,
      thumbHeight = 150,
      cols = Math.min(4, count);
    const canvas = document.createElement('canvas');
    canvas.width = cols * thumbWidth;
    canvas.height = Math.ceil(count / cols) * (thumbHeight + 22);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#101118';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(thumbWidth / a.width, thumbHeight / a.height);
    for (let i = 0; i < count; i++) {
      const time = start + ((end - start) * i) / (count - 1),
        img = await MediaIO.frame(a, time);
      const x = (i % cols) * thumbWidth,
        y = Math.floor(i / cols) * (thumbHeight + 22);
      const w = img.width * scale,
        h = img.height * scale;
      ctx.drawImage(img, x + (thumbWidth - w) / 2, y + (thumbHeight - h) / 2, w, h);
      ctx.fillStyle = '#ffffff';
      ctx.font = '14px monospace';
      ctx.fillText(time.toFixed(3) + ' s', x + 6, y + thumbHeight + 16);
    }
    return canvas.toDataURL('image/jpeg', 0.88);
  }
  function inspector(panel, id) {
    panel.replaceChildren();
    const edit = document.createElement('button');
    edit.className = 'sub-btn full';
    edit.textContent = '장면 편집';
    edit.onclick = () => open(id);
    panel.append(edit);
    for (const { layer, depth } of flat(get(id).layers)) {
      const b = document.createElement('button');
      b.className = 'scene-layer-link';
      b.textContent = layer.id + ' · ' + (layer.text ?? layer.type);
      b.style.paddingLeft = 10 + depth * 16 + 'px';
      b.onclick = () => open(id, layer.id);
      panel.append(b);
    }
  }
  function open(id, selected) {
    snapshot();
    host.stop();
    let scene = id ? get(id) : template('panels');
    let chosen = selected ?? scene.layers[0].id;
    const markup =
      '<div class="scene-work"><div class="scene-toolbar"><label>장면 템플릿<select id="sceneType"></select></label><button type="button" class="sub-btn" id="sceneLoad">템플릿 불러오기</button><button type="button" class="sub-btn" id="sceneGuide">AI 작업 명세 저장</button></div>' +
      '<details><summary>참고 영상 분석용 프레임</summary><div class="scene-toolbar"><label>참고 동영상<input type="file" id="sceneRef" accept="video/*"></label><label>시작 (초)<input type="number" step="any" min="0" id="refStart" value="0"></label><label>끝 (초)<input type="number" step="any" min="0" id="refEnd"></label><button type="button" class="sub-btn" id="refSheet">연속 프레임 저장</button></div><output id="refName"></output></details>' +
      '<canvas id="scenePreview" aria-label="합성 장면 미리보기"></canvas><label>미리보기 프레임 <output id="sceneTime"></output><input type="range" id="sceneFrame" min="0" step="1"></label>' +
      '<div class="scene-toolbar"><label>장면 이름<input id="sceneName" maxlength="120"></label><label>시작 프레임<input type="number" min="0" id="sceneStart"></label><label>장면 길이<input type="number" min="1" id="sceneLength"></label></div>' +
      '<label>레이어 (아래에서 위)<select id="sceneLayer"></select></label><div class="scene-toolbar"><button type="button" class="sub-btn" id="sceneLower">아래로</button><button type="button" class="sub-btn" id="sceneRaise">위로</button><label>레이어 소재 가져오기<input id="layerFiles" type="file" multiple accept="video/*,image/png,image/jpeg,image/webp"></label><label id="sceneMediaLabel">소재<select id="sceneMedia"></select></label></div>' +
      '<div class="scene-toolbar"><label>3D 모델 가져오기<input id="sceneModelFile" type="file" accept=".glb,model/gltf-binary"></label><label id="sceneModelLabel">3D 모델<select id="sceneModel"></select></label></div>' +
      '<div class="scene-toolbar"><label>추가할 레이어<select id="layerKind"><option value="text">글자</option><option value="rect">도형</option><option value="media">미디어</option><option value="scene3d">3D 모델</option><option value="group">그룹</option><option value="distortion">왜곡</option></select></label><button class="sub-btn" type="button" id="addLayer">레이어 추가</button><button class="sub-btn" type="button" id="deleteLayer">레이어 삭제</button></div>' +
      '<details><summary>레이어 위치와 타이밍</summary><div id="layerFields" class="scene-toolbar"></div></details>' +
      '<label id="sceneTextLabel">문구<textarea rows="2" id="sceneText"></textarea></label><details id="sceneJsonBox"><summary>AI 장면 JSON 편집 · 가져오기</summary>' +
      '<textarea id="sceneJson" rows="9" spellcheck="false" aria-label="AI 장면 JSON"></textarea><div class="scene-toolbar"><button class="sub-btn" type="button" id="sceneUseJson">JSON 미리보기</button><button class="sub-btn" type="button" id="sceneSaveJson">장면 JSON 저장</button><label>JSON 열기<input type="file" accept=".json,application/json" id="sceneImport"></label></div></details>' +
      '<output id="sceneError" role="status"></output></div>';
    host.showDialog(
      id ? 'AI 장면 편집' : 'AI 장면 추가',
      markup,
      host.button(id ? '변경 적용' : '타임라인에 추가', true),
      () => {
        try {
          apply(parse(), id);
          $('dialog').close();
        } catch (e) {
          error(e);
        }
      },
    );
    const json = $('sceneJson'),
      scrub = $('sceneFrame'),
      screen = $('scenePreview'),
      status = $('sceneError');
    let dirty = false,
      ticket = 0,
      invalidControl = null;
    function error(e) {
      status.textContent = e.message ?? String(e);
    }
    function parse() {
      if (invalidControl && !dirty) throw new Error(invalidControl);
      return validate(dirty ? JSON.parse(json.value) : scene);
    }
    function setJson() {
      json.value = JSON.stringify(scene, null, 2);
      dirty = false;
    }
    const inputs = {};
    for (const [key, label, step] of [
      ['x', '중심 X', 0.01],
      ['y', '중심 Y', 0.01],
      ['w', '너비', 0.01],
      ['h', '높이', 0.01],
      ['rotation', '회전각', 1],
      ['opacity', '불투명도', 0.05],
      ['in', '등장 프레임', 1],
      ['out', '종료 프레임', 1],
    ]) {
      const wrap = document.createElement('label'),
        input = document.createElement('input');
      wrap.textContent = label;
      input.type = 'number';
      input.step = step;
      wrap.append(input);
      $('layerFields').append(wrap);
      inputs[key] = input;
      input.onchange = () =>
        edit((_, row) => {
          if (input.value === '') delete row.layer[key];
          else row.layer[key] = input.valueAsNumber;
        });
    }
    function selection() {
      return flat(scene.layers).find((r) => r.layer.id === chosen);
    }
    async function paint() {
      const token = ++ticket;
      $('sceneTime').value = scrub.value + ' / ' + scrub.max;
      try {
        if ((await renderPreview(scene, +scrub.value, id, screen)) && token === ticket)
          status.textContent = '';
      } catch (e) {
        if (token === ticket) error(e);
      }
    }
    function sync() {
      invalidControl = null;
      const rows = flat(scene.layers);
      if (!selection()) chosen = rows[0].layer.id;
      const l = selection().layer;
      $('sceneLayer').replaceChildren(
        ...rows.map(
          ({ layer, depth }) => new Option('　'.repeat(depth) + layer.id + ' · ' + layer.type, layer.id),
        ),
      );
      $('sceneLayer').value = chosen;
      $('sceneName').value = scene.name;
      $('sceneLength').value = scene.frames;
      $('sceneStart').value = scene.startFrame;
      for (const [key, input] of Object.entries(inputs)) {
        input.value = l[key] ?? '';
        input.placeholder = String(key === 'out' ? '부모 끝' : key === 'in' ? 0 : CutScene.value({}, key, 0));
      }
      $('deleteLayer').disabled = selection().siblings.length === 1;
      $('sceneTextLabel').hidden = l.type !== 'text';
      $('sceneText').value = l.text ?? '';
      $('sceneMediaLabel').hidden = l.type !== 'media' && l.type !== 'rect';
      $('sceneMedia').value = l.assetId ?? '';
      $('sceneModelLabel').hidden = l.type !== 'scene3d';
      $('sceneModel').value = l.model ?? '';
      scrub.min = scene.trimIn ?? 0;
      scrub.max = (scene.trimOut ?? scene.frames) - 1;
      setJson();
      paint();
    }
    function edit(fn) {
      invalidControl = null;
      try {
        const next = parse();
        const items = flat(next.layers),
          row = items.find((r) => r.layer.id === chosen);
        fn(next, row);
        scene = validate(next);
        sync();
      } catch (e) {
        invalidControl = e.message;
        error(e);
      }
    }
    $('sceneType').replaceChildren(...Object.entries(labels).map(([key, name]) => new Option(name, key)));
    $('sceneType').value = 'panels';
    const refreshMedia = () =>
      $('sceneMedia').replaceChildren(
        new Option('도형', ''),
        ...sourceContext()
          .media.filter((m) => m.kind !== 'audio')
          .map((m) => new Option(m.name, m.id)),
      );
    refreshMedia();
    const refreshModels = () => $('sceneModel').replaceChildren(
      ...sourceContext().models.map(({ name }) => new Option(name, name)));
    refreshModels();
    $('sceneModelFile').onchange = async ev => {
      const file = ev.target.files[0];
      if (!file) return;
      ev.target.value = '';
      try {
        const name = CutSceneModels.importName(file.name, sourceContext().models);
        await host.importModel(name, file);
        if (!screen.isConnected) return;
        refreshModels();
        $('sceneModel').value = selection().layer.model ?? '';
        $('layerKind').value = 'scene3d';
        status.textContent = name + ' 모델을 가져왔습니다.';
      } catch (e) { error(e); }
    };
    $('sceneModel').onchange = ev => edit((_, row) => { row.layer.model = ev.target.value; });
    $('layerFiles').onchange = async (ev) => {
      const files = Array.from(ev.target.files);
      if (!files.length) return;
      try {
        await host.importLayers(files);
        if (!screen.isConnected) return;
        refreshMedia();
        $('sceneMedia').value = selection().layer.assetId ?? '';
      } catch (e) {
        error(e);
      }
    };
    $('sceneLoad').onclick = () => {
      scene = template($('sceneType').value, undefined, scene.startFrame);
      scrub.value = 0;
      sync();
    };
    $('sceneLayer').onchange = (ev) => {
      try {
        scene = parse();
        chosen = ev.target.value;
        sync();
      } catch (e) {
        error(e);
      }
    };
    $('sceneMedia').onchange = (ev) =>
      edit((_, row) => {
        const l = row.layer,
          assetId = ev.target.value;
        if (assetId) {
          l.type = 'media';
          l.assetId = assetId;
          delete l.color;
        } else {
          l.type = 'rect';
          l.color = '#39455a';
          for (const k of CutScene.properties.media) delete l[k];
        }
      });
    $('sceneName').onchange = (ev) =>
      edit((s) => {
        s.name = ev.target.value;
      });
    $('sceneText').onchange = (ev) =>
      edit((_, row) => {
        row.layer.text = ev.target.value;
        if (row.layer.highlights) {
          const n = Array.from(row.layer.text).length;
          row.layer.highlights = row.layer.highlights
            .filter((r) => r.from < n)
            .map((r) => ({ ...r, to: Math.min(n, r.to) }));
        }
      });
    $('sceneStart').onchange = (ev) =>
      edit((s) => {
        s.startFrame = +ev.target.value;
      });
    $('sceneLength').onchange = (ev) =>
      edit((s) => {
        s.frames = +ev.target.value;
      });
    function reorder(dir) {
      edit((s, row) => {
        const a = row.siblings,
          i = a.indexOf(row.layer),
          j = i + dir;
        if (j >= 0 && j < a.length) [a[i], a[j]] = [a[j], a[i]];
      });
    }
    $('addLayer').onclick = () =>
      edit((_, row) => {
        const type = $('layerKind').value,
          id = type + '-' + crypto.randomUUID().slice(0, 8);
        const layer = { id, type };
        if (type === 'rect') Object.assign(layer, { color: '#485578', w: 0.4, h: 0.22 });
        if (type === 'text') layer.text = '새 문구';
        if (type === 'group') layer.layers = [{ id: id + '-text', type: 'text', text: '새 그룹' }];
        if (type === 'distortion') Object.assign(layer, { mode: 'bands', strength: 0.4 });
        if (type === 'media') {
          layer.assetId = sourceContext().media.find((m) => m.kind !== 'audio')?.id;
          if (!layer.assetId) throw new Error('먼저 시각 소재를 가져오세요.');
        }
        if (type === 'scene3d') {
          layer.model = sourceContext().models.at(-1)?.name;
          if (!layer.model) throw new Error('먼저 GLB 모델을 가져오세요.');
        }
        const target = row.layer.type === 'group' ? row.layer.layers : row.siblings;
        target.splice(row.layer.type === 'group' ? target.length : target.indexOf(row.layer) + 1, 0, layer);
        chosen = id;
      });
    $('deleteLayer').onclick = () =>
      edit((_, row) => {
        row.siblings.splice(row.siblings.indexOf(row.layer), 1);
      });
    $('sceneLower').onclick = () => reorder(-1);
    $('sceneRaise').onclick = () => reorder(1);
    json.oninput = () => {
      dirty = true;
    };
    $('sceneUseJson').onclick = () => {
      try {
        scene = parse();
        sync();
      } catch (e) {
        error(e);
      }
    };
    const saveJson = (data, name) =>
      host.download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), name);
    $('sceneSaveJson').onclick = () => {
      try {
        saveJson(parse(), 'scene.json');
      } catch (e) {
        error(e);
      }
    };
    $('sceneImport').onchange = async (ev) => {
      const file = ev.target.files[0];
      if (!file) return;
      try {
        scene = validate(JSON.parse(await file.text()));
        sync();
      } catch (e) {
        error(e);
      }
    };
    function refInfo() {
      $('refName').textContent = reference?.info.name ?? '참고할 영상을 선택하세요.';
      $('refSheet').disabled = !reference;
      $('refStart').value = 0;
      $('refEnd').value = reference?.info.duration ?? '';
    }
    refInfo();
    $('sceneRef').onchange = async (ev) => {
      const file = ev.target.files[0];
      if (!file) return;
      try {
        await openReference(file);
        if (screen.isConnected) refInfo();
      } catch (e) {
        error(e);
      }
    };
    $('refSheet').onclick = async () => {
      const button = $('refSheet');
      button.disabled = true;
      try {
        const url = await referenceSheet(+$('refStart').value, +$('refEnd').value);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'reference-frames.jpg';
        a.click();
      } catch (e) {
        error(e);
      } finally {
        button.disabled = false;
      }
    };
    $('sceneGuide').onclick = () => {
      try {
        saveJson(
          {
            instructions:
              '편집 요청에 맞춰 장면 JSON 하나를 작성하세요. example을 수정하고 media ID는 context에서 선택하세요.',
            help,
            context: sourceContext(),
            example: parse(),
          },
          'CUTROOM-AI-guide.json',
        );
      } catch (e) {
        error(e);
      }
    };
    scrub.oninput = paint;
    scrub.value = 0;
    sync();
  }
  function install(adapter) {
    host = adapter;
    window.CUTROOM_AI = Object.freeze({
      context: sourceContext,
      importFont: host.importFont,
      importModel: host.importModel,
      modelSheet,
      template,
      validate,
      apply,
      get,
      updateLayer,
      preview,
      mediaFrame,
      openReference,
      referenceFrame: (seconds = 0) => still(refAsset(), seconds),
      referenceSheet,
      referenceMotion: (start,end,options={}) => CutReferenceMotion.sample(refAsset(),start,end,options,MediaIO.frame),
      placeObject: CutSceneTemplates.placeObject,
      help: () => structuredClone(help),
      remove(id) {
        find(id);
        host.erase(id);
      },
    });
    $('openScene').onclick = () => {
      if (!host.snapshot().busy) open();
    };
  }
  window.CutSceneEditor = Object.freeze({ install, inspector });
})();
