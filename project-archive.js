// .cutroom v1: 8-byte magic, little-endian manifest length and CRC32, UTF-8 JSON, then raw media.
(() => {
  'use strict';

  const encoder = new TextEncoder();
  const magic = encoder.encode('CUTROOM\n');
  const headerSize = 16;
  const maxManifest = 16 * 1024 * 1024;
  const chunkSize = 4 * 1024 * 1024;
  const demos = new Set(['coast', 'surf', 'tide', 'ftd-wave20', 'ftd-wave30', 'ftd-wave50']);
  const presets = new Map(
    Object.entries({
      crt: ['scanline', 'rgb', 'vhs', 'phosphor'],
      split: ['vertical', 'horizontal', 'pip'],
      transition: [
        'fade-black',
        'fade-out',
        'fade-in',
        'fade-white',
        'crt-power',
        'crt-roll',
        'crt-glitch',
        'crt-sync-break',
        'zoom-through',
        'dissolve',
        'wipe',
        'dip',
      ],
      caption: [
        'basic',
        'pop',
        'typewriter',
        'highlight',
        'chapter-impact',
        'feature-strip',
        'desktop-copy',
        'end-lockup',
        // Read projects saved before the trailer caption redesign.
        'win98-dialog',
        'win98-alert',
        'win98-terminal',
      ],
      scene: ['composition'],
      motion: ['lowerthird', 'target', 'title'],
    }),
  );
  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value;
  });

  function updateCrc(crc, bytes) {
    for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
    return crc;
  }

  const finishCrc = (crc) => (crc ^ 0xffffffff) >>> 0;
  async function checksum(blob) {
    let crc = 0xffffffff;
    for (let start = 0; start < blob.size; start += chunkSize) {
      const chunk = blob.slice(start, start + chunkSize);
      crc = updateCrc(crc, new Uint8Array(await chunk.arrayBuffer()));
    }
    return finishCrc(crc);
  }

  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const nonempty = (v) => typeof v === 'string' && v.trim().length > 0;
  const validTime = (v) => Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
  const positive = (v) => validTime(v) && v > 0;
  const unit = (v) => validTime(v) && v <= 1;
  const optional = (item, field, test) => !Object.hasOwn(item, field) || test(item[field]);

  function validateProject(p) {
    check(record(p) && p.version === 1, '지원하는 편집 프로젝트 버전은 1입니다.');
    check(
      nonempty(p.name) && ['landscape', 'portrait', 'square'].includes(p.aspect),
      '프로젝트 이름이나 화면 비율을 읽을 수 없습니다.',
    );
    check(
      optional(p, 'workflow', (v) => ['trailer', 'youtube', 'shorts'].includes(v)),
      '지원하지 않는 편집 모드입니다.',
    );
    check(
      optional(p, 'duckMusic', (v) => typeof v === 'boolean'),
      '배경음악 자동 조절 설정이 올바르지 않습니다.',
    );
    check(
      Array.isArray(p.media) &&
        Array.isArray(p.clips) &&
        Array.isArray(p.effects) &&
        optional(p, 'audio', Array.isArray) &&
        optional(p, 'markers', Array.isArray),
      '프로젝트의 미디어 또는 타임라인 목록 형식이 올바르지 않습니다.',
    );

    const ids = new Set();
    function unique(item) {
      check(record(item) && nonempty(item.id), '미디어 또는 타임라인 항목의 ID가 없습니다.');
      check(!ids.has(item.id), '프로젝트에 중복된 항목 ID가 있습니다.');
      ids.add(item.id);
    }

    const media = new Set();
    const imported = new Set();
    const fontNames = CutSceneFonts.validate(p.sceneFonts);
    const modelNames = CutSceneModels.validate(p.sceneModels);
    for (const m of p.media) {
      unique(m);
      check(nonempty(m.name), '미디어 이름이 비어 있습니다.');
      media.add(m.id);
      if (Object.hasOwn(m, 'demo')) {
        check(demos.has(m.demo), '지원하지 않는 내장 샘플 이름입니다.');
      } else imported.add(m.id);
    }
    for (const font of p.sceneFonts ?? []) {
      check(!media.has(font.id), '글꼴과 미디어 ID가 중복됩니다.');
      imported.add(font.id);
    }
    for (const model of p.sceneModels ?? []) {
      check(!media.has(model.id), '3D 모델과 미디어 ID가 중복됩니다.');
      imported.add(model.id);
    }

    function source(item, span) {
      check(media.has(item.assetId), '타임라인이 참조하는 원본 미디어가 없습니다.');
      check(
        optional(item, 'sourceStart', validTime) && validTime((item.sourceStart ?? 0) + span),
        '원본 미디어의 재생 구간이 올바르지 않습니다.',
      );
    }
    const clipIds = new Set();
    const cutTimes = [];
    let videoEnd = 0;
    for (const clip of p.clips) {
      unique(clip);
      check(
        positive(clip.duration) && optional(clip, 'volume', unit),
        '영상 클립의 길이 또는 음량이 올바르지 않습니다.',
      );
      check(
        optional(clip, 'fit', (v) => ['contain', 'cover'].includes(v)) &&
          optional(clip, 'focusX', unit) &&
          optional(clip, 'focusY', unit),
        '클립의 화면 맞춤 또는 자르기 위치가 올바르지 않습니다.',
      );
      source(clip, clip.duration);
      clipIds.add(clip.id);
      if (videoEnd > 0) cutTimes.push({ time: videoEnd, id: clip.id });
      videoEnd += clip.duration;
      check(validTime(videoEnd), '영상 타임라인 길이가 너무 큽니다.');
    }
    for (const clip of p.audio ?? []) {
      unique(clip);
      check(
        validTime(clip.start) && positive(clip.duration) && validTime(clip.start + clip.duration),
        '오디오 클립의 시작 시각 또는 길이가 올바르지 않습니다.',
      );
      source(clip, clip.duration);
      check(
        optional(clip, 'role', (v) => ['bgm', 'sfx'].includes(v)) &&
          optional(clip, 'isVoice', (v) => typeof v === 'boolean') &&
          optional(clip, 'volume', unit) &&
          optional(clip, 'fadeIn', validTime) &&
          optional(clip, 'fadeOut', validTime),
        '오디오 트랙, 음량 또는 페이드 값이 올바르지 않습니다.',
      );
    }
    for (const marker of p.markers ?? []) {
      unique(marker);
      check(
        validTime(marker.time) && optional(marker, 'label', (v) => typeof v === 'string'),
        '마커의 시각 또는 이름이 올바르지 않습니다.',
      );
    }
    const transitions = new Set();
    for (const effect of p.effects) {
      unique(effect);
      check(
        presets.get(effect.type)?.includes(effect.preset),
        '편집기에서 지원하지 않는 효과 또는 프리셋입니다.',
      );
      check(
        validTime(effect.start) && validTime(effect.end) && effect.start < effect.end,
        '효과의 시작 시각 또는 종료 시각이 올바르지 않습니다.',
      );
      for (const key of [
        'intensity',
        'staticVolume',
        'ratio',
        'x',
        'y',
        'focusX',
        'focusY',
        'secondaryFocusX',
        'secondaryFocusY',
      ]) {
        check(optional(effect, key, unit), '효과의 위치 또는 강도가 올바르지 않습니다.');
      }
      for (const key of ['text', 'color', 'times']) {
        check(
          optional(effect, key, (v) => typeof v === 'string'),
          '효과의 문구 또는 스타일 형식이 올바르지 않습니다.',
        );
      }
      for (const key of ['wordTimes', 'wordTimings']) {
        if (!Object.hasOwn(effect, key)) continue;
        const validWord = (v) =>
          validTime(v) ||
          (record(v) &&
            validTime(v.start) &&
            optional(v, 'end', (end) => validTime(end) && end >= v.start));
        check(
          Array.isArray(effect[key]) && effect[key].every(validWord),
          '자막의 어절 시각을 읽을 수 없습니다.',
        );
      }
      if (effect.type === 'scene') {
        CutScene.validate(effect.scene, media, fontNames, modelNames);
        check(optional(effect, 'sourceStart', validTime), '장면 시작 프레임이 잘못되었습니다.');
      }
      if (effect.type === 'split') source(effect, effect.end - effect.start);
      if (effect.type === 'transition') {
        check(optional(effect, 'transitionDuration', positive), '컷 전환 길이가 올바르지 않습니다.');
        // Original v1 transitions can identify their cut by its time alone.
        let target = effect.targetClipId;
        if (!Object.hasOwn(effect, 'targetClipId')) {
          const lead =
            effect.preset === 'fade-in'
              ? 0
              : ['fade-out', 'dissolve', 'wipe', 'dip'].includes(effect.preset)
                ? 1
                : 0.5;
          const time = effect.start + (effect.end - effect.start) * lead;
          target = cutTimes.find((cut) => Math.abs(cut.time - time) < 0.01)?.id;
        }
        check(
          clipIds.has(target) && target !== p.clips[0]?.id && !transitions.has(target),
          '컷 전환의 대상 클립이 없거나 중복되었습니다.',
        );
        transitions.add(target);
      }
    }
    return imported;
  }

  async function pack(project, getBlob) {
    // Capture a single revision before asynchronously retrieving any original files.
    const snapshot = structuredClone(project);
    const imported = validateProject(snapshot);
    const fonts = new Map((snapshot.sceneFonts ?? []).map(font => [font.id, font]));
    const models = new Map((snapshot.sceneModels ?? []).map(model => [model.id, model]));
    const entries = [];
    const originals = [];
    let offset = 0;
    for (const id of imported) {
      const blob = await getBlob(id);
      check(
        blob instanceof Blob && Number.isSafeInteger(blob.size) && blob.size > 0,
        '프로젝트에 사용한 원본 미디어를 찾을 수 없습니다.',
      );
      check(Number.isSafeInteger(offset + blob.size), '백업 파일이 지원하는 크기를 초과합니다.');
      const font = fonts.get(id);
      if (font) await CutSceneFonts.stage(font.name, blob, font);
      const model = models.get(id);
      if (model) CutSceneModels.release(await CutSceneModels.stage(model.name, blob, model));
      entries.push({ id, offset, size: blob.size, type: blob.type, crc32: await checksum(blob) });
      originals.push(blob);
      offset += blob.size;
    }
    const json = JSON.stringify({ version: 1, project: snapshot, files: entries });
    check(json.length <= maxManifest, '편집 정보가 백업 한도인 16 MiB를 초과했습니다.');
    const manifest = encoder.encode(json);
    check(
      manifest.length <= maxManifest && Number.isSafeInteger(headerSize + manifest.length + offset),
      '프로젝트 또는 원본 미디어가 백업 한도를 초과했습니다.',
    );
    const header = new Uint8Array(headerSize);
    header.set(magic);
    const view = new DataView(header.buffer);
    view.setUint32(8, manifest.length, true);
    view.setUint32(12, finishCrc(updateCrc(0xffffffff, manifest)), true);
    return new Blob([header, manifest, ...originals], { type: 'application/octet-stream' });
  }

  async function unpack(file) {
    check(
      file instanceof Blob && Number.isSafeInteger(file.size) && file.size >= headerSize,
      'CUTROOM 프로젝트 백업 파일을 선택하세요.',
    );
    const header = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
    check(
      magic.every((byte, i) => header[i] === byte),
      'CUTROOM 프로젝트 백업 파일이 아닙니다.',
    );
    const view = new DataView(header.buffer);
    const size = view.getUint32(8, true);
    const payload = headerSize + size;
    check(
      size > 0 && size <= maxManifest && payload <= file.size,
      '백업의 편집 정보가 손상되었거나 너무 큽니다.',
    );
    const bytes = new Uint8Array(await file.slice(headerSize, payload).arrayBuffer());
    check(
      finishCrc(updateCrc(0xffffffff, bytes)) === view.getUint32(12, true),
      '백업의 편집 정보가 손상되었습니다.',
    );
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new Error('백업의 편집 정보가 올바른 UTF-8 JSON이 아닙니다.');
    }
    check(record(manifest) && manifest.version === 1, '이 버전의 CUTROOM 백업을 열 수 없습니다.');
    const expected = validateProject(manifest.project);
    const fontRecords = new Map((manifest.project.sceneFonts ?? []).map(font => [font.id, font]));
    const modelRecords = new Map((manifest.project.sceneModels ?? []).map(model => [model.id, model]));
    check(
      Array.isArray(manifest.files) && manifest.files.length === expected.size,
      '백업에서 원본 미디어 목록이 일치하지 않습니다.',
    );
    let offset = 0;
    const files = new Map();
    for (const entry of manifest.files) {
      check(
        record(entry) && expected.delete(entry.id),
        '미등록 또는 중복된 원본 미디어가 들어 있습니다.',
      );
      check(
        entry.offset === offset && Number.isSafeInteger(entry.size) && entry.size > 0,
        '백업의 원본 미디어 위치 또는 크기가 올바르지 않습니다.',
      );
      const end = offset + entry.size;
      const font = fontRecords.get(entry.id);
      if (font) check(entry.size === font.size, '백업의 글꼴 원본 크기가 다릅니다.');
      const model = modelRecords.get(entry.id);
      if (model) check(entry.size === model.size, '백업의 GLB 원본 크기가 다릅니다.');
      check(
        Number.isSafeInteger(end) && end <= file.size - payload,
        '백업의 원본 미디어 위치 또는 크기가 올바르지 않습니다.',
      );
      check(
        typeof entry.type === 'string' &&
          /^[\x20-\x7e]*$/.test(entry.type) &&
          Number.isInteger(entry.crc32) &&
          entry.crc32 >= 0 &&
          entry.crc32 <= 0xffffffff,
        '원본 미디어의 파일 형식 또는 검사값을 읽을 수 없습니다.',
      );
      files.set(entry.id, file.slice(payload + offset, payload + end, entry.type));
      offset = end;
    }
    check(offset === file.size - payload, '백업 파일의 전체 크기가 기록과 다릅니다.');
    for (const entry of manifest.files) {
      check(
        (await checksum(files.get(entry.id))) === entry.crc32,
        '원본 미디어 데이터가 손상되었습니다.',
      );
    }
    const fonts = [];
    for (const font of fontRecords.values())
      fonts.push(await CutSceneFonts.stage(font.name, files.get(font.id), font));
    const models = new Map();
    try {
      for (const model of modelRecords.values())
        models.set(model.id, await CutSceneModels.stage(model.name, files.get(model.id), model));
      return { project: manifest.project, files, fonts, models };
    } catch (error) {
      for (const staged of models.values()) CutSceneModels.release(staged);
      throw error;
    }
  }

  window.CutArchive = { pack, unpack };
})();
