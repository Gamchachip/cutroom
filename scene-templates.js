(() => {
  'use strict';
  const names = {
    reveal: '부분 공개',
    panels: '4분할 인물 소개',
    nameplate: '대각 이름표',
    typography: '이중 타이포',
    logo: '로고 공개',
    wave: '물결 엔딩',
    assembly: '오브젝트 순차 배치',
  };
  const black = { id: 'matte', type: 'rect', color: '#0c1017' };
  const accent = '#e64173';
  const paneColors = ['#5a304e', '#244e66', '#5c493e', '#35485a'];
  // Expand a chat placement into ordinary editable media keyframes. All coordinates are
  // local to the parent; the input x/y identify the final resting position.
  function placeObject(spec, parentFrames) {
    const { motion, duration = 10, impact = Math.max(1, Math.floor(duration * .55)),
      peak = Math.max(impact + 1, Math.floor(duration * .8)), travel = .38,
      rebound = motion === 'unfold' ? .1 : .035, approach = motion === 'drop' ? 'linear' : 'out', ...layer } = spec;
    const span = (layer.out ?? parentFrames) - (layer.in ?? 0);
    if (!['drop','rise','unfold'].includes(motion) || !Number.isInteger(duration) ||
        !Number.isInteger(impact) || !Number.isInteger(peak) || !(0 < impact && impact < peak && peak < duration && duration < span))
      throw new Error('오브젝트 동작과 프레임 범위를 확인하세요 (0 < impact < peak < duration < 레이어 길이).');
    if (!Number.isFinite(travel) || travel < 0 || travel > 4 || !Number.isFinite(rebound) || rebound < 0 || rebound > 1)
      throw new Error('오브젝트 이동 거리와 반동 크기를 확인하세요.');
    const unfolding = motion === 'unfold';
    const prop = unfolding ? 'scaleY' : 'y';
    if (layer.keys?.[prop]) throw new Error('배치 동작과 같은 속성에 중복 키프레임이 있습니다.');
    const rest = unfolding ? 1 : (layer.y ?? .5);
    const sign = motion === 'rise' ? -1 : 1;
    const initial = unfolding ? (layer.scaleY ?? .06) : rest - sign * travel;
    const frames = [
      { f: impact, v: rest, ease: approach },
      { f: peak, v: unfolding ? rest + rebound : rest - Math.abs(rebound), ease: 'out' },
      { f: duration, v: rest, ease: 'linear' },
    ];
    const result = { fit: 'contain', ...layer, type:'media', [prop]: initial,
      keys: { ...layer.keys, [prop]: frames } };
    if (unfolding) result.pivotY = layer.pivotY ?? 1;
    return result;
  }
  function template(kind, mediaIds = [], startFrame = 0) {
    if (!Object.hasOwn(names, kind)) throw new Error('알 수 없는 장면 템플릿입니다.');
    const image = (id, i, layout = {}) => {
      const assetId = mediaIds.length ? mediaIds[i % mediaIds.length] : null;
      return assetId
        ? { id, type: 'media', assetId, ...layout }
        : { id, type: 'rect', color: paneColors[i % 4], ...layout };
    };
    const title = (id, text, layout = {}) => ({
      id,
      type: 'text',
      text,
      color: '#ffffff',
      stroke: '#18151e',
      size: 0.115,
      ...layout,
    });
    const key = (f, v, ease = 'out') => ({ f, v, ease });
    let layers;
    switch (kind) {
      case 'assembly': {
        layers = [image('stage', 0)];
        const props = mediaIds.slice(1, 9);
        props.forEach((assetId, i) => {
          layers.push(placeObject({ id: 'object-' + (i + 1), assetId,
            motion: ['drop','rise','unfold'][i % 3], in: 4 + i * 4, duration: 10,
            x: (i + 1) / (props.length + 1), y: .61, w: Math.min(.24,.9 / props.length), h:.32 }, 90));
        });
        layers.push(title('heading', '파일을 배치하라', { y:.22, font:'Black Han Sans', weight:400, skewX:-11, wordStep:4 }));
        break;
      }
      case 'reveal':
        layers = [
          black,
          image('subject', 0, {
            mask: [
              [0, 0.31],
              [1, 0.31],
              [1, 0.69],
              [0, 0.69],
            ],
            zoom: 1.6,
            focusX: 0.1,
            keys: { focusX: [key(86, 0.9, 'linear')] },
          }),
        ];
        break;
      case 'panels': {
        const panels = [];
        for (let i = 0; i < 4; i++) {
          const a = i / 4,
            b = (i + 1) / 4;
          panels.push(
            image('panel-' + (i + 1), i, {
              x: (a + b) / 2,
              w: 0.37,
              mask: [
                [a - 0.04, 0],
                [b - 0.04, 0],
                [b + 0.04, 1],
                [a + 0.04, 1],
              ],
              zoom: 1.08,
            }),
          );
          if (i < 3)
            panels.push({
              id: 'divider-' + i,
              type: 'rect',
              color: accent,
              mask: [
                [b - 0.046, 0],
                [b - 0.034, 0],
                [b + 0.046, 1],
                [b + 0.034, 1],
              ],
            });
        }
        layers = [
          black,
          {
            id: 'portraits',
            type: 'group',
            layers: [
              ...panels,
              { id: 'signal', type: 'distortion', mode: 'bands', in: 1, out: 8, bands: 26, rgb: 0.8 },
            ],
          },
          title('heading', '등장인물', { in: 8, y: 0.68 }),
        ];
        break;
      }
      case 'nameplate':
        layers = [
          image('portrait', 0),
          {
            id: 'nameplate',
            type: 'group',
            in: 8,
            x: -0.6,
            y: 0.76,
            w: 0.77,
            h: 0.19,
            rotation: -5,
            keys: { x: [key(10, 0.48)] },
            layers: [
              { id: 'ribbon', type: 'rect', color: accent },
              title('name', '이름', { size: 0.52 }),
              { id: 'underline', type: 'rect', y: 0.96, h: 0.045, color: '#ffffff' },
            ],
          },
        ];
        break;
      case 'typography':
        layers = [
          title('decoration', 'SIGNAL', {
            size: 0.34,
            x: -0.2,
            color: '#db3659',
            opacity: 0.62,
            keys: { x: [key(20, 0.6), key(50, 1.3, 'linear')] },
          }),
          title('heading', '신호를 확인하라', {
            size: 0.15,
            reveal: 14,
            highlights: [{ from: 4, to: 8, at: 21, color: accent }],
          }),
        ];
        break;
      case 'logo':
        layers = [
          black,
          image('background', 0, { keys: { opacity: [key(24, 1), key(66, 0)] } }),
          mediaIds[1]
            ? {
                id: 'logo',
                type: 'media',
                assetId: mediaIds[1],
                fit: 'contain',
                w: 0.58,
                h: 0.35,
                opacity: 0,
                keys: { opacity: [key(28, 1)] },
              }
            : title('logo', '게임 제목', { opacity: 0, keys: { opacity: [key(28, 1)] } }),
        ];
        break;
      case 'wave':
        layers = [
          {
            id: 'closing-wave',
            type: 'distortion',
            mode: 'wave',
            out: 8,
            bands: 30,
            strength: 0.8,
            rgb: 0.3,
          },
          { ...black, in: 8 },
          title('end-title', '게임 제목', { in: 8 }),
          title('release', '출시 예정', { in: 14, y: 0.68, size: 0.05 }),
        ];
        break;
    }
    return structuredClone({ version: 1, name: names[kind], fps: 30, startFrame, frames: 90, layers });
  }
  window.CutSceneTemplates = Object.freeze({ names, template, placeObject });
})();
