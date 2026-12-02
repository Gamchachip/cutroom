(() => {
  'use strict';
  const { value, active } = CutScene;
  const buffers = new WeakMap();
  function surface(canvas, key) {
    if (!buffers.has(canvas)) buffers.set(canvas, new Map());
    const cache = buffers.get(canvas);
    if (!cache.has(key)) cache.set(key, document.createElement('canvas'));
    const out = cache.get(key);
    if (out.width !== canvas.width || out.height !== canvas.height) {
      out.width = canvas.width;
      out.height = canvas.height;
    }
    return out;
  }
  function sceneFrame(effect, time) {
    return (
      Math.floor((time - effect.start) * effect.scene.fps + 1e-6) +
      Math.round((effect.sourceStart ?? 0) * effect.scene.fps)
    );
  }
  async function prepare(effect, time, read) {
    const f = sceneFrame(effect, time);
    const frames = new Map(),
      pending = [];
    function visit(layers, frame) {
      for (const [l, t] of active(layers, frame)) {
        if (l.type === 'group') visit(l.layers, t);
        if (l.type === 'media') {
          const offset = (l.sourceSeconds ?? 0) + (l.freeze ? 0 : t / effect.scene.fps);
          pending.push(Promise.resolve(read(l.assetId, offset)).then((img) => frames.set(l.id, img)));
        }
      }
    }
    if (f < effect.scene.frames) visit(effect.scene.layers, f);
    await Promise.all(pending);
    return frames;
  }
  function mask(ctx, points, w, h) {
    if (!points) return;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h)));
    ctx.closePath();
    ctx.clip();
  }
  function text(ctx, l, t, w, h) {
    const size = (l.size ?? 0.12) * h;
    ctx.font = (l.weight ?? 900) + ' ' + size + 'px ' + (l.font ?? 'sans-serif');
    ctx.textBaseline = 'middle';
    const lines = l.text.split('\n');
    const count = Array.from(l.text).length;
    const visible = Math.ceil(count * (l.reveal ? Math.min(1, t / l.reveal) : value(l, 'visible', t)));
    let index = 0;
    const widths = lines.map((line) => Array.from(line).map((c) => ctx.measureText(c).width));
    lines.forEach((line, row) => {
      const width = widths[row].reduce((sum, v) => sum + v, 0);
      let x = l.align === 'left' ? -w / 2 : l.align === 'right' ? w / 2 - width : -width / 2;
      const y = (row - (lines.length - 1) / 2) * size * 1.15;
      for (const [i, ch] of Array.from(line).entries()) {
        if (index < visible) {
          ctx.fillStyle =
            l.highlights?.findLast((r) => index >= r.from && index < r.to && t >= r.at)?.color ??
            l.color ??
            '#ffffff';
          if (l.stroke) {
            ctx.strokeStyle = l.stroke;
            ctx.lineWidth = size * 0.065;
            ctx.lineJoin = 'round';
            ctx.strokeText(ch, x, y);
          }
          ctx.fillText(ch, x, y);
        }
        x += widths[row][i];
        index++;
      }
      index++;
    });
  }
  function distort(canvas, l, t) {
    const target = surface(canvas, 'distort'),
      ctx = target.getContext('2d', { willReadFrequently: true });
    const w = canvas.width,
      h = canvas.height,
      strength = value(l, 'strength', t);
    ctx.clearRect(0, 0, w, h);
    const count = l.bands ?? 24,
      phase = t * (l.speed ?? 1) * 0.39;
    const height = l.mode === 'wave' ? Math.max(1, Math.round(h / 540)) : Math.ceil(h / count);
    for (let y = 0; y < h; y += height) {
      const n = (y / h) * count;
      const delta =
        l.mode === 'wave'
          ? Math.sin(n + phase)
          : Math.sin(Math.floor(n + 0.5) * 72.34 + Math.floor(phase * 2) * 13.2) ** 9;
      const dx = l.mode === 'rgb' ? 0 : Math.round(w * 0.09 * strength * delta);
      ctx.drawImage(canvas, 0, y, w, Math.min(height, h - y), dx, y, w, Math.min(height, h - y));
    }
    const shift = Math.round((l.rgb ?? 0) * strength * w * 0.015);
    if (shift) {
      const pixels = ctx.getImageData(0, 0, w, h),
        data = pixels.data;
      for (let row = 0; row < h; row++) {
        const start = row * w * 4,
          end = start + (w - 1) * 4;
        for (let i = end; i >= start; i -= 4) data[i] = data[Math.max(start, i - shift * 4)];
        for (let i = start; i <= end; i += 4) data[i + 2] = data[Math.min(end, i + shift * 4) + 2];
      }
      ctx.putImageData(pixels, 0, 0);
    }
    return target;
  }
  function layers(ctx, list, frame, frames) {
    const canvas = ctx.canvas,
      w = canvas.width,
      h = canvas.height;
    for (const [l, t] of active(list, frame)) {
      ctx.save();
      try {
        mask(ctx, l.mask, w, h);
        const alpha = value(l, 'opacity', t);
        if (alpha <= 0) continue;
        const blur = value(l, 'blur', t),
          saturation = value(l, 'saturation', t);
        if (blur || saturation !== 1) ctx.filter = 'blur(' + blur * h + 'px) saturate(' + saturation + ')';
        if (l.type === 'distortion') {
          const image = distort(canvas, l, t);
          // Replace the scoped pixels, preserving transparency outside the displaced source.
          if (alpha === 1) ctx.clearRect(0, 0, w, h);
          ctx.globalAlpha = alpha;
          ctx.drawImage(image, 0, 0);
          continue;
        }
        const width = w * value(l, 'w', t),
          height = h * value(l, 'h', t);
        ctx.translate(w * value(l, 'x', t), h * value(l, 'y', t));
        ctx.rotate((value(l, 'rotation', t) * Math.PI) / 180);
        ctx.globalAlpha = alpha;
        if (l.type === 'text') text(ctx, l, t, width, height);
        if (l.type === 'rect') {
          ctx.fillStyle = l.color ?? '#000000';
          ctx.fillRect(-width / 2, -height / 2, width, height);
        }
        if (l.type === 'group') {
          const group = surface(canvas, 'group'),
            g = group.getContext('2d');
          g.clearRect(0, 0, w, h);
          layers(g, l.layers, t, frames);
          ctx.drawImage(group, -width / 2, -height / 2, width, height);
        }
        if (l.type === 'media') {
          const img = frames.get(l.id);
          if (!img) continue;
          const scale =
            (l.fit === 'contain' ? Math.min : Math.max)(width / img.width, height / img.height) *
            value(l, 'zoom', t);
          const dw = img.width * scale,
            dh = img.height * scale;
          ctx.beginPath();
          ctx.rect(-width / 2, -height / 2, width, height);
          ctx.clip();
          ctx.drawImage(
            img,
            -width / 2 + (width - dw) * value(l, 'focusX', t),
            -height / 2 + (height - dh) * value(l, 'focusY', t),
            dw,
            dh,
          );
        }
      } finally {
        ctx.restore();
      }
    }
  }
  function draw(ctx, e, time, frames) {
    const f = sceneFrame(e, time);
    if (f < e.scene.frames) layers(ctx, e.scene.layers, f, frames);
  }
  window.CutSceneRender = Object.freeze({ prepare, draw });
})();
