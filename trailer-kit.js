(() => {
  'use strict';
  const captions = {
    'chapter-impact': {
      label: '중앙 챕터 카드',
      usage: '플레이 사이에 짧은 행동 문구',
      text: '파일 타워를 세워라',
      sample: '세워라',
      color: '#e3d9f4',
      x: 0.5,
      y: 0.5,
      seconds: 1.4,
    },
    'feature-strip': {
      label: '하단 특징 띠',
      usage: '플레이 위에 수치·특징 한 줄',
      text: '밀려오는 바이러스',
      sample: '웨이브 30',
      color: '#e4def3',
      x: 0.5,
      y: 0.89,
      seconds: 1.9,
    },
    'end-lockup': {
      label: '엔딩 타이틀',
      usage: '게임명과 보조 문구',
      text: 'FileTowerDefence\n파일 타워 디펜스',
      sample: 'DEFENCE',
      color: '#fae4ef',
      x: 0.62,
      y: 0.67,
      seconds: 2.65,
    },
    'desktop-copy': {
      label: '데스크톱 트레일러 자막',
      usage: '게임 화면 위에 차례로 뜨는 픽셀 문구',
      text: 'YOUR FILES\nARE TOWERS',
      sample: 'TOWERS',
      color: '#f5d38e',
      x: 0.5,
      y: 0.76,
      seconds: 2.5,
    },
  };

  const legacy = {
    'win98-dialog': ['chapter-impact', '#367bb1', 0.76],
    'win98-alert': ['feature-strip', '#ffd452', 0.73],
    'win98-terminal': ['end-lockup', '#a4f39a', 0.74],
  };
  function migrateCaptions(project) {
    let changed = false;
    for (const e of project.effects || []) {
      if (e.type !== 'caption' || !Object.hasOwn(legacy, e.preset)) continue;
      const [key, oldColor, oldY] = legacy[e.preset],
        style = captions[key];
      e.preset = key;
      if (!e.color || e.color.toLowerCase() === oldColor) e.color = style.color;
      if (e.y == null || e.y === oldY) e.y = style.y;
      if (e.x == null || e.x === 0.5) e.x = style.x;
      changed = true;
    }
    return changed;
  }
  function caption(preset, start, end, text) {
    const style = captions[preset];
    return {
      id: crypto.randomUUID(),
      type: 'caption',
      preset,
      start,
      end,
      text: text ?? style?.text ?? '여기에 자막을 입력하세요',
      color: style?.color ?? '#ffffff',
      x: style?.x ?? 0.5,
      y: style?.y ?? 0.82,
      intensity: 1,
    };
  }
  const featureText = [
    '파일 아이콘이 곧 타워',
    '압축으로 만드는 특수 파일',
    '보스마다 다른 방해 패턴',
    '업그레이드 · 새 파일 해금',
  ];
  const waveText = [
    '파일 아이콘이 곧 타워',
    '줄지어 몰려오는 바이러스',
    '길목에 모이는 화력',
    '웨이브 50 · 집중 포화',
  ];
  function waveExample(project) {
    return (
      project.clips.length === 3 &&
      project.clips.every(
        (clip, i) =>
          project.media.some(
            (m) => m.id === clip.assetId && m.demo === ['ftd-wave20', 'ftd-wave30', 'ftd-wave50'][i],
          ) &&
          Math.abs(clip.duration - 5) < 0.04 &&
          !clip.sourceStart,
      )
    );
  }
  function addFeatures(project) {
    const total = project.clips.reduce((sum, c) => sum + c.duration, 0);
    if (total < 4) return 0;
    const subs = project.effects.filter((e) => e.type === 'caption');
    const strips = subs.filter((e) => e.preset === 'feature-strip');
    if (strips.length >= 4) return 0;
    const demo = waveExample(project);
    const from = subs.find((e) => e.trailerCue === 'mission')?.end ?? 0;
    const to = subs.find((e) => e.trailerCue === 'title')?.start ?? total;
    const cell = (to - from) / 4;
    if (cell <= 0) return 0;
    const targets = demo
      ? [2.7, 5.13, 7.56, 10.32]
      : Array.from({ length: 4 }, (_, i) => from + (i + 0.12) * cell);
    const length = demo ? 1.76 : Math.min(2.6, Math.max(1.28, cell * 0.75));
    const slots = new Set([0, 1, 2, 3]);
    for (const s of strips) {
      const key = targets.findIndex((_, i) => s.trailerCue === 'feature-' + (i + 1));
      const nearest = [...slots].sort(
        (i, j) => Math.abs(targets[i] - s.start) - Math.abs(targets[j] - s.start),
      )[0];
      slots.delete(slots.has(key) ? key : nearest);
    }
    let count = 0;
    for (const slot of slots) {
      const busy = subs.filter((e) => e.end > from && e.start < to).sort((a, b) => a.start - b.start);
      const gaps = [];
      let cursor = from + 0.16;
      for (const e of busy) {
        if (e.start - 0.18 > cursor) gaps.push([cursor, e.start - 0.18]);
        cursor = Math.max(cursor, e.end + 0.18);
      }
      gaps.push([cursor, to - 0.16]);
      const options = gaps
        .filter(([a, b]) => b - a >= 1.18)
        .map(([a, b]) => {
          const span = Math.min(length, b - a);
          const start = Math.max(a, Math.min(b - span, targets[slot]));
          return {
            start,
            end: start + span,
            score: Math.abs(start - targets[slot]) + (length - span) * 2,
          };
        });
      options.sort((a, b) => a.score - b.score);
      if (!options.length) continue;
      const { start, end } = options[0];
      const e = caption('feature-strip', start, end, (demo ? waveText : featureText)[slot]);
      e.trailerCue = 'feature-' + (slot + 1);
      project.effects.push(e);
      subs.push(e);
      count++;
    }
    return count;
  }

  function arrange(project) {
    let total = 0;
    const rows = project.clips.map((clip) => {
      const start = total;
      total += clip.duration;
      return { clip, start };
    });
    if (!total) return 0;
    const added = [];
    function cue(key, preset, start, end) {
      if (
        end - start < 0.12 ||
        project.effects.some(
          (e) => e.trailerCue === key || (e.type === 'caption' && e.start < end && e.end > start),
        )
      )
        return;
      const e = caption(preset, start, end);
      e.trailerCue = key;
      added.push(e);
      project.effects.push(e);
    }
    if (total >= 4) {
      const start = waveExample(project) ? 1.0 : Math.min(2.4, total * 0.17);
      cue(
        'mission',
        'chapter-impact',
        start,
        Math.min(start + captions['chapter-impact'].seconds, total * 0.4),
      );
    }
    cue(
      'title',
      'end-lockup',
      Math.max(0, total - Math.min(captions['end-lockup'].seconds, total * 0.36)),
      total,
    );
    const joins =
      rows.length >= 4
        ? [
            [Math.floor(rows.length / 2), 'crt-glitch'],
            [rows.length - 1, 'crt-power'],
          ]
        : rows.length >= 2
          ? [[rows.length - 1, 'crt-glitch']]
          : [];
    for (const [i, preset] of joins) {
      const id = rows[i].clip.id,
        key = 'cut-' + preset;
      if (
        project.effects.some(
          (e) => e.trailerCue === key || (e.type === 'transition' && e.targetClipId === id),
        )
      )
        continue;
      const e = {
        id: crypto.randomUUID(),
        type: 'transition',
        preset,
        targetClipId: id,
        trailerCue: key,
        transitionDuration: preset === 'crt-power' ? 0.5 : 0.28,
        intensity: 0.78,
      };
      added.push(e);
      project.effects.push(e);
    }
    CutTimeline.reconcileTransitions(project);
    return added.length + addFeatures(project);
  }
  window.TrailerKit = { captions, caption, arrange, addFeatures, migrateCaptions };
})();
