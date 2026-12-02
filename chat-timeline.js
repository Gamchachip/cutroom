(() => {
  'use strict';
  const ai = () => window.CUTROOM_AI;
  const layouts = new Set(['clean', ...Object.keys(CutSceneTemplates.names)]);
  const uid = () => crypto.randomUUID();
  function requireValue(condition, message) {
    if (!condition) throw new Error(message);
  }
  function context(project) {
    const state = ai().context();
    const media = state.media
      .filter((m) => m.kind !== 'audio')
      .map((m, i) => ({ ...m, alias: 'M' + (i + 1) }));
    const clips = state.clips.map((c, i) => ({
      ...c,
      alias: 'C' + (i + 1),
      source: media.find((m) => m.id === c.assetId)?.alias,
      settings: project.clips[i].chatShot ?? null,
    }));
    return { media, clips, fonts: state.fonts ?? [], models: state.models ?? [],
      project: state.project, aspect: state.aspect, reference: state.reference };
  }
  // Change all template-local times together, including nested groups with their own clock.
  function retime(layers, oldSpan, newSpan) {
    for (const layer of layers) {
      const convert = (f) => Math.round((f * newSpan) / oldSpan);
      const oldIn = layer.in ?? 0,
        oldOut = layer.out ?? oldSpan;
      const start = Math.min(newSpan - 1, convert(oldIn)),
        end = Math.max(start + 1, convert(oldOut));
      if ('in' in layer) layer.in = start;
      if ('out' in layer) layer.out = end;
      const span = end - start;
      const local = (f) => Math.min(span - 1, Math.round((f * span) / (oldOut - oldIn)));
      for (const [prop, keys] of Object.entries(layer.keys ?? {})) {
        const unique = new Map(keys.map((k) => [local(k.f), { ...k, f: local(k.f) }]));
        layer.keys[prop] = [...unique.values()];
      }
      if (layer.reveal) layer.reveal = local(layer.reveal);
      if (layer.wordStep) layer.wordStep = Math.max(1, local(layer.wordStep));
      if (layer.highlights)
        layer.highlights.forEach((h) => {
          h.at = local(h.at);
        });
      if (layer.layers) retime(layer.layers, oldOut - oldIn, span);
    }
  }
  function shotFrom(spec, materials, clipId, fontNames, modelNodes) {
    const media = (alias) => {
      const m = materials.find((a) => a.alias === alias);
      requireValue(m, '소재 ID를 확인하세요: ' + alias);
      return m;
    };
    const source = media(spec.source);
    const frames = spec.frames;
    requireValue(Number.isInteger(frames) && frames > 0 && frames <= 18000, '컷 길이가 범위를 벗어났습니다.');
    requireValue(
      Number.isFinite(spec.sourceSeconds) &&
        spec.sourceSeconds >= 0 &&
        spec.sourceSeconds + frames / 30 <= source.duration + 0.035,
      '원본 구간이 ' + spec.source + ' 길이를 벗어났습니다.',
    );
    requireValue(
      layouts.has(spec.layout) && typeof spec.title === 'string' && /^#[0-9a-f]{6}$/i.test(spec.accent),
      '연출·제목·색상 설정을 확인하세요.',
    );
    requireValue(
      ['none', 'wave', 'bands', 'rgb', 'slices'].includes(spec.distortion) &&
        Number.isInteger(spec.distortionFrames) &&
        spec.distortionFrames >= 0 &&
        spec.distortionFrames <= frames,
      '왜곡 구간을 확인하세요.',
    );
    requireValue(Number.isFinite(spec.volume) && spec.volume >= 0 && spec.volume <= 1, '음량을 확인하세요.');
    // Snap a rounding-sized overrun back into the real source, including for archive restoration.
    const span = Math.min(frames / 30, source.duration);
    const from = Math.min(spec.sourceSeconds, Math.max(0, source.duration - span));
    const clip = {
      id: clipId,
      assetId: source.id,
      sourceStart: from,
      duration: span,
      volume: spec.volume,
      chatShot: structuredClone(spec),
    };
    const panels = spec.panelSources.map((alias) => media(alias).id);
    const input = spec.layout === 'assembly' ? [source.id, ...panels]
      : spec.layout === 'panels' && panels.length ? panels : [source.id];
    const scene =
      spec.layout === 'clean'
        ? { version: 1, name: '컷', fps: 30, startFrame: 0, frames, layers: [] }
        : CutSceneTemplates.template(spec.layout, input, 0);
    if (spec.layout !== 'clean') retime(scene.layers, scene.frames, frames);
    scene.frames = frames;
    scene.name = (spec.title || CutSceneTemplates.names[spec.layout] || '컷').slice(0, 120);
    function customize(layers) {
      return layers
        .filter((l) => l.type !== 'text' || spec.title)
        .map((l) => {
          if (l.type === 'media') l.sourceSeconds = l.assetId === source.id ? from : 0;
          if (l.type === 'text') {
            l.text = spec.title;
            if (l.highlights) {
              const n = Array.from(l.text).length;
              l.highlights = [
                {
                  from: Math.max(0, n - 2),
                  to: n,
                  at: Math.min(frames - 1, l.highlights[0].at),
                  color: spec.accent,
                },
              ];
            }
            if (l.id === 'decoration') l.color = spec.accent;
          }
          if (l.color === '#e64173') l.color = spec.accent;
          if (l.layers) l.layers = customize(l.layers);
          return l;
        })
        .filter((l) => l.type !== 'group' || l.layers.length);
    }
    scene.layers = customize(scene.layers).filter((l) => l.id !== 'release');
    if (spec.layout === 'clean' && spec.title)
      scene.layers.push({
        id: 'heading',
        type: 'text',
        text: spec.title,
        size: 0.09,
        y: 0.78,
        color: spec.accent,
        stroke: '#141419',
      });
    if (spec.distortion !== 'none' && spec.distortionFrames)
      scene.layers.unshift({
        id: 'cut-signal',
        type: 'distortion',
        mode: spec.distortion,
        out: spec.distortionFrames,
        strength: 0.65,
        rgb: 0.48,
      });
    // Put the pulse after the footage and before the text so opaque footage cannot hide it.
    if (scene.layers[0]?.id === 'cut-signal') {
      const pulse = scene.layers.shift(),
        i = scene.layers.findIndex((l) => l.type === 'text');
      scene.layers.splice(i < 0 ? scene.layers.length : i, 0, pulse);
    }
    const legacy = JSON.parse(spec.extraLayersJson || '[]');
    requireValue(!(spec.layers && legacy.length), 'layers와 extraLayersJson 중 하나로 레이어를 전달하세요.');
    const extra = spec.layers ?? legacy;
    requireValue(Array.isArray(extra), '추가 레이어는 배열이어야 합니다.');
    function resolveLayers(list, parentFrames) {
      return list.map((item) => {
        const l = item.type === 'object' ? CutSceneTemplates.placeObject(item, parentFrames) : { ...item };
        if (l.type === 'media') l.assetId = media(l.assetId).id;
        if (l.type === 'group') l.layers = resolveLayers(l.layers, (l.out ?? parentFrames) - (l.in ?? 0));
        return l;
      });
    }
    scene.layers.push(...resolveLayers(extra, frames));
    if (!scene.layers.length) return { clip, effect: null };
    CutScene.validate(scene, new Set(materials.map((m) => m.id)), fontNames, modelNodes);
    return {
      clip,
      effect: {
        id: uid(),
        type: 'scene',
        preset: 'composition',
        scene,
        sourceStart: 0,
        chatClipId: clip.id,
        start: 0,
        end: span,
      },
    };
  }
  function plan(project, brief, reply, request) {
    requireValue(
      ['cut', 'revise', 'answer'].includes(reply.action) &&
        typeof reply.message === 'string' &&
        Array.isArray(reply.shots) &&
        Array.isArray(reply.observations) &&
        reply.observations.every((s) => typeof s === 'string'),
      'AI 응답 형식을 확인할 수 없습니다.',
    );
    const turn = { request, reply: reply.message, observations: reply.observations };
    const chatHistory = [...(project.chatHistory ?? []).slice(-11), turn];
    if (reply.action === 'answer') return { chatHistory };
    requireValue(reply.shots.length > 0 && reply.shots.length <= 180, '편집할 컷 목록을 확인하세요.');
    const revise = reply.action === 'revise',
      changes = new Map(),
      built = [];
    const fontNames = new Set((project.sceneFonts ?? []).map(font => font.name));
    const modelNodes = new Map((brief.models ?? []).map(model => [model.name, new Set(model.nodes)]));
    for (const s of reply.shots) {
      const target = revise ? brief.clips.find((c) => c.alias === s.target) : null;
      requireValue(!revise || (target && !changes.has(target.id)), '수정할 컷 ID가 없거나 중복됐습니다.');
      const shot = shotFrom(s, brief.media, target?.id ?? uid(), fontNames, modelNodes);
      built.push(shot);
      changes.set(shot.clip.id, shot);
    }
    const clips = revise ? project.clips.map((c) => changes.get(c.id)?.clip ?? c) : built.map((s) => s.clip);
    let total = 0;
    const starts = new Map(
      clips.map((c) => {
        const start = total;
        total += c.duration;
        return [c.id, start];
      }),
    );
    const effects = [];
    function remap(t) {
      const old = brief.clips.find((c) => t >= c.start && t < c.end);
      if (!old) return Math.min(t, total);
      return (
        starts.get(old.id) +
        Math.min(t - old.start, changes.get(old.id)?.clip.duration ?? old.end - old.start)
      );
    }
    if (revise)
      for (const e of project.effects) {
        if (changes.has(e.chatClipId)) continue;
        const a = remap(e.start),
          b = remap(Math.max(e.start, e.end - 1e-7)) + 1e-7;
        if (b > a + 0.009) effects.push({ ...e, start: a, end: Math.min(total, b) });
      }
    for (const { clip, effect } of built)
      if (effect) {
        effect.start = starts.get(clip.id);
        effect.end = effect.start + clip.duration;
        effect.scene.startFrame = Math.round(effect.start * 30);
        effects.push(effect);
      }
    // Keep existing music/voice where it fits the edited running time.
    const audio = project.audio
      .filter((c) => c.start < total)
      .map((c) => ({ ...c, duration: Math.min(c.duration, total - c.start) }));
    const markers = revise
      ? project.markers.map((m) => ({ ...m, time: remap(m.time) })).filter((m) => m.time <= total)
      : [];
    return { clips, effects, audio, markers, chatHistory };
  }
  window.CutChatTimeline = Object.freeze({ context, plan });
})();
