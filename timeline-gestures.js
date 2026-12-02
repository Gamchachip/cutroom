/* Pointer editing for the timeline. The caller owns project state and undo history. */
(() => {
  'use strict';

  const bound = new WeakMap();
  const itemSelector = '[data-clip], [data-effect], [data-audio], [data-marker]';
  const lists = { clip: 'clips', effect: 'effects', audio: 'audio', marker: 'markers' };
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const epsilon = 0.00001;
  const timeLabel = (time) => {
    const cs = Math.round(Math.max(0, time) * 100);
    return (
      Math.floor(cs / 6000) +
      ':' +
      String(Math.floor(cs / 100) % 60).padStart(2, '0') +
      '.' +
      String(cs % 100).padStart(2, '0')
    );
  };

  function identify(target) {
    const bar = target.closest(itemSelector);
    if (!bar) return null;
    const kind = Object.keys(lists).find((key) => bar.hasAttribute('data-' + key));
    return { bar, kind, id: bar.dataset[kind] };
  }

  function snapPoints(state, item, mode) {
    if (!state.snap) return [];
    const excluded = new Set([item?.id]);
    if (item && mode === 'move' && state.selectedIds?.includes(item.id)) {
      for (const id of state.selectedIds) excluded.add(id);
    }
    const times = [0, state.duration];
    if (mode !== 'scrub' && mode !== 'ruler') times.push(state.at);
    for (const [kind, key] of Object.entries(lists)) {
      for (const row of state[key] || []) {
        if (excluded.has(row.id)) continue;
        if (kind === 'marker') times.push(row.time);
        else times.push(row.start, row.end);
      }
    }
    return [...new Set(times.filter(Number.isFinite))].sort((a, b) => a - b);
  }

  // Find the closest legal offset, comparing both ends of a moving interval.
  function snapped(value, offsets, min, max, drag) {
    value = clamp(value, min, max);
    const points = drag.points;
    let result = value,
      guide = null,
      distance = (drag.side ? 10 : 7) / drag.scale;
    for (const offset of offsets) {
      const edge = value + offset;
      let lo = 0,
        hi = points.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (points[mid] < edge) lo = mid + 1;
        else hi = mid;
      }
      for (const point of [points[lo - 1], points[lo]]) {
        if (point === undefined) continue;
        const candidate = point - offset,
          gap = Math.abs(point - edge);
        if (gap <= distance && candidate >= min && candidate <= max) {
          distance = gap;
          result = candidate;
          guide = point;
        }
      }
    }
    return { value: result, guide };
  }

  function reordered(drag, time) {
    const others = drag.state.clips.filter((clip) => clip.id !== drag.id);
    let index = others.findIndex((clip) => time < (clip.start + clip.end) / 2);
    if (index < 0) index = others.length;
    const guide = others[index]?.start ?? others.at(-1)?.end ?? 0;
    return { change: { type: 'reorder', kind: 'clip', id: drag.id, index }, guide };
  }

  function transitionEdit(drag, delta) {
    const { id, row, side, state } = drag;
    const clips = state.clips;
    if (clips.length < 2) return null;
    const original = CutTimeline.cutTime(row);
    let index = clips.findIndex((c) => c.id === row.targetClipId);
    if (index < 1) return null;
    if (!side) {
      const moving = new Set(state.selectedIds?.includes(id) ? state.selectedIds : [id]);
      const occupied = new Set(
        state.effects
          .filter((e) => e.type === 'transition' && !moving.has(e.id))
          .map((e) => e.targetClipId),
      );
      const cuts = clips.slice(1).filter((c) => !occupied.has(c.id));
      if (!cuts.length) return null;
      const target = cuts.reduce((a, b) =>
        Math.abs(a.start - original - delta) <= Math.abs(b.start - original - delta) ? a : b,
      );
      index = clips.indexOf(target);
    }
    const cut = clips[index].start,
      lead = CutTimeline.transitionLead(row.preset);
    const before = clips[index - 1].end - clips[index - 1].start,
      after = clips[index].end - cut;
    const span = row.end - row.start;
    let duration = row.transitionDuration ?? span,
      guide = cut;
    if (side) {
      const left = side === 'left',
        proportion = left ? lead : 1 - lead;
      if (!proportion) return null;
      const bounds = CutTimeline.transitionWindow(row.preset, cut, before, after, Infinity);
      const minSpan = Math.min(0.04, span) * proportion;
      const edge = left
        ? snapped(row.start + delta, [0], bounds.start, cut - minSpan, drag)
        : snapped(row.end + delta, [0], cut + minSpan, bounds.end, drag);
      duration = Math.abs(cut - edge.value) / proportion;
      guide = edge.guide ?? edge.value;
    }
    const bounds = CutTimeline.transitionWindow(row.preset, cut, before, after, duration);
    return {
      change: { type: side ? 'trim' : 'move', kind: 'effect', id, side, cutIndex: index - 1, ...bounds },
      guide,
    };
  }
  function editAt(drag, time) {
    const { state, kind, id, row, side } = drag;
    const delta = time - drag.origin;
    if (kind === 'clip' && !side) return reordered(drag, time);
    if (kind === 'marker') {
      const point = snapped(row.time + delta, [0], 0, state.duration, drag);
      return { change: { type: 'move', kind, id, time: point.value }, guide: point.value };
    }
    if (kind === 'effect' && row.type === 'transition') return transitionEdit(drag, delta);

    const length = row.end - row.start,
      minLength = Math.min(0.04, length);
    if (!side) {
      const limit = kind === 'audio' || row.type === 'scene' ? Infinity : Math.max(0, state.duration - length);
      const point = snapped(row.start + delta, [0, length], 0, limit, drag);
      return {
        change: { type: 'move', kind, id, start: point.value, end: point.value + length },
        guide: point.guide ?? point.value,
      };
    }

    const sourceStart = row.sourceStart ?? 0,
      sourceEnd = sourceStart + length;
    const sourceLimited = kind === 'clip' || kind === 'audio' || row.type === 'scene';
    const earliest = sourceLimited ? row.start - sourceStart : 0;
    const latest = sourceLimited
      ? row.end + Math.max(0, (row.type === 'scene' ? row.scene.frames/row.scene.fps : row.sourceDuration ?? sourceEnd) - sourceEnd)
      : state.duration;
    const left = side === 'left';
    const point = left
      ? snapped(
          row.start + delta,
          [0],
          kind === 'clip' ? earliest : Math.max(0, earliest),
          row.end - minLength,
          drag,
        )
      : snapped(row.end + delta, [0], row.start + minLength, latest, drag);
    const start = left ? point.value : row.start,
      end = left ? row.end : point.value;
    const change = { type: 'trim', kind, id, side, start, end };
    if (sourceLimited) {
      change.sourceStart = Math.max(0, sourceStart + (start - row.start));
      change.sourceEnd = sourceEnd + (end - row.end);
    }
    return { change, guide: point.value };
  }

  function changed(change, drag) {
    if (!change) return false;
    if (change.role && change.role !== (drag.row.role || 'bgm')) return true;
    if (change.type === 'reorder')
      return change.index !== drag.state.clips.findIndex((row) => row.id === drag.id);
    if (change.kind === 'marker') return Math.abs(change.time - drag.row.time) > epsilon;
    return Math.abs(change.start - drag.row.start) + Math.abs(change.end - drag.row.end) > epsilon;
  }

  const styleText = `
    #tracks { touch-action: none; user-select: none; }
    #tracks #playhead { pointer-events: none; }
    #tracks #playhead b, #tracks #playhead::after { pointer-events: auto; cursor: ew-resize; }
    #tracks #playhead::after { content: ''; position: absolute; top: 0; left: -7px; width: 15px; height: 16px; }
    #tracks [data-clip], #tracks [data-effect], #tracks [data-audio], #tracks [data-marker] { cursor: grab; }
    #tracks [data-trim] { cursor: ew-resize; }
    #tracks .cut-gesture-origin { opacity: .55; }
    #tracks .cut-gesture-guide { position: absolute; z-index: 15; inset-block: 0; width: 2px;
      pointer-events: none; background: #f3f7ce; box-shadow: 0 0 0 1px #161b1b80; }
    #tracks .cut-gesture-label { position: absolute; top: 5px; left: 4px; padding: 2px 5px;
      font: 600 10px/15px system-ui, sans-serif; color: #172016; background: #e2f5c1;
      border-radius: 3px; white-space: nowrap; font-variant-numeric: tabular-nums; }
    #tracks .cut-gesture-label.flip { left: auto; right: 4px; }
    #tracks .cut-gesture-ghost { position: absolute; z-index: 12; border-radius: 3px;
      pointer-events: none; border: 1px solid #e0fac1; background: #b5e79334; box-sizing: border-box; }
    #tracks .cut-gesture-guide[hidden], #tracks .cut-gesture-ghost[hidden] { display: none; }
    #tracks[data-gesture-cursor], #tracks[data-gesture-cursor] * { cursor: grabbing !important; }
    #tracks[data-gesture-cursor="trim"], #tracks[data-gesture-cursor="trim"] * { cursor: ew-resize !important; }
    #tracks[data-gesture-cursor="ruler"], #tracks[data-gesture-cursor="ruler"] * { cursor: crosshair !important; }
  `;

  function bind(api) {
    const tracks = document.getElementById('tracks'),
      viewport = document.getElementById('trackScroll');
    if (!tracks || !viewport) throw new Error('Timeline tracks and scroll viewport are required.');
    bound.get(tracks)?.();
    const style = document.createElement('style');
    style.textContent = styleText;
    document.head.append(style);
    const guide = document.createElement('div'),
      label = document.createElement('span'),
      ghost = document.createElement('div');
    guide.className = 'cut-gesture-guide';
    label.className = 'cut-gesture-label';
    ghost.className = 'cut-gesture-ghost';
    guide.setAttribute('aria-hidden', 'true');
    ghost.setAttribute('aria-hidden', 'true');
    guide.append(label);
    let drag = null,
      frame = 0;

    const rawTime = (clientX, current) => (clientX - tracks.getBoundingClientRect().left) / current.scale;
    const percent = (time) => clamp((time / drag.state.duration) * 100, 0, 100);

    function showGuide(time, text) {
      const left = percent(time);
      guide.style.left = 'clamp(0px, ' + left + '%, calc(100% - 2px))';
      label.textContent = text ?? timeLabel(time);
      const x = tracks.getBoundingClientRect().left + (left / 100) * drag.width;
      label.classList.toggle('flip', viewport.getBoundingClientRect().right - x < 100);
      guide.hidden = false;
    }
    function showGhost(start, end) {
      ghost.style.left = percent(start) + '%';
      ghost.style.width = Math.max(0, percent(end) - percent(start)) + '%';
      ghost.hidden = false;
    }
    function seekTo(time) {
      if (drag.lastSeek === time) return;
      drag.lastSeek = time;
      api.seek(time);
    }
    function render() {
      const d = drag,
        time = rawTime(d.x, d);
      if (d.mode === 'scrub' || d.mode === 'ruler') {
        const point = snapped(time, [0], 0, d.state.duration, d);
        if (d.mode === 'scrub') seekTo(point.value);
        else {
          d.range = [Math.min(d.anchor, point.value), Math.max(d.anchor, point.value)];
          showGhost(...d.range);
        }
        showGuide(point.value);
        return;
      }
      const edit = editAt(d, time);
      if (!edit) return;
      if (d.kind === 'audio' && d.mode === 'move') {
        const lane = document.elementFromPoint(d.x, d.y)?.closest('.audio-lane') || d.bar.parentElement;
        edit.change.role = lane.id === 'sfxTrack' ? 'sfx' : 'bgm';
        ghost.style.top = lane.offsetTop + 3 + 'px';
      }
      d.change = edit.change;
      if (edit.change.type === 'reorder') {
        showGuide(edit.guide, '삽입 · ' + timeLabel(edit.guide));
      } else if (edit.change.kind === 'marker') {
        showGuide(edit.guide);
      } else {
        showGhost(edit.change.start, edit.change.end);
        const text =
          d.side && d.kind === 'clip'
            ? timeLabel(d.side === 'left' ? edit.change.sourceStart : edit.change.sourceEnd) + ' · 원본'
            : timeLabel(edit.change.start) + ' – ' + timeLabel(edit.change.end);
        showGuide(edit.guide, text);
      }
    }
    function scrollSpeed() {
      if (!drag?.moved || drag.mode === 'pan') return 0;
      const rect = viewport.getBoundingClientRect(),
        edge = Math.min(38, rect.width / 5);
      if (drag.x < rect.left + edge && viewport.scrollLeft > 0) {
        return -Math.ceil(18 * clamp((rect.left + edge - drag.x) / edge, 0, 1));
      }
      if (
        drag.x > rect.right - edge &&
        viewport.scrollLeft < viewport.scrollWidth - viewport.clientWidth - 0.5
      ) {
        return Math.ceil(18 * clamp((drag.x - rect.right + edge) / edge, 0, 1));
      }
      return 0;
    }
    function autoScroll() {
      frame = 0;
      const speed = scrollSpeed();
      if (!speed) return;
      const before = viewport.scrollLeft;
      viewport.scrollLeft += speed;
      if (viewport.scrollLeft === before) return;
      render();
      frame = requestAnimationFrame(autoScroll);
    }

    function down(event) {
      if (drag || !event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
      if (event.target.closest('[data-cut-target]') && event.button === 0 && !event.altKey) return;
      const state = api.snapshot();
      if (state.disabled || !(state.duration > 0)) return;
      const item = identify(event.target),
        side = event.target.closest('[data-trim]')?.dataset.trim;
      const pan = event.button === 1 || event.altKey;
      let mode;
      if (pan) mode = 'pan';
      else if (event.target.closest('#playhead')) mode = 'scrub';
      else if (item) mode = side ? 'trim' : 'move';
      else if (event.target.closest('#ruler')) mode = 'ruler';
      else mode = tracks.clientWidth > viewport.clientWidth + 1 ? 'pan' : 'scrub';
      const row = item && (state[lists[item.kind]] || []).find((candidate) => candidate.id === item.id);
      if (item && !row && !pan) return;
      const width = tracks.getBoundingClientRect().width;
      if (!width) return;
      event.preventDefault();
      tracks.focus({ preventScroll: true });
      drag = {
        ...item,
        row,
        side,
        state,
        mode,
        width,
        scale: width / state.duration,
        pointerId: event.pointerId,
        x: event.clientX,
        startX: event.clientX,
        y: event.clientY,
        startY: event.clientY,
        scroll: viewport.scrollLeft,
        points: snapPoints(state, item, mode),
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        explicitPan: pan,
        moved: false,
      };
      drag.origin = rawTime(drag.x, drag);
      drag.anchor = snapped(drag.origin, [0], 0, state.duration, drag).value;
      if (row && !pan) {
        const barRect = item.bar.getBoundingClientRect();
        ghost.style.top = barRect.top - tracks.getBoundingClientRect().top + 'px';
        ghost.style.height = barRect.height + 'px';
      } else {
        ghost.style.top = '0';
        ghost.style.height = document.getElementById('ruler').offsetHeight + 'px';
      }
      guide.hidden = ghost.hidden = true;
      tracks.append(ghost, guide);
      tracks.setPointerCapture(event.pointerId);
      if (!pan) api.stop?.();
      if (mode === 'scrub') {
        tracks.dataset.gestureCursor = 'trim';
        render();
      }
    }
    function move(event) {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const d = drag;
      d.x = event.clientX;
      d.y = event.clientY;
      const delta = d.x - d.startX;
      const travel =
        d.kind === 'audio' && d.mode === 'move'
          ? Math.max(Math.abs(delta), Math.abs(d.y - d.startY))
          : Math.abs(delta);
      if (!d.moved && travel >= (event.pointerType === 'touch' ? 5 : 3)) {
        d.moved = true;
        tracks.dataset.gestureCursor = d.mode === 'scrub' ? 'trim' : d.mode;
        if (d.mode === 'trim' || d.mode === 'move') d.bar.classList.add('cut-gesture-origin');
      }
      if (!d.moved && d.mode !== 'scrub') return;
      if (d.mode === 'pan') viewport.scrollLeft = d.scroll - delta;
      else {
        render();
        if (!frame && scrollSpeed()) frame = requestAnimationFrame(autoScroll);
      }
    }
    function clear() {
      if (!drag) return;
      const d = drag;
      drag = null;
      cancelAnimationFrame(frame);
      frame = 0;
      guide.remove();
      ghost.remove();
      d.bar?.classList.remove('cut-gesture-origin');
      delete tracks.dataset.gestureCursor;
      if (tracks.hasPointerCapture(d.pointerId)) tracks.releasePointerCapture(d.pointerId);
    }
    function up(event) {
      if (!drag || event.pointerId !== drag.pointerId) return;
      move(event);
      const d = drag;
      clear();
      if (d.mode === 'scrub') return;
      if (d.moved) {
        if (d.mode === 'ruler' && d.range) api.range(...d.range);
        else if (changed(d.change, d)) api.commit(d.change);
      } else if (!d.explicitPan) {
        if (d.kind) {
          api.select(d.kind, d.id, {
            ctrlKey: d.ctrlKey,
            shiftKey: d.shiftKey,
            metaKey: d.metaKey,
            time: clamp(d.origin, 0, d.state.duration),
          });
        } else api.seek(d.anchor);
      }
    }
    function cancel(event) {
      if (drag?.pointerId !== event.pointerId) return;
      clear();
    }
    function keyboardClick(event) {
      if (event.detail !== 0) return;
      const item = identify(event.target);
      if (!item) return;
      const state = api.snapshot();
      if (state.disabled) return;
      const row = (state[lists[item.kind]] || []).find((candidate) => candidate.id === item.id);
      if (row)
        api.select(item.kind, item.id, {
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          metaKey: event.metaKey,
          time: row.time ?? row.start,
        });
    }
    const events = [
      [tracks, 'pointerdown', down],
      [tracks, 'lostpointercapture', cancel],
      [tracks, 'click', keyboardClick],
      [window, 'pointermove', move],
      [window, 'pointerup', up],
      [window, 'pointercancel', cancel],
      [window, 'blur', clear],
    ];
    for (const [target, name, handler] of events) target.addEventListener(name, handler);
    function unbind() {
      clear();
      style.remove();
      for (const [target, name, handler] of events) target.removeEventListener(name, handler);
      bound.delete(tracks);
    }
    bound.set(tracks, unbind);
    return unbind;
  }

  window.CutGestures = { bind };
})();
