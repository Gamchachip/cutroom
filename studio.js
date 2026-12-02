(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const localResource = (path) => window.CutroomResources?.[path] || path;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const finite = (value, fallback) => (Number.isFinite(+value) ? +value : fallback);
  const rounded = (value) => Math.round(value * 1000) / 1000;
  const uid = () => crypto.randomUUID();
  const escape = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const icon = (name) =>
    '<svg aria-hidden="true" class="icon" viewBox="0 0 24 24">' +
    (window.CutIcons?.[name] || '') +
    '</svg>';
  function icons(root = document) {
    for (const node of root.querySelectorAll('i[data-i]')) {
      const holder = document.createElement('span');
      holder.innerHTML = icon(node.dataset.i);
      const svg = holder.firstChild;
      svg.classList.add(...node.classList);
      node.replaceWith(svg);
    }
  }
  const time = (value) => {
    const cs = Math.floor(Math.max(0, value) * 100 + 0.001);
    return (
      String(Math.floor(cs / 6000)).padStart(2, '0') +
      ':' +
      String(Math.floor(cs / 100) % 60).padStart(2, '0') +
      '.' +
      String(cs % 100).padStart(2, '0')
    );
  };
  const fmt = (value) => rounded(value).toFixed(2);
  const types = {
    crt: 'CRT',
    split: '화면 분할',
    transition: '컷 전환',
    caption: '한글 자막',
    motion: '모션 그래픽',
  };
  const presets = {
    crt: [
      ['scanline', '주사선'],
      ['rgb', 'RGB 색 번짐'],
      ['vhs', 'VHS 흔들림'],
      ['phosphor', '녹색 형광체'],
    ],
    split: [
      ['vertical', '좌우 분할'],
      ['horizontal', '상하 분할'],
      ['pip', '화면 속 화면'],
    ],
    transition: Object.entries(CutTimeline.transitionPresets).map(([key, spec]) => [key, spec.name]),
    caption: [
      ...Object.entries(TrailerKit.captions).map(([key, style]) => [key, style.label]),
      ['basic', '기본 대사'],
      ['pop', '팝업 자막'],
      ['typewriter', '한글 타자기'],
      ['highlight', '단어 강조'],
    ],
    motion: [
      ['lowerthird', '하단 이름표'],
      ['target', '포커스 표시'],
      ['title', '제목 카드'],
    ],
  };
  const cutUsage = {
    'crt-sync-break': '주사선 휘어짐 · 수신 잡음',
    'crt-glitch': '웨이브 진입',
    'crt-power': '타이틀 공개',
    'crt-roll': '장면 급변',
    'fade-black': '장면 전환',
    'fade-in': '다음 컷 등장',
    'fade-out': '이전 컷 마무리',
    'fade-white': '순간 강조',
    'zoom-through': '속도감',
    dissolve: '시간 경과',
    wipe: '장소 변경',
    dip: '장면 구분',
  };
  const isJoinDrag = (data) =>
    ['application/x-cutroom-transition', 'application/x-cutroom-join'].some((type) =>
      data.types.includes(type),
    );
  const artLabels = {
    basic: '한글 대사',
    pop: '팝!',
    typewriter: '안녕▏',
    ...Object.fromEntries(Object.entries(TrailerKit.captions).map(([key, style]) => [key, style.sample])),
    highlight: '강조',
    lowerthird: '이름표',
    target: '⌖',
    title: 'TITLE',
  };
  const presetName = (e) => e.scene?.name || presets[e.type]?.find((p) => p[0] === e.preset)?.[1] || '';
  const blankProject = () => ({
    version: 1,
    name: '새 프로젝트',
    aspect: 'landscape',
    workflow: 'trailer',
    media: [],
    clips: [],
    effects: [],
    audio: [],
    markers: [],
  });
  const assets = new Map();
  const originals = new WeakMap();
  const fontFiles = new Map();
  let inspector = 'home',
    showEmpty = false,
    showGuides = false,
    allTransitions = false;
  const workflow = () => project.workflow || (project.aspect === 'portrait' ? 'shorts' : 'youtube');
  let project = blankProject(),
    selectedClip = null,
    selectedEffect = null,
    selectedAsset = null,
    category = 'crt',
    preset = 'scanline';
  let at = 0,
    region = { start: 0, end: 0 },
    playing = false,
    muted = false,
    zoom = 1,
    busy = true,
    exporting = false,
    playEpoch = 0,
    clockOrigin = 0,
    framePending = false;
  let history = [],
    future = [],
    db = null,
    saveVersion = 0,
    persistError = false,
    noticeTimer = 0,
    dialogHandler = null;
  let selectedIds = new Set(),
    selectedAudio = null,
    selectedMarker = null,
    anchorId = null;
  let snap = true,
    itemClipboard = null,
    styleClipboard = null,
    liveField = null;
  let previewTicket = 0,
    auditionRange = null;
  const defaults = () => ({
    intensity: 0.65,
    color: '#c9f787',
    text: '',
    x: 0.5,
    y: 0.79,
    ratio: 0.5,
    focusX: 0.5,
    focusY: 0.5,
    secondaryFocusX: 0.5,
    secondaryFocusY: 0.5,
    sourceStart: 0,
    transitionDuration: 0.55,
  });
  let draft = defaults();
  const videoDuration = () => project.clips.reduce((s, c) => s + c.duration, 0);
  const duration = () =>
    project.audio.reduce((s, c) => Math.max(s, c.start + c.duration), CutScene.horizon(project,videoDuration()));
  const activeAudio = () => project.audio.find((c) => c.id === selectedAudio);
  const allItems = () => [...project.clips, ...project.effects, ...project.audio, ...project.markers];
  const positions = () => {
    let start = 0;
    return project.clips.map((c) => {
      const row = { clip: c, start, end: start + c.duration };
      start = row.end;
      return row;
    });
  };
  const metadata = (id) => project.media.find((m) => m.id === id);
  const activeClip = () => project.clips.find((c) => c.id === selectedClip);
  const activeEffect = () => project.effects.find((e) => e.id === selectedEffect);
  const shotAt = (t) =>
    positions().find((c) => t >= c.start - 1e-6 && t < c.end - 1e-6) ||
    (Math.abs(t - videoDuration()) < 0.00001 ? positions().at(-1) : null);
  const remember = (snapshot = JSON.stringify(project)) => {
    history.push(snapshot);
    const dropSnapshots = history.length > 70 || future.length > 0;
    if (history.length > 70) history.shift();
    future = [];
    if (dropSnapshots) CutSceneModels.prune(id =>
      project.sceneModels?.some(model => model.id === id) || history.some(revision => revision.includes(id)));
  };
  function say(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => ($('toast').hidden = true), 4000);
  }
  function errorText(err) {
    return String(err?.message || err || '다시 시도해 주세요.');
  }
  function setStatus(text) {
    $('saveStatus').querySelector('span').textContent = text;
  }
  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('cutroom-local-v1', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('project');
        req.result.createObjectStore('media');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function dbGet(store, key) {
    return new Promise((resolve, reject) => {
      const r = db.transaction(store).objectStore(store).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  function dbWrite(store, key, value) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  }
  async function save() {
    const version = ++saveVersion;
    if (!db || persistError) {
      setStatus('이번 세션만 저장');
      return;
    }
    setStatus('저장 중');
    try {
      await dbWrite('project', 'active', structuredClone(project));
      if (version === saveVersion) setStatus('로컬 저장됨');
    } catch {
      setStatus('저장 공간 부족');
      say('로컬 저장 공간을 확인해 주세요. 현재 편집본은 내보낼 수 있습니다.');
    }
  }
  function audioClips() {
    const voices =
      project.duckMusic === false
        ? []
        : project.audio
            .filter((c) => c.isVoice && (c.volume ?? 1) > 0)
            .map((c) => ({ start: c.start, end: c.start + c.duration }));
    return positions()
      .map(({ clip: c, start }) => ({
        asset: assets.get(c.assetId),
        start,
        sourceStart: c.sourceStart,
        duration: c.duration,
        volume: c.volume ?? 1,
      }))
      .concat(
        project.audio.map((c) => ({
          ...c,
          asset: assets.get(c.assetId),
          duckRanges: c.role === 'bgm' ? voices : [],
        })),
      )
      .filter((c) => c.asset?.hasAudio)
      .concat(project.effects
        .filter((e) => e.type === 'transition' && e.preset === 'crt-sync-break')
        .map((e) => ({
          syncBreak: true,
          start: e.start,
          duration: e.end - e.start,
          volume: (e.staticVolume ?? 0.8) * (e.intensity ?? 1),
        })));
  }
  function reconcile() {
    const total = duration();
    CutTimeline.reconcileTransitions(project);
    project.effects = project.effects.filter((e) => {
      e.start = clamp(e.start, 0, total);
      e.end = clamp(e.end, 0, total);
      return e.end - e.start > 0.009;
    });
    at = clamp(at, 0, total);
    region.start = clamp(region.start, 0, total);
    region.end = clamp(region.end, region.start, total);
    if (!activeClip()) selectedClip = project.clips[0]?.id ?? null;
    if (!activeEffect()) { selectedEffect = null; if (inspector === 'scene') inspector = 'home'; }
    if (!activeAudio()) selectedAudio = null;
    if (!project.markers.some((m) => m.id === selectedMarker)) selectedMarker = null;
    const valid = new Set(allItems().map((item) => item.id));
    selectedIds = new Set([...selectedIds].filter((id) => valid.has(id)));
    if (!metadata(selectedAsset)) selectedAsset = activeClip()?.assetId ?? project.media[0]?.id ?? null;
  }
  function commit(change) {
    if (busy || exporting) return;
    stop();
    const before = JSON.stringify(project);
    change();
    reconcile();
    if (JSON.stringify(project) !== before) {
      remember(before);
      save();
    }
    drawUI();
  }
  function restoreHistory(back) {
    const from = back ? history : future,
      to = back ? future : history;
    if (!from.length || busy || exporting) return;
    stop();
    liveField = null;
    const inspectedCut = inspector === 'cut' ? targetCut()?.clip.id : null;
    to.push(JSON.stringify(project));
    project = JSON.parse(from.pop());
    reconcile();
    if (
      inspectedCut &&
      positions()
        .slice(1)
        .some((row) => row.clip.id === inspectedCut)
    )
      openCut(inspectedCut);
    else {
      if (activeEffect()) loadEffect(activeEffect());
      else inspector = 'home';
      drawUI();
    }
    save();
  }
  function dimensions(size) {
    return project.aspect === 'portrait'
      ? [size, Math.round((size * 16) / 9 / 2) * 2]
      : project.aspect === 'square'
        ? [size, size]
        : [Math.round((size * 16) / 9 / 2) * 2, size];
  }
  function stop() {
    playing = false;
    auditionRange = null;
    playEpoch++;
    window.MediaIO?.stopAudio?.();
    $('play').innerHTML = icon('play');
    $('play').setAttribute('aria-label', '재생');
  }
  async function paint() {
    const ticket = ++previewTicket,
      canvas = $('preview'),
      [w, h] = dimensions(540);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    try {
      await StudioRender.draw(
        canvas,
        project,
        Math.max(0, Math.min(at, duration() - 0.001)),
        assets,
        MediaIO.frame,
      );
    } catch (err) {
      if (ticket === previewTicket) {
        stop();
        say('미리보기 오류 · ' + errorText(err));
      }
    }
  }
  function playCursor() {
    const total = duration();
    $('playTime').textContent = time(at);
    $('totalTime').textContent = time(total);
    $('playhead').style.left = (at / (total || 1)) * 100 + '%';
  }
  function seek(t) {
    stop();
    at = clamp(t, 0, duration());
    playCursor();
    paint();
  }
  async function togglePlay() {
    if (playing) {
      stop();
      paint();
      return;
    }
    if (!duration() || busy || exporting) return;
    const end = auditionRange?.end ?? duration();
    if (at >= end - 0.018) at = auditionRange?.start ?? 0;
    const epoch = ++playEpoch;
    playing = true;
    $('play').innerHTML = icon('pause');
    $('play').setAttribute('aria-label', '일시정지');
    clockOrigin = performance.now() / 1000 - at;
    if (!muted && !window.NarrationUI?.recording) {
      try {
        await MediaIO.previewAudio(audioClips(), at);
      } catch (err) {
        if (epoch === playEpoch) say('미리보기 소리 · ' + errorText(err));
      }
    }
    if (epoch !== playEpoch) return;
    clockOrigin = performance.now() / 1000 - at;
    function loop() {
      if (epoch !== playEpoch || !playing) return;
      at = Math.min(end, performance.now() / 1000 - clockOrigin);
      playCursor();
      if (!framePending) {
        framePending = true;
        paint().finally(() => {
          framePending = false;
        });
      }
      if (at >= end) {
        stop();
        paint();
        return;
      }
      requestAnimationFrame(loop);
    }
    loop();
  }
  function setRange(a, b) {
    region = { start: clamp(Math.min(a, b), 0, duration()), end: clamp(Math.max(a, b), 0, duration()) };
    updateRangeUI();
  }
  function updateRangeUI() {
    if (document.activeElement !== $('rangeStart')) $('rangeStart').value = fmt(region.start);
    if (document.activeElement !== $('rangeEnd')) $('rangeEnd').value = fmt(region.end);
    $('rangeStart').max = $('rangeEnd').max = duration();
    $('selectionInfo').textContent =
      (selectedIds.size > 1 ? selectedIds.size + '개 선택  ·  ' : '') +
      '선택 구간  ' +
      time(region.start) +
      ' – ' +
      time(region.end) +
      '  ·  ' +
      fmt(region.end - region.start) +
      '초';
    const nextCaption = $('nextCaption');
    if (nextCaption)
      nextCaption.disabled = !activeEffect() || activeEffect().end >= videoDuration() - 0.04;
    const cutSpan = $('cutSpan'),
      transition = activeEffect();
    if (cutSpan)
      cutSpan.textContent =
        transition?.type === 'transition'
          ? time(transition.start) +
            ' – ' +
            time(transition.end) +
            ' · 실제 ' +
            fmt(transition.end - transition.start) +
            '초'
          : '';
    const shade = $('ruler').querySelector('.range-shade');
    if (shade) {
      shade.style.left = (region.start / (duration() || 1)) * 100 + '%';
      shade.style.width = ((region.end - region.start) / (duration() || 1)) * 100 + '%';
    }
  }
  function readRange() {
    const a = $('rangeStart').valueAsNumber,
      b = $('rangeEnd').valueAsNumber;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b <= a || b > duration() + 0.011) {
      say('영상 안에서 시작보다 늦은 구간 끝을 지정해 주세요.');
      return false;
    }
    region = {
      start: $('rangeStart').value === fmt(region.start) ? region.start : a,
      end: $('rangeEnd').value === fmt(region.end) ? region.end : Math.min(b, duration()),
    };
    return true;
  }
  function drawMedia() {
    const list = $('assetList');
    list.replaceChildren();
    $('mediaCount').textContent = project.media.length;
    for (const m of project.media) {
      const a = assets.get(m.id);
      if (!a) continue;
      const row = document.createElement('div');
      row.className = 'asset-row' + (m.id === selectedAsset ? ' current' : '');
      row.draggable = true;
      row.innerHTML =
        '<button class="asset-pick"><span class="thumb"><time>' +
        time(a.duration).slice(0, 5) +
        '</time></span><span class="asset-name"><strong>' +
        escape(m.name) +
        '</strong><small>' +
        (a.width ? a.width + ' × ' + a.height : '오디오') +
        '</small></span></button><button class="asset-add" title="타임라인에 추가" aria-label="' +
        escape(m.name) +
        ' 타임라인에 추가">' +
        icon('plus') +
        '</button>';
      if (!a.width) row.querySelector('.thumb').classList.add('audio-thumb');
      if (a.width)
        row.querySelector('.thumb').style.backgroundImage =
          'url("' + (m.demo ? localResource('assets/' + m.demo + '.jpg') : a.thumbnail) + '")';
      row.querySelector('.asset-pick').onclick = () => {
        selectedAsset = m.id;
        drawMedia();
      };
      row.querySelector('.asset-pick').ondblclick = () => appendClip(m.id);
      row.querySelector('.asset-add').onclick = () => appendClip(m.id);
      row.ondragstart = (ev) => {
        ev.dataTransfer.setData('application/x-cutroom-media', m.id);
        ev.dataTransfer.effectAllowed = 'copy';
      };
      list.append(row);
    }
    if (!project.media.length)
      list.innerHTML = '<p class="empty-library">영상, 이미지 또는 오디오 파일을 여기에 놓으세요.</p>';
    const sound = activeAudio(),
      c = sound || (selectedIds.has(selectedClip) ? activeClip() : null),
      a = assets.get(c?.assetId);
    $('audioFades').hidden = $('audioRoleLabel').hidden = !sound;
    $('clipFrame').hidden = !a || !!sound;
    if (a && !sound) {
      $('frameFit').value = c.fit || 'cover';
      $('focusDetails').hidden = c.fit === 'contain';
      $('frameX').value = (c.focusX ?? 0.5) * 100;
      $('frameY').value = (c.focusY ?? 0.5) * 100;
    }
    if (sound) {
      $('audioRole').value = sound.isVoice ? 'voice' : sound.role || 'bgm';
      for (const key of ['fadeIn', 'fadeOut']) {
        $(key).max = sound.duration;
        $(key).value = rounded(sound[key] || 0);
      }
    }
    $('clipControls').hidden = !a;
    $('clipInfo').textContent = a ? metadata(c.assetId).name : '타임라인에서 클립을 선택하세요.';
    if (a) {
      $('trimIn').value = fmt(c.sourceStart);
      $('trimOut').value = fmt(c.sourceStart + c.duration);
      $('trimIn').max = $('trimOut').max = a.duration;
      $('clipVolume').value = Math.round((c.volume ?? 1) * 100);
      $('volValue').textContent = $('clipVolume').value + '%';
    }
  }
  function only(id) {
    if (category === 'transition') delete draft.targetClipId;
    selectedIds = new Set(id ? [id] : []);
    anchorId = id;
    selectedAudio = selectedMarker = selectedEffect = null;
    liveField = null;
  }
  function placeMedia(id, placement = {}) {
    const asset = assets.get(id);
    const c = { id: uid(), assetId: id, sourceStart: 0, duration: asset.duration, volume: 1 };
    const audio = !asset.width || placement.role;
    if (audio && !asset.hasAudio) return false;
    const start = audio
      ? (placement.time ?? at)
      : (positions()[placement.slot]?.start ?? videoDuration());
    only(c.id);
    if (audio) {
      if (placement.limit > 0) c.duration = Math.min(c.duration, placement.limit);
      project.audio.push({
        ...c,
        ...(placement.isVoice ? { isVoice: true } : {}),
        start,
        role: placement.role || 'bgm',
        fadeIn: 0,
        fadeOut: 0,
      });
      selectedAudio = c.id;
    } else {
      const slot = placement.slot ?? project.clips.length;
      project.clips.push(c);
      if (slot < project.clips.length - 1) CutTimeline.reorderClips(project, [c.id], slot);
      selectedClip = c.id;
    }
    selectedAsset = id;
    at = start;
    region = { start, end: start + c.duration };
    return true;
  }
  function appendClip(id, placement) {
    if (!assets.has(id)) return;
    if (placement?.role && !assets.get(id).hasAudio) return say('소리가 있는 미디어를 선택하세요.');
    commit(() => placeMedia(id, placement));
  }
  function splitClip() {
    const row = shotAt(at);
    if (!row || at - row.start < 0.035 || row.end - at < 0.035) {
      say('나눌 클립 안쪽으로 재생 헤드를 옮겨 주세요.');
      return;
    }
    commit(() => {
      const c = row.clip,
        local = at - row.start;
      const second = {
        ...c,
        id: uid(),
        sourceStart: c.sourceStart + local,
        duration: c.duration - local,
      };
      c.duration = local;
      project.clips.splice(project.clips.indexOf(c) + 1, 0, second);
      only(second.id);
      selectedClip = second.id;
      selectedAsset = c.assetId;
      selectedEffect = null;
      region = { start: at, end: row.end };
    });
  }
  function removeRange(range) {
    if (!range || range.end <= range.start || range.start >= videoDuration())
      return say('잘라낼 영상 구간을 선택하세요.');
    commit(() => {
      CutTimeline.rippleDelete(project, range.start, Math.min(range.end, videoDuration()));
      at = Math.min(range.start, videoDuration());
      const row = shotAt(at);
      only(row?.clip.id);
      selectedClip = row?.clip.id;
      region = row ? { start: row.start, end: row.end } : { start: at, end: at };
    });
  }
  function deleteSelected() {
    if (!selectedIds.size) return;
    commit(() => {
      const rows = positions()
        .filter((r) => selectedIds.has(r.clip.id))
        .reverse();
      for (const key of ['effects', 'audio', 'markers'])
        project[key] = project[key].filter((x) => !selectedIds.has(x.id));
      for (const r of rows) CutTimeline.rippleDelete(project, r.start, r.end);
      only(null);
      inspector = 'home';
      at = Math.min(rows.at(-1)?.start ?? at, duration());
      region = { start: at, end: at };
    });
  }
  function reorder(index, delta) {
    const dest = index + delta,
      c = project.clips[index];
    if (!c || dest < 0 || dest >= project.clips.length) return;
    gestureCommit({ type: 'reorder', kind: 'clip', id: c.id, index: dest });
  }
  function trim() {
    const sound = activeAudio(),
      start = $('trimIn').valueAsNumber,
      end = $('trimOut').valueAsNumber;
    if (!sound) {
      if (activeClip()) trimClip(activeClip(), start, end);
      return;
    }
    if (!(start >= 0 && end - start >= 0.035 && end <= assets.get(sound.assetId).duration + 0.011))
      return say('원본 범위 안에서 시작과 끝을 지정하세요.');
    commit(() => {
      sound.sourceStart = start;
      sound.duration = Math.min(assets.get(sound.assetId).duration, end) - start;
      sound.fadeIn = Math.min(sound.fadeIn, sound.duration);
      sound.fadeOut = Math.min(sound.fadeOut, sound.duration);
      region = { start: sound.start, end: sound.start + sound.duration };
    });
  }
  function trimClip(c, s, e) {
    const a = assets.get(c.assetId);
    if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e - s < 0.035 || e > a.duration + 0.011) {
      say('원본 범위 안에서 유효한 시작과 끝을 입력해 주세요.');
      return;
    }
    e = Math.min(e, a.duration);
    commit(() => {
      const row = positions().find((r) => r.clip.id === c.id);
      const map = (t) =>
        t <= row.start
          ? t
          : t >= row.end
            ? t + (e - s) - c.duration
            : row.start + clamp(c.sourceStart + t - row.start - s, 0, e - s);
      for (const x of project.effects) {
        x.start = map(x.start);
        x.end = map(x.end);
      }
      at = map(at);
      c.sourceStart = s;
      c.duration = e - s;
      only(c.id);
      selectedClip = c.id;
      region = { start: row.start, end: row.start + c.duration };
    });
  }
  function waveform(bar, asset, c, pixels) {
    if (!asset?.hasAudio) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'waveform';
    canvas.width = Math.max(1, Math.min(3500, Math.ceil(pixels)));
    canvas.height = 24;
    canvas.setAttribute('aria-hidden', 'true');
    bar.append(canvas);
    MediaIO.waveform(asset)
      .then((peaks) => {
        if (!canvas.isConnected || !peaks.length) return;
        const ctx = canvas.getContext('2d'),
          w = canvas.width;
        const scale = peaks.length / asset.duration,
          a = c.sourceStart * scale,
          count = c.duration * scale;
        let max = 0.002;
        for (const p of peaks) max = Math.max(max, p);
        ctx.fillStyle = '#91d4c0';
        for (let i = 0; i < w; i++) {
          const from = Math.floor(a + (i * count) / w),
            to = Math.min(peaks.length, Math.ceil(a + ((i + 1) * count) / w));
          let amp = 0;
          for (let j = from; j < to; j++) amp = Math.max(amp, peaks[j]);
          const h = Math.max(1, Math.round((22 * amp) / max));
          ctx.fillRect(i, (24 - h) / 2, 1, h);
        }
      })
      .catch(() => {});
  }
  function handles(bar, sides = ['left', 'right']) {
    for (const side of sides) {
      const h = document.createElement('i');
      h.dataset.trim = side;
      h.className = 'trim-handle ' + side;
      h.title = side === 'left' ? '시작점 조절' : '끝점 조절';
      bar.append(h);
    }
  }
  function drawTracks() {
    const total = duration(),
      scale = total || 10,
      tracks = $('tracks');
    tracks.style.width = zoom * 100 + '%';
    const ruler = $('ruler');
    ruler.innerHTML = '<span class="range-shade"></span>';
    const width = Math.max(200, $('trackScroll').clientWidth * zoom),
      target = scale / (width / 85);
    const powers = [0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
    const step = powers.find((n) => n >= target) || 3600;
    const frag = document.createDocumentFragment();
    for (let i = 0; (i * step) / 4 < scale - 0.0001 && i < 2400; i++) {
      const t = (i * step) / 4,
        mark = document.createElement('span');
      mark.className = 'tickmark' + (i % 4 ? ' minor' : '');
      mark.style.left = (t / scale) * 100 + '%';
      if (i % 4 === 0) mark.textContent = step < 1 ? time(t) : time(t).slice(0, 5);
      frag.append(mark);
    }
    ruler.append(frag);
    for (const m of project.markers) {
      if (m.time > total) continue;
      const b = document.createElement('button');
      b.className = 'beat-marker' + (selectedIds.has(m.id) ? ' selected' : '');
      b.dataset.marker = m.id;
      b.style.left = (m.time / scale) * 100 + '%';
      b.title = m.label + ' · ' + time(m.time);
      b.setAttribute('aria-label', b.title);
      ruler.append(b);
    }
    const video = $('videoTrack');
    video.replaceChildren();
    const rows = positions();
    for (const { clip: c, start } of rows) {
      const m = metadata(c.assetId),
        a = assets.get(c.assetId);
      const bar = document.createElement('button');
      bar.className = 'timeline-clip' + (selectedIds.has(c.id) ? ' selected' : '');
      bar.dataset.clip = c.id;
      bar.style.left = (start / scale) * 100 + '%';
      bar.style.width = 'calc(' + (c.duration / scale) * 100 + '% - 2px)';
      if (a)
        bar.style.backgroundImage =
          'url("' + (m?.demo ? localResource('assets/' + m.demo + '.jpg') : a.thumbnail) + '")';
      bar.innerHTML =
        '<span class="clip-title">' +
        escape(m?.name || '영상') +
        '</span><i class="trim-handle left" data-trim="left" title="앞부분 트림"></i><i class="trim-handle right" data-trim="right" title="뒷부분 트림"></i>';
      bar.title = (m?.name || '영상') + ' · ' + fmt(c.duration) + '초';
      waveform(bar, a, c, (c.duration / scale) * width);
      const strip = m?.demo ? localResource('assets/' + m.demo + '-strip.jpg') : a?.filmstrip;
      if (strip && a) {
        const frames = document.createElement('span');
        frames.className = 'filmstrip';
        frames.setAttribute('aria-hidden', 'true');
        const tiles = clamp(Math.ceil(((c.duration / scale) * width) / 76), 1, 80);
        for (let n = 0; n < tiles; n++) {
          const frame = document.createElement('i');
          const sourceT = c.sourceStart + ((n + 0.5) * c.duration) / tiles,
            index = clamp(Math.round((sourceT / a.duration) * 7), 0, 7);
          frame.style.backgroundImage = 'url("' + strip + '")';
          frame.style.backgroundPosition = (index / 7) * 100 + '% center';
          frames.append(frame);
        }
        bar.prepend(frames);
      }
      video.append(bar);
    }
    for (const row of rows.slice(1)) {
      const id = row.clip.id,
        effect = project.effects.find((e) => e.type === 'transition' && e.targetClipId === id);
      const button = document.createElement('button');
      button.dataset.cutTarget = id;
      button.className = 'cut-join' + (effect ? ' has-transition' : '');
      button.style.left = (row.start / scale) * 100 + '%';
      button.title = time(row.start) + ' · ' + (effect ? presetName(effect) + ' 편집' : '컷 전환 추가');
      button.setAttribute('aria-label', button.title);
      button.textContent = effect ? '⋈' : '+';
      button.setAttribute('aria-pressed', String(!!effect && selectedIds.has(effect.id)));
      button.classList.toggle('selected', !!effect && selectedIds.has(effect.id));
      if (effect) {
        button.dataset.transitionId = effect.id;
        button.draggable = true;
        button.title += ' · 다른 경계로 끌어 이동';
        button.ondragstart = (ev) => {
          ev.dataTransfer.setData('application/x-cutroom-join', effect.id);
          ev.dataTransfer.effectAllowed = 'move';
        };
      }
      button.onclick = (ev) => {
        if (effect && (ev.ctrlKey || ev.metaKey || ev.shiftKey)) selectItem('effect', effect.id, ev);
        else openCut(id);
      };
      button.ondragover = (ev) => {
        if (isJoinDrag(ev.dataTransfer)) {
          ev.preventDefault();
          ev.stopPropagation();
          button.classList.add('join-over');
        }
      };
      button.ondragleave = () => button.classList.remove('join-over');
      button.ondrop = (ev) => {
        if (!isJoinDrag(ev.dataTransfer)) return;
        const sourceId = ev.dataTransfer.getData('application/x-cutroom-join');
        if (sourceId) {
          ev.preventDefault();
          ev.stopPropagation();
          button.classList.remove('join-over');
          const source = project.effects.find((e) => e.id === sourceId && e.type === 'transition');
          if (!source || source.targetClipId === id) return;
          commit(() => {
            if (effect) effect.targetClipId = source.targetClipId;
            source.targetClipId = id;
          });
          openCut(id);
          say(effect ? '두 경계의 전환 위치를 바꿨습니다.' : '선택한 경계로 전환을 옮겼습니다.');
          return;
        }
        const key = ev.dataTransfer.getData('application/x-cutroom-transition');
        if (!Object.hasOwn(CutTimeline.transitionPresets, key)) return;
        ev.preventDefault();
        ev.stopPropagation();
        openCut(id);
        choosePreset(key);
      };
      video.append(button);
    }
    for (const [laneId, role, label] of [
      ['audioTrack', 'bgm', 'audio'],
      ['sfxTrack', 'sfx', 'sfx'],
    ]) {
      const lane = $(laneId),
        rows = [];
      lane.replaceChildren();
      for (const c of project.audio
        .filter((c) => (c.role || 'bgm') === role)
        .sort((a, b) => a.start - b.start)) {
        let index = rows.findIndex((end) => end <= c.start + 0.0001);
        if (index < 0) index = rows.length;
        rows[index] = c.start + c.duration;
        const bar = document.createElement('button');
        bar.dataset.audio = c.id;
        bar.className = 'sound-block' + (selectedIds.has(c.id) ? ' selected' : '');
        bar.style.cssText =
          'top:' +
          (3 + index * 30) +
          'px;left:' +
          (c.start / scale) * 100 +
          '%;width:calc(' +
          (c.duration / scale) * 100 +
          '% - 1px)';
        const name = document.createElement('span');
        name.textContent = metadata(c.assetId)?.name || '오디오';
        bar.title = name.textContent + ' · ' + fmt(c.duration) + '초';
        bar.append(name);
        waveform(bar, assets.get(c.assetId), c, (c.duration / scale) * width);
        handles(bar);
        lane.append(bar);
      }
      const height = 34 + Math.max(0, rows.length - 1) * 30 + 'px';
      lane.style.height = document.querySelector('.track-label.' + label).style.height = height;
    }
    for (const [id, match, labelClass] of [
      ['fxTrack', (e) => !['motion', 'caption', 'transition'].includes(e.type), 'effect'],
      ['captionTrack', (e) => e.type === 'caption', 'caption'],
      ['motionTrack', (e) => e.type === 'motion', 'motion'],
    ]) {
      const lane = $(id);
      lane.replaceChildren();
      const rows = [];
      for (const e of project.effects.filter(match).sort((a, b) => a.start - b.start)) {
        let idx = rows.findIndex((end) => end <= e.start + 0.0001);
        if (idx < 0) idx = rows.length;
        rows[idx] = e.end;
        const bar = document.createElement('button');
        bar.className = 'fx-block' + (selectedIds.has(e.id) ? ' selected' : '');
        bar.style.top = 3 + idx * 25 + 'px';
        bar.style.left = (e.start / scale) * 100 + '%';
        bar.style.width = 'calc(' + ((e.end - e.start) / scale) * 100 + '% - 1px)';
        bar.textContent = (e.type === 'crt' ? 'CRT · ' : '') + (e.scene?.name || e.text || presetName(e));
        bar.title = presetName(e) + ' · ' + time(e.start) + ' – ' + time(e.end);
        bar.dataset.effect = e.id;
        handles(bar);
        lane.append(bar);
      }
      const h = 31 + Math.max(0, rows.length - 1) * 25 + 'px';
      lane.style.height = h;
      document.querySelector('.track-label.' + labelClass).style.height = h;
    }
    for (const [id, label] of [
      ['motionTrack', 'motion'],
      ['fxTrack', 'effect'],
      ['sfxTrack', 'sfx'],
    ]) {
      $(id).hidden = document.querySelector('.track-label.' + label).hidden =
        !showEmpty && !$(id).childElementCount;
    }
    playCursor();
    updateRangeUI();
  }
  function pointerTime(ev) {
    const rect = $('tracks').getBoundingClientRect();
    return clamp(((ev.clientX - rect.left) / Math.max(1, rect.width)) * duration(), 0, duration());
  }
  function loadEffect(e) {
    if (e.type === 'scene') {
      inspector = 'scene';
      selectedEffect = e.id;
      region = {start:e.start,end:e.end};
      return;
    }
    inspector = e.type === 'transition' ? 'cut' : 'effect';
    selectedEffect = e.id;
    category = e.type;
    preset = e.preset;
    draft = { ...defaults(), ...structuredClone(e) };
    region = { start: e.start, end: e.end };
  }
  function activate(id) {
    inspector = 'home';
    selectedEffect = selectedAudio = selectedMarker = null;
    liveField = null;
    if (category === 'transition') delete draft.targetClipId;
    const row = positions().find((r) => r.clip.id === id);
    const e = project.effects.find((e) => e.id === id);
    const sound = project.audio.find((c) => c.id === id);
    const marker = project.markers.find((m) => m.id === id);
    if (row) {
      selectedClip = id;
      selectedAsset = row.clip.assetId;
      region = { start: row.start, end: row.end };
    } else if (e) loadEffect(e);
    else if (sound) {
      selectedAudio = id;
      selectedAsset = sound.assetId;
      region = { start: sound.start, end: sound.start + sound.duration };
    } else if (marker) selectedMarker = id;
  }
  function selectItem(kind, id, mods = {}) {
    const collection =
      kind === 'clip'
        ? project.clips
        : kind === 'audio'
          ? project.audio
          : kind === 'marker'
            ? project.markers
            : project.effects;
    if (mods.shiftKey && anchorId && anchorId !== id) {
      const item = collection.find((x) => x.id === id);
      const group = collection.filter((x) =>
        kind === 'effect'
          ? laneType(x) === laneType(item)
          : kind === 'audio'
            ? x.role === item.role
            : true,
      );
      if (kind !== 'clip') group.sort((a, b) => (a.start ?? a.time) - (b.start ?? b.time));
      const a = group.findIndex((x) => x.id === anchorId),
        b = group.findIndex((x) => x.id === id);
      if (a >= 0 && b >= 0)
        for (const x of group.slice(Math.min(a, b), Math.max(a, b) + 1)) selectedIds.add(x.id);
      else selectedIds.add(id);
    } else if (mods.ctrlKey || mods.metaKey) {
      if (selectedIds.has(id)) selectedIds.delete(id);
      else selectedIds.add(id);
      anchorId = id;
    } else only(id);
    activate(selectedIds.has(id) ? id : [...selectedIds].at(-1));
    if (!(mods.ctrlKey || mods.metaKey || mods.shiftKey)) {
      const marker = project.markers.find((m) => m.id === id);
      seek(marker?.time ?? mods.time ?? (region.start + region.end) / 2);
    }
    drawUI();
  }
  function laneType(e) {
    return ['motion', 'caption', 'transition'].includes(e.type) ? e.type : 'fx';
  }
  function editEffect(e) {
    selectItem('effect', e.id);
  }
  function gestureSnapshot() {
    return {
      duration: duration(),
      at,
      snap,
      disabled: busy || exporting,
      selectedIds: [...selectedIds],
      clips: positions().map(({ clip: c, start, end }) => ({
        ...c,
        start,
        end,
        sourceDuration: assets.get(c.assetId)?.duration,
      })),
      effects: project.effects,
      audio: project.audio.map((c) => ({
        ...c,
        end: c.start + c.duration,
        sourceDuration: assets.get(c.assetId)?.duration,
      })),
      markers: project.markers.filter((m) => m.time <= duration()),
    };
  }
  function gestureCommit(ch) {
    const { kind, id, type, side } = ch;
    if (!selectedIds.has(id)) only(id);
    const row = positions().find((r) => r.clip.id === id);
    if (kind === 'clip' && type === 'trim' && row)
      return trimClip(row.clip, ch.sourceStart, ch.sourceEnd);
    commit(() => {
      if (kind === 'clip' && type === 'reorder' && row) {
        const old = project.clips.indexOf(row.clip);
        CutTimeline.reorderClips(project, selectedIds, ch.index > old ? ch.index + 1 : ch.index);
      } else {
        const item = allItems().find((x) => x.id === id);
        if (!item) return;
        const start = item.start ?? item.time,
          end = item.end ?? start + item.duration;
        const delta =
          kind === 'marker'
            ? ch.time - start
            : type === 'move' && item.type === 'transition'
              ? positions()[ch.cutIndex + 1].start - CutTimeline.cutTime(item)
              : type === 'trim' && side === 'right'
                ? ch.end - end
                : ch.start - start;
        if (kind === 'audio' && ch.role && ch.role !== (item.role || 'bgm'))
          for (const c of project.audio) if (selectedIds.has(c.id)) c.role = ch.role;
        CutTimeline.editTimed(
          project,
          selectedIds,
          type === 'trim' ? side : 'move',
          delta,
          (assetId) => assets.get(assetId)?.duration,
        );
      }
      activate(id);
      at =
        kind === 'marker'
          ? project.markers.find((m) => m.id === id).time
          : kind === 'effect'
            ? (region.start + region.end) / 2
            : region.start;
    });
  }
  function duplicateSelected() {
    if (!selectedIds.size) return;
    commit(() => {
      const ids = CutTimeline.duplicate(project, selectedIds, at);
      if (!ids.length) return say('이 위치에 복제할 공간이 없습니다.');
      selectedIds = new Set(ids);
      anchorId = ids[0];
      activate(anchorId);
    });
  }
  function copySelected() {
    const snapshot = CutTimeline.copyItems(project, selectedIds);
    if (!snapshot) return say('복사할 타임라인 항목을 선택하세요.');
    itemClipboard = snapshot;
    updateTools();
    say(selectedIds.size + '개 항목을 복사했습니다.');
  }
  function pasteSelected() {
    if (!itemClipboard) return say('먼저 타임라인 항목을 복사하세요.');
    commit(() => {
      const { ids, end, shortened } = CutTimeline.pasteItems(project, itemClipboard, at);
      if (!ids.length) {
        const transitionsOnly = itemClipboard.entries.every(({ item }) => item.type === 'transition');
        return say(
          transitionsOnly
            ? '전환을 붙일 빈 컷 경계가 없습니다.'
            : '항목이 들어갈 구간으로 재생 헤드를 옮겨 주세요.',
        );
      }
      selectedIds = new Set(ids);
      anchorId = ids[0];
      activate(anchorId);
      at = end;
      const skipped = itemClipboard.shots.length + itemClipboard.entries.length - ids.length;
      let message = ids.length + '개 항목을 붙여넣었습니다.';
      if (shortened) message += ' ' + shortened + '개 효과의 길이를 프로젝트 끝에 맞췄습니다.';
      if (skipped) message += ' 배치할 공간이나 컷 경계가 없는 ' + skipped + '개는 건너뛰었습니다.';
      say(message);
    });
  }
  function copyStyle() {
    const style = CutTimeline.copyStyle(
      activeEffect() || project.effects.find((e) => selectedIds.has(e.id)),
    );
    if (!style) return say('복사할 효과나 자막을 선택하세요.');
    styleClipboard = style;
    updateTools();
    say('스타일을 복사했습니다.');
  }
  function pasteStyle() {
    if (!styleClipboard) return;
    commit(() => {
      const n = CutTimeline.applyStyle(project, selectedIds, styleClipboard);
      CutTimeline.reconcileTransitions(project);
      if (activeEffect()) loadEffect(activeEffect());
      say(
        n
          ? n + '개 항목에 스타일을 적용했습니다.'
          : '같은 유형의 효과를 선택하세요. 같은 스타일이면 그대로 유지됩니다.',
      );
    });
  }
  function addMarker() {
    if (busy || exporting || !duration()) return;
    if (project.markers.some((m) => Math.abs(m.time - at) < 0.01)) return;
    remember();
    const m = { id: uid(), time: rounded(at), label: '비트 마커 ' + (project.markers.length + 1) };
    project.markers.push(m);
    only(m.id);
    activate(m.id);
    drawTracks();
    drawFx();
    updateTools();
    $('undo').disabled = false;
    $('redo').disabled = true;
    save();
  }
  function newDraft(type) {
    const d = defaults();
    if (type !== 'crt') d.intensity = 1;
    if (type === 'motion') {
      d.text = project.name;
      d.x = 0.1;
      d.y = 0.78;
    }
    if (type === 'caption') {
      const style = TrailerKit.captions[preset];
      d.text = style?.text ?? '여기에 자막을 입력하세요';
      d.color = style?.color ?? '#ffffff';
      if (style) {
        d.x = style.x;
        d.y = style.y;
      }
    }
    d.assetId =
      project.media.find((m) => assets.get(m.id)?.width && m.id !== activeClip()?.assetId)?.id ||
      project.media.find((m) => assets.get(m.id)?.width)?.id ||
      '';
    return d;
  }
  function drawHome() {
    const trailer = workflow() === 'trailer';
    if (!project.clips.length) {
      $('workHome').innerHTML =
        '<button class="home-action featured" id="homeImport"><strong>편집할 영상 가져오기</strong><small>선택한 순서대로 타임라인에 추가합니다</small></button>';
      return;
    }
    const add = (id, title, detail, extra = '') =>
      '<button class="home-action ' +
      extra +
      '" id="' +
      id +
      '"><strong>' +
      title +
      '</strong><small>' +
      detail +
      '</small></button>';
    const arranged = project.effects.some((e) => e.trailerCue && e.type === 'caption');
    const features = project.effects
      .filter((e) => e.type === 'caption' && e.preset === 'feature-strip')
      .sort((a, b) => a.start - b.start);
    const styles = Object.entries(TrailerKit.captions)
      .map(
        ([key, style]) =>
          '<button class="caption-choice" data-new-caption="' +
          key +
          '"><span class="trailer-sample ' +
          key +
          '" aria-hidden="true">' +
          style.sample +
          '</span><span><strong>' +
          style.label +
          '</strong><small>' +
          style.usage +
          '</small></span><b>＋</b></button>',
      )
      .join('');
    $('workHome').innerHTML = trailer
      ? add(
          'arrangeTrailer',
          arranged ? '트레일러 구성 편집' : '트레일러 기본 구성',
          arranged
            ? '챕터 문구·하단 특징·엔딩 타이틀 편집'
            : '행동 문구 · 하단 설명 4개 · 엔딩 타이틀 배치',
          'featured',
        ) +
        (features.length
          ? '<details class="story-cues"><summary>하단 설명 문구 · ' +
            features.length +
            '개</summary>' +
            features
              .map(
                (e) =>
                  '<button data-story-cue="' +
                  escape(e.id) +
                  '"><time>' +
                  time(e.start) +
                  '</time><span>' +
                  escape(e.text) +
                  '</span></button>',
              )
              .join('') +
            '</details>'
          : '') +
        (arranged && features.length < 4
          ? '<button class="sub-btn full" id="fillFeatures">하단 설명 4개 채우기</button>'
          : '') +
        '<h3>트레일러 자막 추가</h3><div class="caption-choices">' +
        styles +
        '</div>' +
        '<div class="home-bottom"><button id="homeCuts">CRT 전환</button><button id="homeFx">화면 효과</button></div>'
      : add('homeCaption', '자막 추가', '재생 헤드에서 문구 입력', 'featured') +
        add('homeVoice', '내레이션 녹음', '영상을 보며 마이크 녹음') +
        '<label class="duck-setting"><input type="checkbox" id="duckMusic" ' +
        (project.duckMusic !== false ? 'checked' : '') +
        '>내레이션 중 배경음악 낮추기</label>' +
        '<div class="home-bottom"><button id="homeSrt">SRT·VTT 가져오기</button><button id="homeSaveSrt">SRT 저장</button></div>' +
        '<div class="home-bottom"><button id="homeCuts">컷 전환</button><button id="homeFx">화면 효과</button></div>';
    for (const b of $('workHome').querySelectorAll('button')) {
      if (b.id === 'homeVoice') continue;
      b.disabled = b.id === 'homeCuts' ? project.clips.length < 2 : !project.clips.length;
    }
  }
  function home() {
    inspector = 'home';
    if (category === 'transition') {
      category = 'caption';
      preset = 'basic';
      draft = newDraft(category);
    }
    drawUI();
  }
  function addCaption(key, from = at) {
    const total = videoDuration();
    if (!total || busy || exporting) return say('먼저 타임라인에 영상을 추가하세요.');
    const start = from >= total - 0.04 ? Math.max(0, total - 2) : Math.max(0, from);
    const e = TrailerKit.caption(
      key,
      start,
      Math.min(total, start + (TrailerKit.captions[key]?.seconds ?? 2.4)),
    );
    commit(() => {
      project.effects.push(e);
      only(e.id);
      loadEffect(e);
      at = start + Math.min(0.6, (e.end - e.start) * 0.4);
    });
    revealInspector();
    const text = $('params').querySelector('textarea');
    text?.focus({ preventScroll: true });
    text?.select();
  }
  function changeWorkflow(mode) {
    if (workflow() === mode) {
      home();
      return;
    }
    if (!['trailer', 'youtube', 'shorts'].includes(mode)) return;
    commit(() => {
      project.workflow = mode;
      project.aspect = mode === 'shorts' ? 'portrait' : 'landscape';
      only(null);
      inspector = 'home';
      category = 'caption';
      preset = mode === 'trailer' ? 'chapter-impact' : 'basic';
      draft = newDraft(category);
    });
  }
  function nearestCut() {
    const cuts = positions().slice(1);
    if (!cuts.length)
      return say('전환은 두 클립 사이에 넣습니다. 재생 헤드를 옮긴 뒤 컷 나누기를 누르세요.');
    openCut(cuts.reduce((a, b) => (Math.abs(a.start - at) <= Math.abs(b.start - at) ? a : b)).clip.id);
  }
  function clearCut() {
    const row = targetCut(),
      e = row && project.effects.find((x) => x.type === 'transition' && x.targetClipId === row.clip.id);
    if (!row || !e) return;
    commit(() => {
      project.effects = project.effects.filter((x) => x.id !== e.id);
      only(null);
    });
    openCut(row.clip.id);
    say('이 경계는 바로 컷으로 재생됩니다.');
  }
  function targetCut(rows = positions()) {
    const cuts = rows.slice(1);
    const explicit = cuts.find((r) => r.clip.id === draft.targetClipId);
    if (explicit || !cuts.length) return explicit;
    const within = cuts.filter((r) => r.start >= region.start - 0.006 && r.start <= region.end + 0.006);
    const point = within.length ? region.end : at;
    return (within.length ? within : cuts).reduce((a, b) =>
      Math.abs(a.start - point) <= Math.abs(b.start - point) ? a : b,
    );
  }
  function openCut(id) {
    if (busy || exporting) return;
    const rows = positions(),
      i = rows.findIndex((r) => r.clip.id === id);
    if (i < 1) return;
    const e = project.effects.find((x) => x.type === 'transition' && x.targetClipId === id);
    only(e?.id);
    inspector = 'cut';
    allTransitions = false;
    category = 'transition';
    if (e) loadEffect(e);
    else {
      preset = presets.transition[0][0];
      draft = newDraft(category);
      draft.targetClipId = id;
      region = CutTimeline.transitionWindow(
        preset,
        rows[i].start,
        rows[i - 1].clip.duration,
        rows[i].clip.duration,
        draft.transitionDuration,
      );
    }
    seek(rows[i].start);
    drawUI();
    document.querySelector('.fx-body').scrollTop = 0;
    revealInspector();
  }
  function chooseCategory(type, fresh = false) {
    inspector = type === 'transition' ? 'cut' : 'effect';
    if (!fresh && activeEffect()?.type === type) return;
    only(null);
    category = type;
    preset =
      type === 'caption' ? (workflow() === 'trailer' ? 'chapter-impact' : 'basic') : presets[type][0][0];
    draft = newDraft(type);
    const cut = type === 'transition' && targetCut();
    if (cut) return openCut(cut.clip.id);
    drawFx();
    drawTracks();
    updateTools();
  }
  function choosePreset(key) {
    if (category === 'motion' && preset !== key) {
      draft.x = key === 'lowerthird' ? 0.1 : 0.5;
      draft.y = key === 'lowerthird' ? 0.78 : 0.5;
      if (key === 'target') draft.text = '';
      else if (!draft.text) draft.text = project.name;
    }
    if (category === 'caption' && key === 'highlight' && draft.color === '#ffffff')
      draft.color = '#c9f787';
    if (category === 'split' && preset !== key && key === 'pip') draft.ratio = 0.34;
    if (category === 'caption' && preset !== key && TrailerKit.captions[key]) {
      draft.color = TrailerKit.captions[key].color;
      draft.y = TrailerKit.captions[key].y;
      draft.x = TrailerKit.captions[key].x;
    }
    preset = key;
    liveField = null;
    drawFx();
    applyEffect();
    if (category === 'transition' && activeEffect()) {
      drawFx();
      audition();
    }
  }
  function drawFx() {
    const body = document.querySelector('.fx-body'),
      home = inspector === 'home',
      isCut = inspector === 'cut';
    $('workHome').hidden = !home;
    body.hidden = home;
    $('inspectorBack').hidden = home;
    $('inspectorTitle').textContent = home
      ? workflow() === 'trailer'
        ? '트레일러 도구'
        : '유튜브 도구'
      : isCut
        ? '컷 전환'
        : '자막과 효과';
    if (inspector === 'scene' && activeEffect()?.type === 'scene') {
      body.hidden = true;
      $('workHome').hidden = false;
      $('inspectorTitle').textContent = activeEffect().scene.name;
      CutSceneEditor.inspector($('workHome'),activeEffect().id);
      return;
    }
    if (home) {
      drawHome();
      return;
    }
    $('fxTabs').hidden = isCut;
    $('fxTabs').innerHTML = Object.entries(types)
      .filter(([k]) => k !== 'transition')
      .sort(([a], [b]) => (a === 'caption' ? -1 : b === 'caption' ? 1 : 0))
      .map(
        ([k, name]) =>
          '<button class="fx-tab ' +
          (k === category ? 'active' : '') +
          '" data-type="' +
          k +
          '" aria-pressed="' +
          (k === category) +
          '">' +
          name +
          '</button>',
      )
      .join('');
    body.classList.toggle('cut-mode', isCut);
    $('cutContext').hidden = !isCut;
    $('timeDetails').hidden = isCut;
    const auditionLabel = isCut ? '컷 앞뒤 재생' : '구간 재생';
    $('audition').lastChild.textContent = auditionLabel;
    $('audition').setAttribute('aria-label', auditionLabel);
    const all = presets[category],
      active = activeEffect();
    let choices = all;
    if (category === 'caption') {
      const trailerStyles = all.filter(([key]) => TrailerKit.captions[key]);
      const generalStyles = all.filter(([key]) => !TrailerKit.captions[key]);
      choices =
        workflow() === 'trailer'
          ? [...trailerStyles, ...generalStyles.filter(([key]) => key === active?.preset)]
          : [...generalStyles, ...trailerStyles];
    }
    if (isCut) {
      const rows = positions(),
        row = targetCut(rows),
        i = rows.indexOf(row);
      if (i < 1) {
        inspector = 'home';
        drawFx();
        return;
      }
      $('cutContext').textContent =
        time(row.start) +
        '  ·  ' +
        metadata(rows[i - 1].clip.assetId).name +
        ' → ' +
        metadata(row.clip.assetId).name;
      const keys =
        workflow() === 'trailer'
          ? ['crt-sync-break', 'crt-glitch', 'crt-power', 'crt-roll', 'fade-black']
          : ['dissolve', 'fade-black', 'wipe', 'zoom-through'];
      if (active && !keys.includes(active.preset)) keys.push(active.preset);
      choices = allTransitions ? all : keys.map((k) => all.find(([key]) => key === k));
    }
    $('presetHeading').textContent = isCut ? '이 컷에 사용할 전환' : types[category] + ' 스타일';
    $('presetCount').textContent = choices.length;
    $('presetList').classList.toggle('cut-presets', isCut);
    $('presetList').innerHTML =
      (isCut
        ? '<button class="no-cut ' +
          (!active ? 'chosen' : '') +
          '" id="clearCut" aria-pressed="' +
          !active +
          '">없음 · 바로 컷</button>'
        : '') +
      choices
        .map(([key, name]) => {
          const chosen = isCut ? active?.preset === key : key === preset;
          return (
            '<button class="preset ' +
            (chosen ? 'chosen' : '') +
            '" data-preset="' +
            key +
            '" aria-pressed="' +
            chosen +
            '" ' +
            (isCut ? 'draggable="true"' : '') +
            '><span class="art ' +
            key +
            '">' +
            (artLabels[key] ? '<b>' + artLabels[key] + '</b>' : '') +
            '</span><strong>' +
            name +
            (isCut ? '<small class="cut-usage">' + cutUsage[key] + '</small>' : '') +
            '</strong></button>'
          );
        })
        .join('') +
      (isCut
        ? '<button class="more-presets" id="moreCuts">' +
          (allTransitions ? '추천만 보기' : '모든 전환 보기') +
          '</button>'
        : '');
    const field = (label, key, value, extra = '') =>
      '<label class="form-label">' +
      label +
      '<input data-field="' +
      key +
      '" value="' +
      escape(value) +
      '" ' +
      extra +
      '></label>';
    const slider = (label, key, value, min = 0, max = 1) =>
      '<div class="inline-row strength-row"><span>' +
      label +
      '</span><output id="out-' +
      key +
      '">' +
      Math.round(value * 100) +
      '%</output></div><input aria-label="' +
      label +
      '" class="wide-range" data-field="' +
      key +
      '" type="range" min="' +
      min +
      '" max="' +
      max +
      '" step=".01" value="' +
      value +
      '">';
    let html = '';
    if (category === 'crt') html = slider('효과 강도', 'intensity', draft.intensity);
    if (isCut && active) {
      html =
        '<label class="cut-duration"><span>전환 길이 <output id="secondsOut">' +
        fmt(draft.transitionDuration) +
        '초</output></span>' +
        '<input type="range" aria-label="전환 길이" data-field="transitionDuration" min=".05" max="' +
        Math.max(2, draft.transitionDuration) +
        '" step=".05" value="' +
        draft.transitionDuration +
        '"></label>' +
        '<details><summary>세부 설정</summary>' +
        field(
          '정확한 길이 (초)',
          'transitionDuration',
          draft.transitionDuration,
          'type="number" min=".01" step=".01"',
        ) +
        (CutTimeline.transitionPresets[preset]?.blend
          ? ''
          : slider('전환 강도', 'intensity', draft.intensity)) +
        (preset === 'crt-sync-break' ? slider('지지직 음량', 'staticVolume', draft.staticVolume ?? 0.8) : '') +
        '<output id="cutSpan"></output></details>';
    }
    if (category === 'split') {
      html =
        '<label class="form-label">함께 표시할 영상<select data-field="assetId">' +
        project.media
          .filter((m) => assets.get(m.id)?.width)
          .map(
            (m) =>
              '<option value="' +
              escape(m.id) +
              '" ' +
              (m.id === draft.assetId ? 'selected' : '') +
              '>' +
              escape(m.name) +
              '</option>',
          )
          .join('') +
        '</select></label>' +
        field(
          '보조 영상 시작 (초)',
          'sourceStart',
          draft.sourceStart || 0,
          'type="number" min="0" step=".1"',
        );
      if (preset !== 'pip') html += slider('분할 위치', 'ratio', draft.ratio, 0.15, 0.85);
      const axis = preset === 'horizontal' ? 'Y' : 'X';
      html +=
        '<details><summary>화면 구도</summary>' +
        slider('기본 영상 중심', 'focus' + axis, draft['focus' + axis]) +
        slider('보조 영상 중심', 'secondaryFocus' + axis, draft['secondaryFocus' + axis]) +
        '</details>';
    }
    if (category === 'motion' || category === 'caption') {
      html +=
        '<label class="form-label">' +
        (preset === 'target'
          ? '표시할 문구 (선택)'
          : preset === 'end-lockup'
            ? '게임명 · 다음 줄에 보조 문구 (선택)'
            : '표시할 문구') +
        '<textarea data-field="text" rows="2">' +
        escape(draft.text) +
        '</textarea></label>';
      html +=
        '<details class="caption-appearance"><summary>색상과 위치</summary><div class="field-pair">' +
        field(
          category === 'caption' && preset !== 'highlight' ? '글자색' : '강조색',
          'color',
          draft.color,
          'type="color"',
        ) +
        field(
          '세로 위치 (%)',
          'y',
          Math.round(draft.y * 100),
          'type="number" min="0" max="100" data-percent="1"',
        ) +
        '</div></details>';
      if (category === 'motion') html += slider('가로 위치', 'x', draft.x);
      if (preset === 'highlight')
        html += field(
          '어절 시작 시각 (선택 · 쉼표로 구분한 초)',
          'times',
          (draft.wordTimes || []).join(', '),
          'type="text" placeholder="0, 0.4, 0.8"',
        );
      if (category === 'caption')
        html +=
          '<div class="inline-row caption-io"><button class="sub-btn" id="nextCaption">다음 자막 ＋</button><button class="sub-btn" id="importSrt">자막 가져오기</button><button class="sub-btn" id="exportSrt">SRT 저장</button></div>';
    }
    $('params').innerHTML = html;
    body.insertBefore(
      $('params'),
      isCut || category === 'caption' ? body.querySelector('.preset-heading') : $('timeDetails'),
    );
    $('liveFx').textContent = isCut
      ? active
        ? '이 경계에 적용됨'
        : '선택하면 앞뒤 장면을 재생합니다'
      : selectedEffect
        ? '실시간 적용'
        : '선택한 구간에 적용';
    $('audition').disabled = isCut && !active;
    $('cancelEdit').hidden = !selectedEffect || isCut;
    updateRangeUI();
  }
  function updateDraft(ev) {
    const el = ev.target,
      key = el.dataset.field;
    if (!key) return;
    if (el.type === 'range' || el.type === 'number') {
      if (!Number.isFinite(el.valueAsNumber) || el.validity.rangeUnderflow || el.validity.rangeOverflow)
        return;
      draft[key] = el.dataset.percent ? clamp(el.valueAsNumber / 100, 0, 1) : el.valueAsNumber;
    } else draft[key] = el.value;
    if (
      key === 'text' &&
      category === 'caption' &&
      preset === 'highlight' &&
      draft.wordTimes?.length &&
      draft.wordTimes.length !== el.value.trim().split(/\s+/u).filter(Boolean).length
    ) {
      draft.wordTimes = [];
      delete draft.times;
      const timesInput = $('params').querySelector('[data-field="times"]');
      if (timesInput) timesInput.value = '';
    }
    const output = $('out-' + key);
    if (output) output.textContent = Math.round(draft[key] * 100) + '%';
    if (key === 'transitionDuration' && $('secondsOut')) {
      $('secondsOut').textContent = fmt(draft[key]) + '초';
      for (const peer of $('params').querySelectorAll('[data-field="transitionDuration"]'))
        if (peer !== el) {
          if (peer.type === 'range') peer.max = Math.max(2, draft[key]);
          peer.value = draft[key];
        }
    }
    applyEffect(el);
  }
  function preparedEffect() {
    if (!project.clips.length || (category !== 'transition' && !readRange())) return;
    const e = {
      ...structuredClone(draft),
      id: selectedEffect || uid(),
      type: category,
      preset,
      start: region.start,
      end: region.end,
    };
    if (category === 'split') {
      const a = assets.get(e.assetId);
      if (!a) {
        say('함께 표시할 영상을 먼저 가져와 주세요.');
        return;
      }
      if (e.sourceStart < 0 || e.sourceStart >= a.duration - 0.01) {
        say('보조 영상의 시작을 원본 길이 안에서 지정해 주세요.');
        return;
      }
      e.end = Math.min(e.end, e.start + a.duration - e.sourceStart);
      if (e.end - e.start < 0.01) {
        say('보조 영상 길이가 부족합니다.');
        return;
      }
    }
    if (category === 'transition') {
      const rows = positions(),
        row = targetCut(rows);
      if (!row) {
        say('두 클립 사이에 적용할 수 있습니다. 영상을 더하거나 S로 컷을 나누세요.');
        return;
      }
      e.targetClipId = row.clip.id;
      e.transitionDuration = Math.max(0.01, finite(e.transitionDuration, 0.55));
      const i = rows.indexOf(row);
      Object.assign(
        e,
        CutTimeline.transitionWindow(
          preset,
          row.start,
          rows[i - 1].clip.duration,
          row.clip.duration,
          e.transitionDuration,
        ),
      );
    }
    if (category === 'caption' && preset === 'highlight') {
      const raw = e.times ?? (e.wordTimes || []).join(',');
      const numbers = raw.trim() ? raw.split(',').map((n) => (n.trim() ? Number(n) : NaN)) : [];
      if (
        numbers.length &&
        (numbers.length !== e.text.trim().split(/\s+/u).length ||
          numbers.some(
            (n, i) => !Number.isFinite(n) || n < 0 || n >= e.end - e.start || (i && n <= numbers[i - 1]),
          ))
      ) {
        say('어절마다 시작 시각을 입력하거나, 시각을 비워 균등 강조를 사용하세요.');
        return;
      }
      e.wordTimes = numbers;
      delete e.times;
    }
    return e;
  }
  function equivalentEffect(x, e) {
    return (
      x.id === e.id ||
      (e.type === 'transition' && x.type === e.type && x.targetClipId === e.targetClipId) ||
      (x.type === e.type &&
        Math.abs(x.start - e.start) < 0.011 &&
        Math.abs(x.end - e.end) < 0.011 &&
        x.preset === e.preset)
    );
  }
  function audition() {
    if (!duration()) return;
    if (category === 'transition' && !activeEffect())
      return say('미리 볼 전환 프리셋을 먼저 선택하세요.');
    if (category !== 'transition' && !readRange()) return;
    stop();
    auditionRange =
      category === 'transition'
        ? { start: Math.max(0, region.start - 0.25), end: Math.min(videoDuration(), region.end + 0.25) }
        : { ...region };
    at = auditionRange.start;
    playCursor();
    paint();
    togglePlay();
  }
  function applyEffect(field = null) {
    if (busy || exporting) return;
    const e = preparedEffect();
    if (!e) {
      $('liveFx').textContent = '구간과 입력값을 확인하세요';
      return;
    }
    $('liveFx').textContent = '● 실시간 적용 중';
    const previousSelection = selectedEffect;
    const existing =
      project.effects.find((x) => x.id === e.id) || project.effects.find((x) => equivalentEffect(x, e));
    if (existing) e.id = existing.id;
    const reflowCuts =
      e.type === 'transition' &&
      (!existing ||
        e.targetClipId !== existing.targetClipId ||
        e.preset !== existing.preset ||
        e.transitionDuration !== existing.transitionDuration);
    if (e.type === 'transition' && !reflowCuts) {
      e.start = existing.start;
      e.end = existing.end;
    }
    if (existing && previousSelection === existing.id && JSON.stringify(existing) === JSON.stringify(e))
      return;
    if (!field || liveField !== field) remember();
    liveField = field;
    if (existing) project.effects[project.effects.indexOf(existing)] = e;
    else project.effects.push(e);
    if (reflowCuts) {
      project.effects = project.effects.filter(
        (x) => x.id === e.id || x.type !== 'transition' || x.targetClipId !== e.targetClipId,
      );
      CutTimeline.reconcileTransitions(project);
    }
    selectedIds = new Set([e.id]);
    selectedEffect = anchorId = e.id;
    selectedAudio = selectedMarker = null;
    draft = { ...defaults(), ...structuredClone(e) };
    region = { start: e.start, end: e.end };
    if (!playing && (at < e.start + 0.01 || at >= e.end - 0.01)) at = (e.start + e.end) / 2;
    $('cancelEdit').hidden = category === 'transition';
    $('undo').disabled = false;
    $('redo').disabled = true;
    if (previousSelection !== e.id) drawMedia();
    if (
      reflowCuts ||
      !existing ||
      previousSelection !== e.id ||
      existing.start !== e.start ||
      existing.end !== e.end ||
      existing.text !== e.text ||
      existing.preset !== e.preset
    )
      drawTracks();
    else {
      playCursor();
      updateRangeUI();
    }
    updateTools();
    paint();
    save();
  }
  function updateTools() {
    $('copyItems').disabled = !selectedIds.size;
    $('pasteItems').disabled = !itemClipboard;
    const hasEffects = project.effects.some((e) => selectedIds.has(e.id));
    $('copyStyle').disabled = !hasEffects;
    $('pasteStyle').disabled =
      !styleClipboard ||
      !project.effects.some((e) => selectedIds.has(e.id) && e.type === styleClipboard.type);
    $('duplicate').disabled = $('delete').disabled = !selectedIds.size;
    $('rangeDelete').disabled = region.end <= region.start || region.start >= videoDuration();
    $('trimLeft').disabled = $('trimRight').disabled = !project.clips.length;
    const i = project.clips.indexOf(activeClip());
    $('moveLeft').disabled = !selectedIds.has(selectedClip) || i < 1;
    $('moveRight').disabled = !selectedIds.has(selectedClip) || i < 0 || i >= project.clips.length - 1;
    $('addMarker').disabled = !duration();
    $('snap').setAttribute('aria-pressed', String(snap));
  }
  function drawUI() {
    if (inspector === 'cut' && category !== 'transition') inspector = 'home';
    drawMedia();
    drawTracks();
    drawFx();
    $('projectName').textContent = project.name;
    $('aspect').value = project.aspect;
    $('undo').disabled = !history.length;
    $('redo').disabled = !future.length;
    const hasPicture = !!project.clips.length || project.effects.some(e => e.type === 'scene');
    $('emptyPreview').hidden = hasPicture;
    $('play').disabled = !duration() || busy;
    $('exportBtn').disabled = !hasPicture || busy;
    $('cut').disabled = !project.clips.length;
    $('addCaption').disabled = !project.clips.length;
    $('joinTool').disabled = project.clips.length < 2;
    $('safeGuides').hidden = !showGuides || !project.clips.length;
    $('toggleGuides').disabled = !project.clips.length;
    updateGuides();
    $('toggleGuides').setAttribute('aria-pressed', String(showGuides));
    for (const b of document.querySelectorAll('[data-workflow]'))
      b.setAttribute('aria-pressed', String(b.dataset.workflow === workflow()));
    updateTools();
    paint();
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob),
      a = document.createElement('a');
    a.href = url;
    a.download = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function subtitleSeconds(s) {
    const parts = s.replace(',', '.').split(':').map(Number);
    return parts.reduce((acc, n) => acc * 60 + n, 0);
  }
  function subtitleStamp(t) {
    let ms = Math.round(t * 1000);
    return (
      [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
        .map((x) => String(x).padStart(2, '0'))
        .join(':') +
      ',' +
      String(ms % 1000).padStart(3, '0')
    );
  }
  async function subtitleFile(file) {
    if (!file) return;
    if (!duration()) {
      say('자막을 올릴 영상을 먼저 추가하세요.');
      return;
    }
    try {
      const bytes = await file.arrayBuffer();
      let content;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        content = new TextDecoder('euc-kr').decode(bytes);
      }
      const items = [];
      for (const block of content
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .split(/\n[ \t]*\n/)) {
        const lines = block.split('\n'),
          i = lines.findIndex((l) => l.includes('-->'));
        if (i < 0) continue;
        const m = lines[i].match(
          /^\s*((?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3})/,
        );
        if (!m) continue;
        const start = clamp(subtitleSeconds(m[1]), 0, duration()),
          end = clamp(subtitleSeconds(m[2]), 0, duration()),
          text = lines
            .slice(i + 1)
            .join('\n')
            .replace(/<[^>]*>/g, '')
            .trim();
        if (text && end > start)
          items.push({ ...defaults(), id: uid(), type: 'caption', preset: 'basic', text, start, end });
      }
      if (!items.length) {
        say('영상 길이 안에 표시할 SRT 또는 WebVTT 자막이 없습니다.');
        return;
      }
      commit(() => {
        project.effects.push(...items);
      });
      editEffect(items[0]);
      say(items.length + '개 자막을 가져왔습니다.');
    } catch (e) {
      say('자막 가져오기 오류 · ' + errorText(e));
    }
  }
  function saveSubtitles() {
    const items = project.effects.filter((e) => e.type === 'caption').sort((a, b) => a.start - b.start);
    if (!items.length) {
      say('저장할 자막이 없습니다.');
      return;
    }
    download(
      new Blob(
        [
          '\uFEFF' +
            items
              .map(
                (e, i) =>
                  i +
                  1 +
                  '\r\n' +
                  subtitleStamp(e.start) +
                  ' --> ' +
                  subtitleStamp(e.end) +
                  '\r\n' +
                  e.text.replace(/\r?\n/g, '\r\n') +
                  '\r\n',
              )
              .join('\r\n'),
        ],
        { type: 'text/plain;charset=utf-8' },
      ),
      project.name + '.srt',
    );
  }
  function chooseSubtitle() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.srt,.vtt';
    input.onchange = () => subtitleFile(input.files[0]);
    input.click();
  }
  function showDialog(title, body, actions, onSubmit) {
    const d = $('dialog');
    if (d.open) d.close();
    $('dialogTitle').textContent = title;
    $('dialogBody').innerHTML = body;
    $('dialogActions').innerHTML = actions;
    dialogHandler = onSubmit;
    d.showModal();
  }
  const button = (label, primary = false) =>
    '<button type="submit" class="' + (primary ? 'primary' : 'sub-btn') + '">' + label + '</button>';
  function rename() {
    showDialog(
      '프로젝트 이름',
      '<label class="form-label">이름<input id="nameInput" maxlength="80" value="' +
        escape(project.name) +
        '" required autofocus></label>',
      button('이름 저장', true),
      () => {
        const value = $('nameInput').value.trim();
        if (!value) return;
        commit(() => {
          project.name = value;
        });
        $('dialog').close();
      },
    );
  }
  function confirmReplace() {
    showDialog(
      '새 프로젝트 만들기',
      '<p class="modal-note">현재 작업을 바꿉니다. 다시 편집하려면 프로젝트 메뉴에서 파일로 저장해 두세요.</p>',
      button('새로 만들기', true),
      async () => {
        $('dialog').close();
        stop();
        busy = true;
        try {
          const next = { ...blankProject(), workflow: workflow(), aspect: project.aspect };
          const keep = new Set(next.media.map((m) => m.id));
          const unused = [...assets.keys()].filter((id) => !keep.has(id));
          if (db) {
            await new Promise((resolve, reject) => {
              const tx = db.transaction(['project', 'media'], 'readwrite');
              tx.objectStore('project').put(next, 'active');
              tx.objectStore('media').clear();
              tx.oncomplete = resolve;
              tx.onerror = tx.onabort = () => reject(tx.error);
            });
          }
          project = next;
          activateProjectFonts([]);
          CutSceneModels.prune(() => false);
          itemClipboard = styleClipboard = null;
          history = [];
          future = [];
          persistError = false;
          for (const id of unused) {
            MediaIO.dispose(assets.get(id));
            assets.delete(id);
          }
          initializeSelection(false);
          setStatus(db ? '로컬 저장됨' : '이번 세션만 저장');
        } catch (e) {
          say(errorText(e));
        } finally {
          busy = false;
          drawUI();
        }
      },
    );
  }
  let exportAbort = null,
    completedExport = null;
  function exportDialog() {
    if (!duration() || exporting) return;
    stop();
    completedExport = null;
    showDialog(
      'MP4 내보내기',
      '<label class="form-label">파일 이름<input id="exportName" value="' +
        escape(project.name) +
        '" maxlength="100" required></label><div class="field-pair"><label>해상도<select class="modal-input" id="exportSize"><option value="720">HD · 720p</option><option value="1080" selected>Full HD · 1080p</option><option value="540">540p</option></select></label><label>프레임 속도<select class="modal-input" id="exportFps"><option>24</option><option selected>30</option><option>60</option></select></label></div><p class="modal-note export-meta" id="exportMeta"></p><div id="progressArea" hidden><progress id="progress" max="1" value="0"></progress><p id="progressLabel" class="modal-note" role="status"></p></div>',
      button('MP4 저장', true),
      beginExport,
    );
    const update = () => {
      $('exportMeta').textContent =
        dimensions(+$('exportSize').value).join(' × ') + '  ·  H.264 / AAC  ·  ' + fmt(duration()) + '초';
    };
    $('exportSize').onchange = update;
    update();
  }
  async function beginExport() {
    if (completedExport) {
      download(completedExport.blob, completedExport.name);
      return;
    }
    if (exporting) {
      exportAbort?.abort();
      return;
    }
    const name = ($('exportName').value.trim() || project.name).replace(/\.mp4$/i, '') + '.mp4',
      size = +$('exportSize').value,
      fps = +$('exportFps').value;
    exporting = true;
    stop();
    exportAbort = new AbortController();
    const controller = exportAbort,
      snapshot = structuredClone(project),
      [width, height] = dimensions(size);
    for (const id of ['exportName', 'exportSize', 'exportFps']) $(id).disabled = true;
    $('progressArea').hidden = false;
    $('dialogActions').innerHTML = button('내보내기 취소');
    $('progressLabel').textContent = '영상 준비 중…';
    $('progress').value = 0;
    try {
      await document.fonts.ready;
      const blob = await MediaIO.exportMP4({
        width,
        height,
        fps,
        duration: duration(),
        clips: audioClips(),
        signal: controller.signal,
        render: (t, canvas) => StudioRender.draw(canvas, snapshot, t, assets, MediaIO.frame),
        onProgress: (p) => {
          $('progress').value = p;
          $('progressLabel').textContent = Math.round(p * 100) + '% · 영상과 소리 저장 중';
        },
      });
      completedExport = { blob, name };
      download(blob, name);
      $('progress').value = 1;
      $('progressLabel').textContent = '완료 · ' + (blob.size / 1048576).toFixed(1) + ' MB';
      $('dialogActions').innerHTML =
        '<button type="button" class="sub-btn" id="finishExport">닫기</button>' +
        button('다시 다운로드', true);
      $('finishExport').onclick = () => $('dialog').close();
      say('MP4 파일을 생성했습니다.');
    } catch (err) {
      $('progressLabel').textContent = controller.signal.aborted
        ? '내보내기를 취소했습니다.'
        : '내보내기 오류 · ' + errorText(err);
      $('dialogActions').innerHTML = button('다시 내보내기', true);
      for (const id of ['exportName', 'exportSize', 'exportFps']) $(id).disabled = false;
    } finally {
      exporting = false;
      exportAbort = null;
    }
  }
  async function sourceFilmstrip(asset) {
    const strip = document.createElement('canvas');
    strip.width = 896;
    strip.height = 63;
    const ctx = strip.getContext('2d');
    for (let n = 0; n < 8; n++) {
      const t = Math.min(asset.duration - 0.001, (asset.duration * n) / 7);
      const frame = await MediaIO.frame(asset, Math.max(0, t));
      const factor = Math.max(112 / frame.width, 63 / frame.height),
        w = 112 / factor,
        h = 63 / factor;
      ctx.drawImage(frame, (frame.width - w) / 2, (frame.height - h) / 2, w, h, n * 112, 0, 112, 63);
    }
    asset.filmstrip = strip.toDataURL('image/jpeg', 0.7);
    if (!busy) drawTracks();
  }
  async function loadMedia(m, file) {
    if (assets.has(m.id)) return;
    const a = await readSource(m, file);
    assets.set(m.id, a);
    if (a.width && !m.demo) setTimeout(() => sourceFilmstrip(a).catch(() => {}), 80);
  }
  async function readSource(m, file) {
    let blob = file;
    if (m.demo) {
      throw new Error('이 프로젝트에서 사용한 내장 예제는 배포판에 없습니다. 원본을 포함한 프로젝트를 여세요.');
    }
    if (!blob) throw new Error(m.name + ' 원본을 열 수 없습니다.');
    const a = await MediaIO.load(blob);
    if (!a.width && !a.hasAudio) {
      MediaIO.dispose?.(a);
      throw new Error('재생할 영상 또는 오디오가 없습니다.');
    }
    originals.set(a, blob);
    return a;
  }
  function initializeSelection(sample) {
    only(project.clips[0]?.id ?? project.audio[0]?.id);
    inspector = 'home';
    category = 'caption';
    preset = workflow() === 'trailer' ? 'chapter-impact' : 'basic';
    selectedClip = project.clips[0]?.id ?? null;
    selectedEffect = null;
    selectedAudio = !selectedClip ? project.audio[0]?.id : null;
    selectedAsset = project.media[0]?.id ?? null;
    region = { start: 0, end: project.clips[0]?.duration || 0 };
    at = sample
      ? Math.min(
          (project.effects.find((e) => e.preset === 'feature-strip')?.start ?? 0) + 0.6,
          duration(),
        )
      : 0;
    draft = newDraft(category);
    draft.intensity = 0.65;
    zoom = 1;
    $('zoomRange').value = 1;
    reconcile();
  }
  async function importFiles(files, placement = null) {
    if (busy || exporting || !files.length) return;
    stop();
    busy = true;
    const originalLabel = $('importBtn').innerHTML;
    $('importBtn').disabled = true;
    $('importBtn').textContent = '미디어 읽는 중…';
    const added = [],
      errors = [];
    try {
      for (const file of files) {
        const m = { id: uid(), name: file.name };
        try {
          await loadMedia(m, file);
          if (db)
            try {
              await dbWrite('media', m.id, file);
            } catch {
              persistError = true;
            }
          added.push(m);
        } catch (err) {
          errors.push(m.name + ' · ' + errorText(err));
        }
      }
      if (added.length) {
        remember();
        const empty = !project.clips.length;
        project.media.push(...added);
        selectedAsset = added[0].id;
        let slot = placement?.slot ?? project.clips.length,
          audioTime = placement?.time ?? at;
        for (const m of placement?.libraryOnly ? [] : added) {
          const a = assets.get(m.id);
          if (!a.width || placement?.role) {
            if (placeMedia(m.id, { ...placement, role: placement?.role || 'bgm', time: audioTime }))
              audioTime += a.duration;
            else errors.push(m.name + ' · 오디오 트랙이 없습니다.');
          } else placeMedia(m.id, { slot: slot++ });
        }
        if (empty && project.clips.length && !placement) initializeSelection(false);
        reconcile();
        say(added.length + '개 미디어를 가져왔습니다.');
        save();
      }
      if (errors.length) {
        say(errors.join(' / '));
        if (placement?.reportErrors) throw new Error(errors.join(' / '));
      }
    } finally {
      busy = false;
      $('importBtn').disabled = false;
      $('importBtn').innerHTML = originalLabel;
      $('files').value = '';
      drawUI();
    }
  }
  function updateGuides() {
    if (!showGuides) return;
    const wrap = $('canvasWrap'),
      [w, h] = dimensions(540);
    const scale = Math.min(wrap.clientWidth / w, wrap.clientHeight / h);
    $('safeGuides').style.width = w * scale + 'px';
    $('safeGuides').style.height = h * scale + 'px';
  }
  function revealInspector() {
    if (matchMedia('(max-width:800px)').matches)
      document.querySelector('.fx-panel').scrollIntoView({ block: 'start' });
  }
  function setDucking(value) {
    if (busy || exporting || (project.duckMusic !== false) === value) return;
    const resume = playing && !window.NarrationUI?.recording;
    if (resume) stop();
    remember();
    project.duckMusic = value;
    drawUI();
    save();
    if (resume) togglePlay();
  }
  function openNarration() {
    if (busy || exporting) return;
    const start = at,
      end = duration();
    if (matchMedia('(max-width:800px)').matches) $('viewer').scrollIntoView({ block: 'start' });
    stop();
    NarrationUI.open({
      at: start,
      end,
      showDialog,
      stopPreview: stop,
      playPreview: () => {
        if (start < end - 0.03) {
          seek(start);
          togglePlay();
        }
      },
      insert: (file, time, limit) => importFiles([file], { time, limit, isVoice: true, role: 'sfx' }),
      duckEnabled: project.duckMusic !== false,
      toggleDuck: setDucking,
    });
  }
  function activateProjectFonts(fonts) {
    fontFiles.clear();
    for (const staged of fonts) {
      CutSceneFonts.install(staged);
      fontFiles.set(staged.meta.id, staged.blob);
    }
    CutSceneFonts.retain(new Set(fontFiles.keys()));
  }
  async function importSceneFont(name, file) {
    if (busy || exporting) throw new Error('편집기가 작업 중입니다.');
    stop();
    busy = true;
    try {
      const staged = await CutSceneFonts.stage(name, file);
      const current = project.sceneFonts ?? [];
      if (current.some(font => font.name === name && font.id === staged.meta.id)) return;
      const next = [...current.filter(font => font.name !== name), staged.meta];
      CutSceneFonts.validate(next);
      if (db) await dbWrite('media', staged.meta.id, file);
      remember();
      CutSceneFonts.install(staged);
      fontFiles.set(staged.meta.id, file);
      project.sceneFonts = next;
      await save();
    } finally {
      busy = false;
      drawUI();
    }
  }
  function validateScenes(edit, visualAssets, modelNodes) {
    const visualIds = new Set([...visualAssets].filter(([, asset]) => asset.width > 0).map(([id]) => id));
    const fontNames = new Set((edit.sceneFonts ?? []).map(font => font.name));
    for (const effect of edit.effects) {
      if (effect.type === 'scene') CutScene.validate(effect.scene, visualIds, fontNames, modelNodes);
    }
  }
  async function importSceneModel(name, file) {
    if (busy || exporting) throw new Error('편집기가 작업 중입니다.');
    stop();
    busy = true;
    let staged;
    try {
      staged = await CutSceneModels.stage(name, file);
      const current = project.sceneModels ?? [];
      if (current.some(model => model.name === name && model.id === staged.meta.id)) return;
      const next = [...current.filter(model => model.name !== name), staged.meta];
      CutSceneModels.validate(next);
      const nodes = CutSceneModels.nodeMap(next, new Map([[staged.meta.id, staged]]));
      validateScenes(project, assets, nodes);
      if (db && !persistError) {
        await new Promise((resolve, reject) => {
          const tx = db.transaction(['project', 'media'], 'readwrite');
          tx.objectStore('media').put(file, staged.meta.id);
          tx.objectStore('project').put({ ...project, sceneModels: next }, 'active');
          tx.oncomplete = resolve;
          tx.onerror = tx.onabort = () => reject(tx.error);
        });
      }
      // The asset may already exist under another name in the redo stack.
      const before = JSON.stringify(project);
      project.sceneModels = next;
      CutSceneModels.install(staged);
      staged = null;
      remember(before);
    } finally {
      CutSceneModels.release(staged);
      busy = false;
      drawUI();
    }
  }
  async function saveArchive() {
    if (busy || exporting) return;
    const snapshot = structuredClone(project);
    const sources = new Map(snapshot.media.map((m) => [m.id, originals.get(assets.get(m.id))]));
    for (const font of snapshot.sceneFonts ?? []) sources.set(font.id, fontFiles.get(font.id));
    for (const model of snapshot.sceneModels ?? []) sources.set(model.id, CutSceneModels.original(model.id));
    try {
      const blob = await CutArchive.pack(snapshot, (id) => sources.get(id) || (db && dbGet('media', id)));
      download(blob, snapshot.name + '.cutroom');
      say('원본 미디어와 편집 내용을 프로젝트 파일로 저장했습니다.');
    } catch (err) {
      say('프로젝트 파일 저장 오류 · ' + errorText(err));
    }
  }
  async function restoreArchive(file) {
    if (busy || exporting) return;
    stop();
    busy = true;
    const surfaces = [document.querySelector('header'), document.querySelector('main')];
    surfaces.forEach((el) => (el.inert = true));
    setStatus('프로젝트 파일 확인 중');
    const staged = new Map();
    let stagedModels;
    try {
      const source = typeof file === 'function' ? await file() : file;
      const { project: saved, files, fonts, models } = await CutArchive.unpack(source);
      stagedModels = models;
      const next = {
        ...blankProject(),
        ...saved,
        workflow: saved.workflow || (saved.aspect === 'portrait' ? 'shorts' : 'youtube'),
      };
      TrailerKit.migrateCaptions(next);
      for (const m of next.media) staged.set(m.id, await readSource(m, files.get(m.id)));
      validateScenes(next, staged, CutSceneModels.nodeMap(next.sceneModels, models));
      for (const [clips, isAudio] of [
        [next.clips, false],
        [next.audio, true],
      ]) {
        for (const clip of clips) {
          const a = staged.get(clip.assetId);
          if (
            !(isAudio ? a.hasAudio : a.width) ||
            (clip.sourceStart ?? 0) + clip.duration > a.duration + 0.08
          )
            throw new Error('편집 구간과 원본 미디어가 일치하지 않습니다.');
          clip.sourceStart ??= 0;
        }
      }
      if (db)
        await new Promise((resolve, reject) => {
          const tx = db.transaction(['project', 'media'], 'readwrite');
          const media = tx.objectStore('media');
          media.clear();
          for (const [id, blob] of files) media.put(blob, id);
          tx.objectStore('project').put(next, 'active');
          tx.oncomplete = resolve;
          tx.onabort = tx.onerror = () => reject(tx.error);
        });
      for (const a of assets.values()) MediaIO.dispose(a);
      assets.clear();
      for (const [id, a] of staged) assets.set(id, a);
      staged.clear();
      project = next;
      activateProjectFonts(fonts);
      for (const model of models.values()) CutSceneModels.install(model);
      stagedModels = null;
      CutSceneModels.prune(id => models.has(id));
      itemClipboard = styleClipboard = null;
      history = [];
      future = [];
      persistError = false;
      initializeSelection(false);
      for (const m of next.media) {
        const a = assets.get(m.id);
        if (!m.demo && a.width) sourceFilmstrip(a).catch(() => {});
      }
      say('프로젝트와 원본 미디어를 열었습니다.');
    } catch (err) {
      say('프로젝트 파일 열기 오류 · ' + errorText(err));
    } finally {
      for (const a of staged.values()) MediaIO.dispose(a);
      if (stagedModels) for (const model of stagedModels.values()) CutSceneModels.release(model);
      busy = false;
      surfaces.forEach((el) => (el.inert = false));
      setStatus(db && !persistError ? '로컬 저장됨' : '이번 세션만 저장');
      drawUI();
    }
  }
  function confirmArchive(name, source) {
    if (busy || exporting) return;
    if (!project.media.length && !project.sceneModels?.length && !project.effects.length) return restoreArchive(source);
    showDialog(
      '프로젝트 파일 열기',
      '<p class="modal-note">' +
        escape(name) +
        ' 파일로 현재 편집을 교체합니다. 현재 작업을 보관하려면 먼저 프로젝트 파일로 저장하세요.</p>',
      button('파일 열기', true),
      () => {
        $('dialog').close();
        restoreArchive(source);
      },
    );
  }
  function bindWorkflows() {
    $('saveProjectFile').onclick = saveArchive;
    $('openProjectFile').onclick = () => $('projectFile').click();
    $('projectFile').onchange = () => {
      const file = $('projectFile').files[0];
      $('projectFile').value = '';
      if (file) confirmArchive(file.name, file);
    };
    for (const b of document.querySelectorAll('[data-workflow]'))
      b.onclick = () => changeWorkflow(b.dataset.workflow);
    $('inspectorBack').onclick = home;
    $('joinTool').onclick = nearestCut;
    $('addCaption').onclick = () => addCaption(workflow() === 'trailer' ? 'chapter-impact' : 'basic');
    $('voiceTool').onclick = openNarration;
    $('workHome').onchange = (ev) => {
      if (ev.target.id === 'duckMusic') setDucking(ev.target.checked);
    };
    $('workHome').onclick = (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.newCaption) return addCaption(b.dataset.newCaption);
      if (b.dataset.storyCue) {
        const cue = project.effects.find((e) => e.id === b.dataset.storyCue);
        if (cue) {
          editEffect(cue);
          revealInspector();
          const text = $('params').querySelector('textarea');
          text?.focus({ preventScroll: true });
          text?.select();
        }
        return;
      }
      switch (b.id) {
        case 'fillFeatures': {
          let added = 0;
          commit(() => {
            added = TrailerKit.addFeatures(project);
          });
          say(
            added
              ? '하단 설명 ' + added + '개를 빈 구간에 추가했습니다.'
              : '읽을 시간을 확보할 수 있는 빈 구간이 없습니다.',
          );
          break;
        }
        case 'homeImport':
          $('files').click();
          break;
        case 'arrangeTrailer': {
          let n = 0;
          commit(() => {
            if (!project.effects.some((e) => e.type === 'caption' && e.trailerCue))
              n = TrailerKit.arrange(project);
          });
          if (n) say(n + '개 자막·전환을 배치했습니다. 타임라인에서 각각 수정할 수 있습니다.');
          else {
            const cue = project.effects.find((e) => e.trailerCue && e.type === 'caption');
            if (cue) {
              editEffect(cue);
              revealInspector();
              $('params').querySelector('textarea')?.focus({ preventScroll: true });
            } else say('자막을 배치할 빈 구간이 없습니다.');
          }
          break;
        }
        case 'homeCuts':
          nearestCut();
          break;
        case 'homeFx':
          chooseCategory('crt', true);
          break;
        case 'homeCaption':
          addCaption('basic');
          break;
        case 'homeVoice':
          openNarration();
          break;
        case 'homeSrt':
          chooseSubtitle();
          break;
        case 'homeSaveSrt':
          saveSubtitles();
          break;
      }
    };
    $('presetList').ondragstart = (ev) => {
      const b = ev.target.closest('[draggable="true"][data-preset]');
      if (!b) return;
      ev.dataTransfer.setData('application/x-cutroom-transition', b.dataset.preset);
      ev.dataTransfer.effectAllowed = 'copy';
    };
    $('toggleGuides').onclick = () => {
      showGuides = !showGuides;
      drawUI();
    };
    new ResizeObserver(updateGuides).observe($('canvasWrap'));
    $('moreTools').onclick = () => {
      const panel = $('extraTools');
      panel.hidden = !panel.hidden;
      $('moreTools').setAttribute('aria-expanded', String(!panel.hidden));
    };
    $('emptyTracks').onclick = () => {
      showEmpty = !showEmpty;
      $('emptyTracks').setAttribute('aria-pressed', String(showEmpty));
      drawTracks();
    };
    $('extraTools').firstElementChild.append($('moveLeft'), $('moveRight'));
    $('frameFit').onchange = (ev) => {
      const c = activeClip(),
        value = ev.target.value;
      if (c)
        commit(() => {
          c.fit = value;
        });
    };
    for (const [id, key] of [
      ['frameX', 'focusX'],
      ['frameY', 'focusY'],
    ]) {
      const el = $(id);
      let before = null;
      el.oninput = () => {
        const c = activeClip();
        if (!c || busy || exporting) return;
        stop();
        before ??= JSON.stringify(project);
        c[key] = el.valueAsNumber / 100;
        paint();
      };
      el.onchange = () => {
        if (before !== null && before !== JSON.stringify(project)) {
          remember(before);
          save();
        }
        before = null;
        drawUI();
      };
    }
    $('quickGuide').onclick = () =>
      showDialog(
        '편집 시작하기',
        '<ol class="modal-note"><li>미디어 가져오기로 영상을 순서대로 추가하세요. 타임라인에서 클립을 끌어 순서를 바꾸거나 양 끝을 끌어 다듬을 수 있습니다.</li><li>눈금자를 눌러 재생 위치를 정한 뒤 S로 컷을 나누세요. 두 클립 사이의 ＋를 누르면 전환을 고르고 길이를 바꿀 수 있습니다.</li><li>게임 트레일러에서는 기본 구성을 눌러 자막과 CRT 전환을 배치하세요. 자막 막대를 누르고 문구를 입력하면 바로 반영됩니다.</li><li>유튜브 영상과 쇼츠에서는 자막 파일을 가져오거나 재생 위치에서 내레이션을 녹음하세요.</li><li>프로젝트 이름을 눌러 원본을 포함한 작업 파일을 저장하거나, MP4 내보내기로 완성 영상을 저장하세요.</li></ol>',
        button('닫기', true),
        () => $('dialog').close(),
      );
  }
  function bind() {
    $('projectMenuBtn').onclick = () => {
      const m = $('projectMenu');
      m.hidden = !m.hidden;
      $('projectMenuBtn').setAttribute('aria-expanded', String(!m.hidden));
    };
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.project-wrap') || e.target.closest('.menu button')) {
        $('projectMenu').hidden = true;
        $('projectMenuBtn').setAttribute('aria-expanded', 'false');
      }
    });
    $('renameProject').onclick = rename;
    $('newProject').onclick = () => confirmReplace();
    $('importBtn').onclick = $('emptyImport').onclick = () => $('files').click();
    $('files').onchange = () => importFiles([...$('files').files]);
    const mediaPanel = document.querySelector('.media-panel');
    mediaPanel.ondragover = (ev) => {
      if (ev.dataTransfer.types.includes('Files')) {
        ev.preventDefault();
        mediaPanel.classList.add('dragging');
      }
    };
    mediaPanel.ondragleave = () => mediaPanel.classList.remove('dragging');
    mediaPanel.ondrop = (ev) => {
      ev.preventDefault();
      mediaPanel.classList.remove('dragging');
      importFiles([...ev.dataTransfer.files]);
    };
    for (const [id, role] of [
      ['videoTrack', null],
      ['audioTrack', 'bgm'],
      ['sfxTrack', 'sfx'],
    ]) {
      const lane = $(id);
      function placement(ev) {
        let t = pointerTime(ev);
        const rows = positions(),
          slot = rows.findIndex((row) => t < (row.start + row.end) / 2);
        if (role && snap) {
          const targets = [
            at,
            ...rows.map((r) => r.start),
            videoDuration(),
            ...project.markers.map((m) => m.time),
          ];
          const near = targets.reduce((a, b) => (Math.abs(a - t) <= Math.abs(b - t) ? a : b));
          if (Math.abs(near - t) < (9 * duration()) / Math.max(1, $('tracks').clientWidth)) t = near;
        }
        return { time: t, role, slot: slot < 0 ? rows.length : slot };
      }
      lane.ondragover = (ev) => {
        if (isJoinDrag(ev.dataTransfer)) return;
        ev.preventDefault();
        const p = placement(ev);
        const t = role ? p.time : (positions()[p.slot]?.start ?? videoDuration());
        lane.style.setProperty('--drop-at', (100 * t) / (duration() || 1) + '%');
        lane.classList.add('drop-target');
      };
      lane.ondragleave = (ev) => {
        if (!lane.contains(ev.relatedTarget)) lane.classList.remove('drop-target');
      };
      lane.ondrop = (ev) => {
        ev.preventDefault();
        lane.classList.remove('drop-target');
        const mediaId = ev.dataTransfer.getData('application/x-cutroom-media'),
          p = placement(ev);
        if (mediaId) appendClip(mediaId, p);
        else if (ev.dataTransfer.files.length) importFiles([...ev.dataTransfer.files], p);
      };
    }
    $('trimApply').onclick = trim;
    $('clipVolume').oninput = (ev) => ($('volValue').textContent = ev.target.value + '%');
    $('clipVolume').onchange = (ev) => {
      const c = activeAudio() || activeClip(),
        v = +ev.target.value / 100;
      if (c)
        commit(() => {
          c.volume = v;
        });
    };
    $('audioRole').onchange = (ev) => {
      const c = activeAudio(),
        role = ev.target.value;
      if (c)
        commit(() => {
          c.role = role === 'voice' ? 'sfx' : role;
          c.isVoice = role === 'voice';
        });
    };
    for (const key of ['fadeIn', 'fadeOut'])
      $(key).onchange = (ev) => {
        const c = activeAudio(),
          value = ev.target.valueAsNumber;
        if (c && Number.isFinite(value))
          commit(() => {
            c[key] = clamp(value, 0, c.duration);
          });
      };
    $('aspect').onchange = (ev) => {
      const value = ev.target.value;
      commit(() => {
        project.aspect = value;
      });
    };
    $('undo').onclick = () => restoreHistory(true);
    $('redo').onclick = () => restoreHistory(false);
    $('play').onclick = togglePlay;
    $('mute').onclick = () => {
      const resumed = playing;
      stop();
      muted = !muted;
      $('mute').innerHTML = icon(muted ? 'volume-x' : 'volume-2');
      $('mute').setAttribute('aria-pressed', String(muted));
      if (resumed) togglePlay();
    };
    $('prev').onclick = () =>
      seek(
        positions()
          .filter((r) => r.start < at - 0.02)
          .at(-1)?.start || 0,
      );
    $('next').onclick = () => seek(positions().find((r) => r.start > at + 0.02)?.start ?? duration());
    $('fullscreen').onclick = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await $('viewer').requestFullscreen();
      } catch {
        say('이 브라우저에서 전체 화면을 열 수 없습니다.');
      }
    };
    bindWorkflows();
    $('fxTabs').onclick = (ev) => {
      const t = ev.target.closest('[data-type]');
      if (t) chooseCategory(t.dataset.type);
    };
    $('presetList').onclick = (ev) => {
      const p = ev.target.closest('[data-preset]');
      if (p) choosePreset(p.dataset.preset);
      else if (ev.target.id === 'clearCut') clearCut();
      else if (ev.target.id === 'moreCuts') {
        allTransitions = !allTransitions;
        drawFx();
      }
    };
    $('params').oninput = updateDraft;
    $('params').onchange = updateDraft;
    $('params').onclick = (ev) => {
      if (ev.target.id === 'nextCaption') addCaption(preset, activeEffect()?.end ?? at);
      if (ev.target.id === 'importSrt') chooseSubtitle();
      if (ev.target.id === 'exportSrt') saveSubtitles();
    };
    document.querySelector('.fx-body').addEventListener('pointerdown', () => {
      liveField = null;
    });
    document.querySelector('.fx-body').addEventListener('focusout', () => {
      liveField = null;
    });
    for (const id of ['rangeStart', 'rangeEnd']) {
      $(id).oninput = (ev) => {
        const a = $('rangeStart').valueAsNumber,
          b = $('rangeEnd').valueAsNumber;
        if (!(a >= 0 && b > a && b <= duration() + 0.011)) return;
        if (selectedEffect) applyEffect(ev.target);
        else {
          setRange(a, b);
          updateTools();
        }
      };
      $(id).onblur = () => {
        $(id).value = fmt(id === 'rangeStart' ? region.start : region.end);
      };
    }
    $('audition').onclick = audition;
    $('cancelEdit').onclick = () => chooseCategory(category, true);
    $('cut').onclick = splitClip;
    $('moveLeft').onclick = () => reorder(project.clips.indexOf(activeClip()), -1);
    $('moveRight').onclick = () => reorder(project.clips.indexOf(activeClip()), 1);
    $('delete').onclick = deleteSelected;
    $('trimLeft').onclick = () => removeRange(CutTimeline.trimRange(project, at, 'left'));
    $('trimRight').onclick = () => removeRange(CutTimeline.trimRange(project, at, 'right'));
    $('rangeDelete').onclick = () => removeRange(region);
    $('duplicate').onclick = duplicateSelected;
    $('copyItems').onclick = copySelected;
    $('pasteItems').onclick = pasteSelected;
    $('copyStyle').onclick = copyStyle;
    $('pasteStyle').onclick = pasteStyle;
    $('snap').onclick = () => {
      snap = !snap;
      updateTools();
    };
    $('addMarker').onclick = addMarker;
    function setZoom(v) {
      zoom = clamp(+v, 1, 5);
      $('zoomRange').value = zoom;
      drawTracks();
    }
    $('zoomRange').oninput = (e) => setZoom(e.target.value);
    $('zoomIn').onclick = () => setZoom(zoom + 0.5);
    $('zoomOut').onclick = () => setZoom(zoom - 0.5);
    CutGestures.bind({
      snapshot: gestureSnapshot,
      select: selectItem,
      seek,
      commit: gestureCommit,
      stop,
      range: (a, b) => {
        only(null);
        region = { start: Math.min(a, b), end: Math.max(a, b) };
        draft = newDraft(category);
        drawUI();
      },
    });
    $('exportBtn').onclick = exportDialog;
    $('dialogForm').onsubmit = (ev) => {
      ev.preventDefault();
      dialogHandler?.();
    };
    $('dialogClose').onclick = () => {
      if (exporting) exportAbort?.abort();
      else $('dialog').close();
    };
    $('dialog').oncancel = (ev) => {
      if (exporting) {
        ev.preventDefault();
        exportAbort?.abort();
      }
    };
    $('dialog').onclose = () => {
      completedExport = null;
    };
    $('keyHelp').onclick = () =>
      showDialog(
        '편집 단축키',
        '<div class="shortcuts"><span>재생 / 일시정지</span><kbd>Space</kbd><span>재생 위치에서 컷 나누기</span><kbd>S</kbd><span>구간 시작 / 끝 지정</span><kbd>I / O</kbd><span>한 프레임 이동</span><kbd>← / →</kbd><span>선택 항목 삭제</span><kbd>Delete</kbd><span>실행 취소 / 다시 실행</span><kbd>Ctrl+Z / Ctrl+Shift+Z</kbd><span>앞 / 뒤 리플 트림</span><kbd>Q / W</kbd><span>비트 마커 추가</span><kbd>M</kbd><span>선택 항목 복사 / 재생 헤드에 붙여넣기</span><kbd>Ctrl+C / Ctrl+V</kbd><span>재생 헤드에 복제</span><kbd>Ctrl+D</kbd><span>스타일 복사 / 붙여넣기</span><kbd>Ctrl+Alt+C / V</kbd><span>여러 항목 선택</span><kbd>Ctrl·⌘ / Shift + 클릭</kbd><span>구간 선택</span><kbd>눈금자 드래그</kbd><span>타임라인 스크롤</span><kbd>확대 후 빈 트랙 드래그</kbd></div>',
        button('닫기', true),
        () => $('dialog').close(),
      );
    document.addEventListener('keydown', (ev) => {
      if (
        busy ||
        exporting ||
        $('dialog').open ||
        ev.isComposing ||
        ev.target.isContentEditable ||
        ev.target.closest('input,select,textarea')
      )
        return;
      const key = ev.key.toLowerCase();
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey) {
        const copyKey = key === 'c' || ev.code === 'KeyC';
        const pasteKey = key === 'v' || ev.code === 'KeyV';
        if ((copyKey && selectedIds.size) || (pasteKey && itemClipboard)) {
          ev.preventDefault();
          if (!ev.repeat) {
            if (copyKey) copySelected();
            else pasteSelected();
          }
          return;
        }
      }
      if ((ev.ctrlKey || ev.metaKey) && key === 'z') {
        ev.preventDefault();
        restoreHistory(!ev.shiftKey);
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && key === 'y') {
        ev.preventDefault();
        restoreHistory(false);
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && key === 'd') {
        ev.preventDefault();
        duplicateSelected();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.altKey && ['c', 'v'].includes(key)) {
        ev.preventDefault();
        if (key === 'c') copyStyle();
        else pasteStyle();
        return;
      }
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
      if (key === 'q' || key === 'w') {
        ev.preventDefault();
        removeRange(CutTimeline.trimRange(project, at, key === 'q' ? 'left' : 'right'));
        return;
      }
      if (key === 'm') {
        ev.preventDefault();
        if (!ev.repeat) addMarker();
        return;
      }
      if (key === ' ') {
        ev.preventDefault();
        togglePlay();
      } else if (key === 's') {
        ev.preventDefault();
        splitClip();
      } else if (key === 'delete') deleteSelected();
      else if (key === 'arrowleft' || key === 'arrowright') {
        ev.preventDefault();
        seek(at + (key === 'arrowleft' ? -1 : 1) / 30);
      } else if (key === 'i') {
        if (!activeEffect()) {
          setRange(at, Math.max(at, region.end));
          updateTools();
        } else {
          $('rangeStart').value = fmt(at);
          applyEffect();
          updateRangeUI();
        }
      } else if (key === 'o') {
        if (!activeEffect()) {
          setRange(Math.min(region.start, at), at);
          updateTools();
        } else {
          $('rangeEnd').value = fmt(at);
          applyEffect();
          updateRangeUI();
        }
      }
    });
    window.addEventListener('mediaioaudioerror', (ev) => {
      stop();
      say('미리보기 소리 · ' + errorText(ev.detail));
    });
    new ResizeObserver(() => {
      if (!busy) drawTracks();
    }).observe($('trackScroll'));
  }
  async function start() {
    icons();
    bind();
    drawUI();
    setStatus('프로젝트 여는 중');
    const models = new Map();
    try {
      try {
        db = await openDB();
      } catch {
        db = null;
      }
      const stored = db ? await dbGet('project', 'active') : null;
      if (stored?.version === 1) {
        CutSceneFonts.validate(stored.sceneFonts);
        CutSceneModels.validate(stored.sceneModels);
        const fonts = [];
        for (const font of new Map((stored.sceneFonts ?? []).map(f => [f.id, f])).values())
          fonts.push(await CutSceneFonts.stage(font.name, await dbGet('media', font.id), font));
        for (const model of new Map((stored.sceneModels ?? []).map(m => [m.id, m])).values())
          models.set(model.id, await CutSceneModels.stage(model.name, await dbGet('media', model.id), model));
        for (const m of stored.media) await loadMedia(m, m.demo ? null : await dbGet('media', m.id));
        validateScenes(stored, assets, CutSceneModels.nodeMap(stored.sceneModels, models));
        activateProjectFonts(fonts);
        for (const model of models.values()) CutSceneModels.install(model);
        project = {
          ...blankProject(),
          ...stored,
          workflow: stored.workflow || (stored.aspect === 'portrait' ? 'shorts' : 'youtube'),
        };
        if (TrailerKit.migrateCaptions(project)) await save();
      } else project = blankProject();
      initializeSelection(false);
      setStatus(db ? '로컬 저장됨' : '이번 세션만 저장');
    } catch (err) {
      for (const model of models.values()) CutSceneModels.release(model);
      CutSceneModels.prune(() => false);
      activateProjectFonts([]);
      for (const asset of assets.values()) MediaIO.dispose(asset);
      assets.clear();
      project = blankProject();
      initializeSelection(false);
      say('프로젝트 열기 오류 · ' + errorText(err));
      setStatus('새 편집 세션');
    } finally {
      busy = false;
      drawUI();
    }
  }
  CutSceneEditor.install({
    importFont: importSceneFont,
    importModel: importSceneModel,
    snapshot: () => ({ project, assets, at, busy:busy || exporting }),
    write(effect) {
      commit(() => {
        const i = project.effects.findIndex(e => e.id === effect.id);
        if (i === -1) project.effects.push(effect);
        else project.effects[i] = effect;
        only(effect.id);
        loadEffect(effect);
        at = effect.start;
      });
    },
    erase(id) {
      commit(() => {
        project.effects = project.effects.filter(e => e.id !== id);
        inspector = 'home';
      });
    },
    importLayers: files => importFiles(files,{libraryOnly:true}),
    showDialog, button, download, seek, stop,
  });
  window.CutProject = Object.freeze({
    context: () => CutChatTimeline.context(project),
    importMedia: files => importFiles(files,{libraryOnly:true,reportErrors:true}),
    apply(reply,request) {
      if (busy || exporting) throw new Error('편집기가 작업 중입니다.');
      const edit = CutChatTimeline.plan(project,CutChatTimeline.context(project),reply,request);
      commit(() => {
        Object.assign(project,edit);
        if (edit.clips) initializeSelection(false);
      });
    },
  });
  window.cutroomReady = start();
})();
