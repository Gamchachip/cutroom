(() => {
  'use strict';

  const EPS = 1e-7;
  const MIN_ITEM = 0.01;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const idsOf = (ids) => new Set(typeof ids === 'string' ? [ids] : ids);
  const copy = (item) => ({ ...structuredClone(item), id: crypto.randomUUID() });

  // Lead is the proportion of the transition played before the cut.
  const transitionPresets = {
    'fade-black': { name: '페이드 아웃 → 인', lead: 0.5 },
    'fade-out': { name: '페이드 아웃', lead: 1 },
    'fade-in': { name: '페이드 인', lead: 0 },
    'fade-white': { name: '화이트 플래시', lead: 0.5 },
    'crt-power': { name: 'CRT 전원 꺼짐·켜짐', lead: 0.5 },
    'crt-roll': { name: 'CRT 수직 롤', lead: 0.5 },
    'crt-glitch': { name: 'CRT 신호 글리치', lead: 0.5 },
    'crt-sync-break': { name: 'CRT 채널 전환 · 지지직', lead: 0.5 },
    'zoom-through': { name: '줌 스루', lead: 0.5 },
    dissolve: { name: '디졸브', lead: 1, blend: true },
    wipe: { name: '와이프', lead: 1, blend: true },
    dip: { name: '암전 전환', lead: 1, blend: true },
  };
  const transitionLead = (preset) => transitionPresets[preset]?.lead ?? 1;
  const cutTime = (e) => e.start + (e.end - e.start) * transitionLead(e.preset);
  function transitionWindow(preset, cut, before, after, requested) {
    const lead = transitionLead(preset);
    const duration = Math.min(
      requested,
      lead ? before / lead : Infinity,
      lead < 1 ? after / (1 - lead) : Infinity,
    );
    return { start: cut - duration * lead, end: cut + duration * (1 - lead) };
  }

  function rowsOf(project) {
    let time = 0;
    return project.clips.map((clip) => {
      const start = time;
      time += clip.duration;
      return { clip, start, end: time };
    });
  }

  function horizon(project, rows) {
    return (project.audio || []).reduce(
      (end, audio) => Math.max(end, audio.start + audio.duration),
      CutScene.horizon(project,rows.at(-1)?.end || 0),
    );
  }

  function reconcileTransitions(project) {
    const rows = rowsOf(project);
    const cuts = new Map();
    project.effects = project.effects.filter((effect) => {
      if (effect.type !== 'transition') return true;
      const cut = effect.targetClipId
        ? rows.findIndex((row) => row.clip.id === effect.targetClipId)
        : rows.findIndex((row) => Math.abs(row.start - cutTime(effect)) < 0.01);
      if (cut < 1) return false;
      const requested = effect.transitionDuration ?? effect.end - effect.start;
      if (!(requested > EPS)) return false;
      effect.targetClipId = rows[cut].clip.id;
      effect.transitionDuration = requested;
      Object.assign(
        effect,
        transitionWindow(
          effect.preset,
          rows[cut].start,
          rows[cut - 1].clip.duration,
          rows[cut].clip.duration,
          requested,
        ),
      );
      cuts.set(cut, { effect, scale: 1 });
      return true;
    });
    // Adjacent transitions share the middle shot. Shorten them proportionally when they meet.
    for (const [i, left] of cuts) {
      const right = cuts.get(i + 1);
      if (!right || left.effect.end <= right.effect.start + EPS) continue;
      const occupied = left.effect.end - rows[i].start + rows[i].end - right.effect.start;
      const scale = rows[i].clip.duration / occupied;
      left.scale = Math.min(left.scale, scale);
      right.scale = Math.min(right.scale, scale);
    }
    for (const [i, { effect, scale }] of cuts) {
      if (scale >= 1) continue;
      effect.start = rows[i].start + (effect.start - rows[i].start) * scale;
      effect.end = rows[i].start + (effect.end - rows[i].start) * scale;
    }
  }

  function reorderClips(project, ids, slot) {
    if (!Number.isInteger(slot)) return false;
    const selected = idsOf(ids);
    const before = rowsOf(project);
    const moving = project.clips.filter((clip) => selected.has(clip.id));
    if (!moving.length) return false;
    const remaining = project.clips.filter((clip) => !selected.has(clip.id));
    const boundary = project.clips
      .slice(0, clamp(slot, 0, before.length))
      .filter((clip) => !selected.has(clip.id)).length;
    remaining.splice(boundary, 0, ...moving);
    if (remaining.every((clip, index) => clip === project.clips[index])) return false;
    reconcileTransitions(project);
    project.clips = remaining;
    const starts = new Map(rowsOf(project).map((row) => [row.clip.id, row.start]));
    for (const effect of project.effects) {
      if (effect.type === 'transition') continue;
      const anchor = before.find((row) => effect.start >= row.start - EPS && effect.end <= row.end + EPS);
      if (!anchor) continue;
      const delta = starts.get(anchor.clip.id) - anchor.start;
      effect.start += delta;
      effect.end += delta;
    }
    reconcileTransitions(project);
    return true;
  }

  function splitScenesAt(project,time) {
    project.effects = project.effects.flatMap(effect => {
      if (effect.type !== 'scene' || time <= effect.start + EPS || time >= effect.end - EPS) return [effect];
      const tail = copy(effect);
      tail.sourceStart = (effect.sourceStart || 0) + time - effect.start;
      tail.start = effect.end = time;
      return [effect,tail];
    });
  }

  function rippleDelete(project, start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
    const rows = rowsOf(project);
    start = Math.max(0, start);
    end = Math.min(rows.at(-1)?.end || 0, end);
    if (end - start <= EPS) return false;
    reconcileTransitions(project);
    const clips = [];
    for (const row of rows) {
      const clip = row.clip;
      if (row.end <= start + EPS || row.start >= end - EPS) {
        clips.push(clip);
        continue;
      }
      const left = start - row.start;
      const right = row.end - end;
      if (right > EPS) {
        const tail = left > EPS ? copy(clip) : clip;
        tail.sourceStart = (clip.sourceStart || 0) + end - row.start;
        tail.duration = right;
        if (left > EPS) {
          clip.duration = left;
          clips.push(clip);
        }
        clips.push(tail);
      } else if (left > EPS) {
        clip.duration = left;
        clips.push(clip);
      }
    }
    project.clips = clips;
    splitScenesAt(project,start);
    const mapTime = (time) => time - clamp(time - start, 0, end - start);
    project.effects = project.effects.filter((effect) => {
      if (effect.type === 'transition') return true;
      if (['split','scene'].includes(effect.type) && effect.start >= start && effect.start < end)
        effect.sourceStart = (effect.sourceStart || 0) + end - effect.start;
      effect.start = mapTime(effect.start);
      effect.end = mapTime(effect.end);
      return effect.end - effect.start > EPS;
    });
    reconcileTransitions(project);
    return true;
  }

  function trimRange(project, time, side) {
    if (!Number.isFinite(time) || !['left', 'right'].includes(side)) return null;
    const row = rowsOf(project).find((shot) => time > shot.start + EPS && time < shot.end - EPS);
    if (!row) return null;
    return side === 'left' ? { start: row.start, end: time } : { start: time, end: row.end };
  }

  function timedItems(project, selected) {
    const items = [];
    for (const effect of project.effects) {
      if (selected.has(effect.id))
        items.push({ item: effect, kind: 'effect', start: effect.start, end: effect.end });
    }
    for (const audio of project.audio || []) {
      if (selected.has(audio.id))
        items.push({ item: audio, kind: 'audio', start: audio.start, end: audio.start + audio.duration });
    }
    for (const marker of project.markers || []) {
      if (selected.has(marker.id))
        items.push({ item: marker, kind: 'marker', start: marker.time, end: marker.time });
    }
    return items;
  }

  // All selected transitions must land on cuts at the same displacement as the other tracks.
  function transitionMove(project, rows, transitions, selected, wanted, min, max) {
    const occupied = new Set(
      project.effects
        .filter((effect) => effect.type === 'transition' && !selected.has(effect.id))
        .map((effect) => effect.targetClipId),
    );
    const cuts = rows.slice(1).filter((row) => !occupied.has(row.clip.id));
    let best = null;
    for (const cut of cuts) {
      const delta = cut.start - cutTime(transitions[0]);
      if (delta < min - EPS || delta > max + EPS) continue;
      const targets = transitions.map((effect) =>
        cuts.find((row) => Math.abs(row.start - cutTime(effect) - delta) < EPS),
      );
      if (targets.some((row) => !row)) continue;
      if (!best || Math.abs(delta - wanted) < Math.abs(best.delta - wanted)) best = { delta, targets };
    }
    return best;
  }

  function editTimed(project, ids, mode, delta, assetDuration) {
    if (!Number.isFinite(delta) || Math.abs(delta) <= EPS || !['move', 'left', 'right'].includes(mode))
      return false;
    const selected = idsOf(ids);
    const rows = rowsOf(project);
    const items = timedItems(project, selected).filter(
      ({ kind, item }) =>
        mode === 'move' ||
        (kind !== 'marker' &&
          (item.type !== 'transition' ||
            (mode === 'left' ? transitionLead(item.preset) > 0 : transitionLead(item.preset) < 1))),
    );
    if (!items.length) return false;
    const total = horizon(project, rows);
    const movingAudioEnd = items.reduce(
      (time, entry) => (entry.kind === 'audio' ? Math.max(time, entry.end) : time),
      -Infinity,
    );
    let min = -Infinity;
    let max = Infinity;
    for (const { kind, item, start, end } of items) {
      const sourced = kind === 'audio' || ['split','scene'].includes(item.type);
      const earliest = sourced ? -(item.sourceStart || 0) : -Infinity;
      const span = end - start;
      const minimumSpan = Math.min(span, MIN_ITEM);
      if (item.type === 'transition') {
        if (mode === 'move') continue;
        const i = rows.findIndex((row) => row.clip.id === item.targetClipId);
        if (i < 1) return false;
        const bounds = transitionWindow(
          item.preset,
          rows[i].start,
          rows[i - 1].clip.duration,
          rows[i].clip.duration,
          Infinity,
        );
        const lead = transitionLead(item.preset);
        min = Math.max(min, mode === 'left' ? bounds.start - start : (minimumSpan - span) * (1 - lead));
        max = Math.min(max, mode === 'left' ? (span - minimumSpan) * lead : bounds.end - end);
        continue;
      }
      if (mode === 'move') {
        min = Math.max(min, -start);
        if (kind !== 'audio' && item.type !== 'scene' && movingAudioEnd < end - EPS) max = Math.min(max, total - end);
      } else if (mode === 'left') {
        min = Math.max(min, -start, earliest);
        max = Math.min(max, span - minimumSpan);
      } else {
        min = Math.max(min, minimumSpan - span);
        const sourceEnd = item.type === 'scene' ? item.scene.frames/item.scene.fps : sourced ? assetDuration?.(item.assetId) : undefined;
        if (Number.isFinite(sourceEnd)) max = Math.min(max, sourceEnd - (item.sourceStart || 0) - span);
        if (kind !== 'audio' && item.type !== 'scene' && movingAudioEnd < end - EPS) max = Math.min(max, total - end);
      }
    }
    const transitions = items.filter(({ item }) => item.type === 'transition').map(({ item }) => item);
    let targets;
    if (mode === 'move' && transitions.length) {
      const snapped = transitionMove(project, rows, transitions, selected, delta, min, max);
      if (!snapped) return false;
      delta = snapped.delta;
      targets = snapped.targets;
    } else delta = clamp(delta, min, max);
    if (Math.abs(delta) <= EPS || min > max + EPS) return false;
    for (const { kind, item, start, end } of items) {
      if (mode === 'move' && kind === 'marker') item.time = start + delta;
      else if (kind === 'audio') {
        if (mode !== 'right') item.start = start + delta;
        if (mode === 'left') item.sourceStart = (item.sourceStart || 0) + delta;
        if (mode !== 'move') {
          item.duration += mode === 'left' ? -delta : delta;
          for (const field of ['fadeIn', 'fadeOut']) {
            if (Number.isFinite(item[field])) item[field] = Math.min(item[field], item.duration);
          }
        }
      } else if (item.type === 'transition') {
        if (mode === 'move') item.targetClipId = targets[transitions.indexOf(item)].clip.id;
        else {
          const lead = transitionLead(item.preset);
          item.transitionDuration = end - start + (mode === 'left' ? -delta / lead : delta / (1 - lead));
        }
      } else {
        if (mode !== 'right') item.start = start + delta;
        if (mode !== 'left') item.end = end + delta;
        if (['split','scene'].includes(item.type) && mode === 'left') item.sourceStart = (item.sourceStart || 0) + delta;
      }
    }
    if (transitions.length) reconcileTransitions(project);
    return true;
  }

  function insertShots(project, rows, time, copies) {
    const index = rows.findIndex((row) => time < row.end - EPS);
    let slot = index < 0 ? rows.length : index;
    if (index >= 0 && time > rows[index].start + EPS) {
      const row = rows[index];
      const left = time - row.start;
      const right = copy(row.clip);
      right.sourceStart = (right.sourceStart || 0) + left;
      right.duration -= left;
      row.clip.duration = left;
      project.clips.splice(++slot, 0, right);
    }
    project.clips.splice(slot, 0, ...copies);
    splitScenesAt(project,time);
    const duration = copies.reduce((sum, clip) => sum + clip.duration, 0);
    for (const effect of project.effects) {
      if (effect.type === 'transition') continue;
      if (effect.start >= time - EPS) effect.start += duration;
      if (effect.end > time + EPS) effect.end += duration;
    }
    reconcileTransitions(project);
  }

  function copyItems(project, ids) {
    const selected = idsOf(ids);
    const shots = rowsOf(project).filter((row) => selected.has(row.clip.id));
    const entries = timedItems(project, selected);
    if (!shots.length && !entries.length) return null;
    const assetIds = new Set(shots.map(({ clip }) => clip.assetId));
    for (const { kind, item } of entries) {
      if (kind === 'audio' || item.type === 'split') assetIds.add(item.assetId);
    }
    const media = (project.media || []).filter((asset) => assetIds.has(asset.id));
    return structuredClone({ shots, entries, media });
  }

  function pasteItems(project, snapshot, time) {
    const result = { ids: [], end: time, shortened: 0 };
    if (!snapshot || !Number.isFinite(time)) return result;
    const { shots, entries, media } = snapshot;
    const origin = entries.reduce((t, entry) => Math.min(t, entry.start), shots[0]?.start ?? Infinity);
    const rows = rowsOf(project);
    time = clamp(time, 0, horizon(project, rows));
    const shift = time - origin;
    const added = result.ids;
    const copiesBySource = new Map();
    if (shots.length) {
      reconcileTransitions(project);
      const insertion = clamp(shots[0].start + shift, 0, rows.at(-1)?.end ?? 0);
      const copies = shots.map((row) => copy(row.clip));
      let start = insertion;
      shots.forEach((row, index) => {
        copiesBySource.set(row.clip.id, { id: copies[index].id, start });
        start += copies[index].duration;
        added.push(copies[index].id);
      });
      insertShots(project, rows, insertion, copies);
    }
    for (const { kind, item: source, start } of entries) {
      if (kind !== 'audio') continue;
      const item = copy(source);
      item.start = start + shift;
      project.audio.push(item);
      added.push(item.id);
    }
    const after = rowsOf(project);
    const total = horizon(project, after);
    const occupied = new Set(
      project.effects.filter((e) => e.type === 'transition').map((e) => e.targetClipId),
    );
    for (const { kind, item: source, start, end } of entries) {
      if (kind === 'audio') continue;
      const item = copy(source);
      if (kind === 'marker') {
        item.time = clamp(start + shift, 0, total);
        project.markers.push(item);
      } else {
        if (item.type === 'transition') {
          const bound = copiesBySource.get(item.targetClipId);
          const cuts = after.slice(1).filter((row) => !occupied.has(row.clip.id));
          const cut = bound
            ? cuts.find((row) => row.clip.id === bound.id)
            : cuts.sort(
                (a, b) =>
                  Math.abs(a.start - cutTime(item) - shift) - Math.abs(b.start - cutTime(item) - shift),
              )[0];
          if (!cut) continue;
          item.targetClipId = cut.clip.id;
          occupied.add(cut.clip.id);
        } else {
          const anchor = shots.find((row) => start >= row.start - EPS && end <= row.end + EPS);
          item.start = anchor
            ? copiesBySource.get(anchor.clip.id).start + start - anchor.start
            : start + shift;
          item.end = item.type === 'scene' ? item.start + end - start : Math.min(total, item.start + end - start);
          if (item.end - item.start <= 0.009) continue;
          if (item.end - item.start < end - start - EPS) result.shortened++;
        }
        project.effects.push(item);
      }
      added.push(item.id);
    }
    reconcileTransitions(project);
    if (added.length) {
      const pasted = new Set(added);
      const shotEnd = after.reduce((t, row) => (pasted.has(row.clip.id) ? Math.max(t, row.end) : t), 0);
      const others = timedItems(project, pasted);
      result.end = others.reduce((t, entry) => Math.max(t, entry.end), shotEnd);
      // Undoing an import can remove its library entry while its local source is still available.
      const usedAssets = new Set(shots.map(({ clip }) => clip.assetId));
      for (const { kind, item } of others) {
        if (kind === 'audio' || item.type === 'split') usedAssets.add(item.assetId);
      }
      for (const asset of media) {
        if (usedAssets.has(asset.id) && !project.media.some((m) => m.id === asset.id))
          project.media.push(structuredClone(asset));
      }
    }
    return result;
  }

  function duplicate(project, ids, time) {
    return pasteItems(project, copyItems(project, ids), time).ids;
  }

  // The whitelist excludes clip identity, source media, content, duration and per-word timing.
  const styleFields = [
    'preset',
    'intensity',
    'color',
    'x',
    'y',
    'ratio',
    'focusX',
    'focusY',
    'secondaryFocusX',
    'secondaryFocusY',
    'fontFamily',
    'fontSize',
    'fontWeight',
    'backgroundColor',
    'strokeColor',
    'strokeWidth',
    'align',
    'opacity',
  ];

  function copyStyle(effect) {
    if (!effect?.type) return null;
    const style = { type: effect.type };
    for (const field of styleFields) {
      if (Object.hasOwn(effect, field)) style[field] = structuredClone(effect[field]);
    }
    return style;
  }

  function applyStyle(project, ids, style) {
    if (!style?.type) return 0;
    const selected = idsOf(ids);
    let changed = 0;
    for (const effect of project.effects) {
      if (!selected.has(effect.id) || effect.type !== style.type) continue;
      const different = styleFields.some(
        (field) =>
          Object.hasOwn(effect, field) !== Object.hasOwn(style, field) || effect[field] !== style[field],
      );
      if (!different) continue;
      for (const field of styleFields) {
        if (Object.hasOwn(style, field)) effect[field] = structuredClone(style[field]);
        else delete effect[field];
      }
      changed++;
    }
    return changed;
  }

  window.CutTimeline = {
    transitionPresets,
    transitionLead,
    cutTime,
    transitionWindow,
    reorderClips,
    rippleDelete,
    trimRange,
    editTimed,
    copyItems,
    pasteItems,
    duplicate,
    copyStyle,
    applyStyle,
    reconcileTransitions,
  };
})();
