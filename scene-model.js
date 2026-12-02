// Declarative scene format. Times are integer frames at the scene's own frame rate.
(() => {
  'use strict';
  const ranges = {
    blur: [0, 0.08],
    saturation: [0, 3],
    visible: [0, 1],
    x: [-8, 8],
    y: [-8, 8],
    w: [0.001, 8],
    h: [0.001, 8],
    rotation: [-3600, 3600],
    opacity: [0, 1],
    zoom: [1, 16],
    focusX: [0, 1],
    focusY: [0, 1],
    strength: [0, 1],
    progress: [0, 1],
    skewX: [-75, 75],
    scaleY: [0, 8],
    pivotY: [0, 1],
  };
  const defaults = {
    blur: 0,
    saturation: 1,
    visible: 1,
    x: 0.5,
    y: 0.5,
    w: 1,
    h: 1,
    rotation: 0,
    opacity: 1,
    zoom: 1,
    focusX: 0.5,
    focusY: 0.5,
    strength: 0.6,
    progress: 1,
    skewX: 0,
    scaleY: 1,
    pivotY: 0.5,
  };
  const properties = {
    group: ['layers', 'prerender'],
    media: ['assetId', 'sourceSeconds', 'fit', 'freeze'],
    scene3d: ['model', 'camera', 'parts', 'shadow'],
    rect: ['color'],
    text: ['text', 'size', 'color', 'font', 'weight', 'align', 'reveal', 'highlights', 'stroke',
      'strokeWidth', 'shadow', 'tracking', 'wordStep', 'distress', 'fontAsset'],
    distortion: ['mode', 'bands', 'speed', 'rgb', 'edge', 'tint'],
  };
  const bundledFonts = ['Song Myung', 'Black Han Sans', 'Pretendard', 'Galmuri Trailer'];
  const frame = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 216000;
  const check = (ok, path, reason) => {
    if (!ok) throw new Error(path + ' · ' + reason);
  };
  const between = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
  const color = (v) => typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v);
  const record = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
  function fields(obj, allowed, path) {
    check(record(obj), path, '객체가 필요합니다.');
    for (const key of Object.keys(obj))
      check(allowed.includes(key), path + '.' + key, '지원하지 않는 필드입니다.');
  }
  function partTiming(part) {
    const duration = part.duration ?? 10;
    const impact = part.impact ?? Math.max(1, Math.floor(duration * .55));
    const peak = part.peak ?? Math.max(impact + 1, Math.floor(duration * .8));
    return { impact, peak, duration };
  }
  function validate3D(layer, span, path, models) {
    check(typeof layer.model === 'string' && models.has(layer.model), path + '.model', '등록한 GLB 이름을 사용하세요.');
    const vector = v => Array.isArray(v) && v.length === 3 && v.every(n => between(n, -1e7, 1e7));
    const easing = v => ['hold', 'linear', 'in', 'out', 'spring'].includes(v);
    function checkCamera(pose, p) {
      for (const key of ['position', 'target'])
        if (key in pose) check(vector(pose[key]), p + '.' + key, '3차원 좌표 [x,y,z]가 필요합니다.');
      if ('fov' in pose) check(between(pose.fov, 1, 150), p + '.fov', '세로 화각은 1~150도입니다.');
    }
    if ('camera' in layer) {
      const camera = layer.camera, p = path + '.camera';
      fields(camera, ['position', 'target', 'fov', 'keys'], p);
      checkCamera(camera, p);
      if ('keys' in camera) {
        check(Array.isArray(camera.keys) && camera.keys.length <= 256, p, '카메라 키프레임 배열을 확인하세요.');
        let previous = -1;
        for (const k of camera.keys) {
          fields(k, ['f', 'position', 'target', 'fov', 'ease'], p + '.keys');
          check(frame(k.f) && k.f > previous && k.f < span && easing(k.ease ?? 'linear') &&
            ['position', 'target', 'fov'].some(key => key in k), p + '.keys', '카메라 키의 시각·값·보간을 확인하세요.');
          checkCamera(k, p + '.keys');
          previous = k.f;
        }
      }
    }
    if ('shadow' in layer)
      check(typeof layer.shadow === 'boolean', path + '.shadow', '바닥 그림자 사용 여부를 지정하세요.');
    if (!('parts' in layer)) return;
    check(Array.isArray(layer.parts) && layer.parts.length <= 160, path + '.parts', '부품은 최대 160개입니다.');
    const names = new Set(), available = models instanceof Map ? models.get(layer.model) : null;
    for (const [i, part] of layer.parts.entries()) {
      const p = path + '.parts[' + i + ']';
      fields(part, ['name', 'motion', 'in', 'impact', 'peak', 'duration', 'travel', 'scaleY', 'rebound', 'approach'], p);
      check(typeof part.name === 'string' && part.name.trim() && !names.has(part.name) &&
        (!available || available.has(part.name)), p + '.name', 'GLB에서 한 번만 나오는 부품 이름을 지정하세요.');
      names.add(part.name);
      const start = part.in ?? 0, motion = part.motion ?? 'show';
      check(frame(start) && start < span && ['show', 'drop', 'rise', 'unfold'].includes(motion),
        p, '부품의 등장 프레임과 동작을 확인하세요.');
      if (motion === 'show') {
        fields(part, ['name', 'in', 'motion'], p);
        continue;
      }
      const { impact, peak, duration } = partTiming(part);
      check(frame(impact) && frame(peak) && frame(duration) &&
        0 < impact && impact < peak && peak < duration && start + duration < span,
        p, '0 < impact < peak < duration 순서와 레이어 길이를 확인하세요.');
      check(between(part.travel ?? 1, 0, 1e7) && between(part.scaleY ?? .06, 0, 8) &&
        between(part.rebound ?? .05, 0, 1e7) && easing(part.approach ?? 'linear'),
        p, '이동 거리·펼침 배율·반동·보간을 확인하세요.');
    }
  }
  function validate(scene, mediaIds, fontNames = new Set(), models = new Set()) {
    fields(scene, ['version', 'name', 'fps', 'startFrame', 'frames', 'layers', 'trimIn', 'trimOut'], 'scene');
    check(
      scene.version === 1 && [24, 30, 60].includes(scene.fps),
      'scene',
      'version 1과 fps 24/30/60을 사용하세요.',
    );
    check(
      typeof scene.name === 'string' && scene.name.trim() && scene.name.length <= 120,
      'name',
      '1~120자 이름이 필요합니다.',
    );
    check(
      frame(scene.startFrame) &&
        frame(scene.frames) &&
        scene.frames > 0 &&
        frame(scene.startFrame + scene.frames),
      'frames',
      '장면 시작과 길이는 유효한 정수 프레임이어야 합니다.',
    );
    check(
      frame(scene.trimIn ?? 0) &&
        frame(scene.trimOut ?? scene.frames) &&
        (scene.trimIn ?? 0) < (scene.trimOut ?? scene.frames) &&
        (scene.trimOut ?? scene.frames) <= scene.frames,
      'trimIn/trimOut',
      '장면 안의 유효한 프레임 구간이 필요합니다.',
    );
    const ids = new Set();
    function visit(layers, depth, parentFrames, path) {
      check(
        Array.isArray(layers) && layers.length > 0 && depth <= 5,
        path,
        '비어 있지 않은 레이어 배열과 최대 5단계 그룹이 필요합니다.',
      );
      for (const [i, l] of layers.entries()) {
        const p = path + '[' + i + ']';
        check(record(l) && Object.hasOwn(properties, l.type), p, '지원하지 않는 레이어 종류입니다.');
        fields(
          l,
          ['id', 'type', 'in', 'out', 'mask', 'keys', ...(l.type === 'distortion' ? [] : ['localMask', 'wipe']),
            ...Object.keys(ranges), ...properties[l.type]],
          p,
        );
        check(
          typeof l.id === 'string' && l.id.length <= 90 && l.id.trim() && !ids.has(l.id) && ids.size < 160,
          p,
          '고유한 레이어 ID가 필요합니다 (최대 160개).',
        );
        ids.add(l.id);
        const start = l.in ?? 0,
          end = l.out ?? parentFrames;
        check(
          frame(start) && frame(end) && start < end && end <= parentFrames,
          p,
          'in/out 범위가 부모 구간을 벗어났습니다.',
        );
        for (const [k, [lo, hi]] of Object.entries(ranges))
          if (k in l) check(between(l[k], lo, hi), p + '.' + k, '값의 범위를 확인하세요.');
        for (const field of ['mask', 'localMask']) {
          if (!(field in l)) continue;
          check(
            Array.isArray(l[field]) &&
              l[field].length >= 3 &&
              l[field].length <= 32 &&
              l[field].every(
                (pt) => Array.isArray(pt) && pt.length === 2 && pt.every((v) => between(v, -2, 3)),
              ),
            p + '.' + field,
            '다각형 꼭짓점 [x,y] 세 개 이상이 필요합니다.',
          );
        }
        if ('wipe' in l)
          check(['left', 'right', 'up', 'down'].includes(l.wipe), p + '.wipe', '공개를 시작할 가장자리를 선택하세요.');
        if ('keys' in l) {
          fields(l.keys, Object.keys(ranges), p + '.keys');
          for (const [prop, keys] of Object.entries(l.keys)) {
            check(Array.isArray(keys) && keys.length <= 256, p, '키프레임 배열을 확인하세요.');
            let prev = -1;
            for (const k of keys) {
              fields(k, ['f', 'v', 'ease'], p + '.keys.' + prop);
              check(
                frame(k.f) &&
                  k.f > prev &&
                  k.f < end - start &&
                  between(k.v, ...ranges[prop]) &&
                  ['linear', 'hold', 'out', 'in', 'spring'].includes(k.ease ?? 'linear'),
                p + '.keys.' + prop,
                '시각·값·보간을 확인하세요.',
              );
              prev = k.f;
            }
          }
        }
        if (l.type === 'media') {
          check(mediaIds.has(l.assetId), p + '.assetId', '시각 미디어를 먼저 가져오세요.');
          check(
            between(l.sourceSeconds ?? 0, 0, 86400) &&
              ['contain', 'cover'].includes(l.fit ?? 'cover') &&
              (!('freeze' in l) || typeof l.freeze === 'boolean'),
            p,
            '소재 재생 설정을 확인하세요.',
          );
        }
        if (l.type === 'scene3d') validate3D(l, end - start, p, models);
        if ('color' in l) check(color(l.color), p, '색상은 #RRGGBB 또는 #RRGGBBAA 형식입니다.');
        if (l.type === 'text') {
          if ('fontAsset' in l) check(fontNames.has(l.fontAsset), p + '.fontAsset', '프로젝트에 등록한 글꼴 이름을 사용하세요.');
          const chars = typeof l.text === 'string' ? Array.from(l.text) : [];
          check(
            chars.length &&
              chars.length <= 2000 &&
              between(l.size ?? 0.12, 0.005, 2) &&
              ['left', 'center', 'right'].includes(l.align ?? 'center') &&
              ['sans-serif', 'serif', 'monospace', ...bundledFonts].includes(l.font ?? 'sans-serif') &&
              [400, 700, 900].includes(l.weight ?? 900),
            p,
            '문구·크기·정렬·서체를 확인하세요.',
          );
          if ('stroke' in l) check(color(l.stroke), p + '.stroke', '색상을 확인하세요.');
          if ('strokeWidth' in l) check(between(l.strokeWidth, 0, 1), p + '.strokeWidth', '0~1em을 사용하세요.');
          if ('tracking' in l) check(between(l.tracking, -0.5, 2), p + '.tracking', '−0.5~2em을 사용하세요.');
          if ('wordStep' in l) check(frame(l.wordStep), p + '.wordStep', '단어 사이의 정수 프레임 간격을 사용하세요.');
          if ('distress' in l) check(between(l.distress, 0, 1), p + '.distress', '0~1의 질감 강도를 사용하세요.');
          if ('shadow' in l) {
            fields(l.shadow, ['color', 'x', 'y', 'blur'], p + '.shadow');
            check(color(l.shadow.color) && between(l.shadow.x ?? 0, -2, 2) &&
              between(l.shadow.y ?? 0, -2, 2) && between(l.shadow.blur ?? 0, 0, 2),
              p + '.shadow', '색상과 em 단위 그림자 오프셋(−2~2), 흐림(0~2)을 확인하세요.');
          }
          if ('reveal' in l) check(frame(l.reveal), p + '.reveal', '완전히 나타날 때까지의 프레임 수입니다.');
          if ('highlights' in l) {
            check(
              Array.isArray(l.highlights) && l.highlights.length <= 64,
              p,
              '강조 구간은 최대 64개입니다.',
            );
            for (const run of l.highlights) {
              fields(run, ['from', 'to', 'at', 'color'], p + '.highlights');
              check(
                frame(run.from) &&
                  frame(run.to) &&
                  run.from < run.to &&
                  run.to <= chars.length &&
                  frame(run.at) &&
                  run.at < end - start &&
                  color(run.color),
                p + '.highlights',
                '문자 범위·색상·시점을 확인하세요.',
              );
            }
          }
        }
        if (l.type === 'distortion')
          check(
            ['bands', 'wave', 'rgb', 'slices'].includes(l.mode) &&
              Number.isInteger(l.bands ?? 24) &&
              between(l.bands ?? 24, 2, 160) &&
              between(l.speed ?? 1, 0, 12) &&
              between(l.rgb ?? 0, 0, 1) &&
              ['transparent', 'extend'].includes(l.edge ?? 'extend') &&
              (!('tint' in l) || color(l.tint)),
            p,
            '왜곡 종류·띠 수·속도·색 분리 강도를 확인하세요.',
          );
        if (l.type === 'group') {
          if ('prerender' in l) check(typeof l.prerender === 'boolean', p + '.prerender', '불리언 값을 사용하세요.');
          visit(l.layers, depth + 1, end - start, p + '.layers');
        }
      }
    }
    visit(scene.layers, 1, scene.frames, 'layers');
    return scene;
  }
  function value(l, k, f) {
    let from = { f: 0, v: l[k] ?? defaults[k] };
    for (const key of l.keys?.[k] ?? []) {
      if (key.f > f) {
        let t = (f - from.f) / (key.f - from.f);
        if (key.ease === 'hold') t = 0;
        if (key.ease === 'out') t = 1 - (1 - t) ** 3;
        if (key.ease === 'in') t *= t;
        if (key.ease === 'spring') {
          // Damped oscillation with an exact final value at t=1.
          t = 1 - (1 - t) ** 3 * Math.cos(t * Math.PI * 3);
          return Math.max(ranges[k][0], Math.min(ranges[k][1], from.v + (key.v - from.v) * t));
        }
        return from.v + (key.v - from.v) * t;
      }
      from = key;
    }
    return from.v;
  }
  function* active(layers, f) {
    for (const l of layers) {
      if (f < (l.in ?? 0) || f >= (l.out ?? Infinity)) continue;
      yield [l, f - (l.in ?? 0)];
    }
  }
  function horizon(project, fallback = 0) {
    return project.effects.reduce((end, e) => (e.type === 'scene' ? Math.max(end, e.end) : end), fallback);
  }
  window.CutScene = Object.freeze({ validate, value, active, horizon, ranges, properties, bundledFonts, partTiming });
})();
