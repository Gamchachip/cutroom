(() => {
  'use strict';
  const { value, active, bundledFonts } = CutScene;
  const buffers = new WeakMap();
  const fontLoads = new Map();
  const frozenGroups = new WeakMap();
  const canvasFonts = new WeakMap();
  const canvasModels = new WeakMap();
  const noAssets = Object.freeze([]);
  const frozenPixelBudget = 16 * 1024 * 1024;

  function cachedGroup(root, layer) {
    const cache = frozenGroups.get(root);
    const image = cache?.get(layer);
    if (!image || image.width !== root.width || image.height !== root.height) return null;
    cache.delete(layer);
    cache.set(layer, image);
    return image;
  }
  function cacheGroup(root, layer, image) {
    if (!frozenGroups.has(root)) frozenGroups.set(root, new Map());
    const cache = frozenGroups.get(root);
    cache.delete(layer);
    let pixels = image.width * image.height;
    for (const entry of cache.values()) pixels += entry.width * entry.height;
    for (const [oldLayer, oldImage] of cache) {
      if (pixels <= frozenPixelBudget) break;
      pixels -= oldImage.width * oldImage.height;
      cache.delete(oldLayer);
    }
    cache.set(layer, image);
  }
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
  function textWeight(l) {
    if (l.weight) return l.weight;
    if (l.fontAsset || l.font === 'Song Myung' || l.font === 'Black Han Sans') return 400;
    return l.font === 'Galmuri Trailer' ? 700 : 900;
  }
  function loadFont(family, weight) {
    const spec = weight + ' 16px "' + family + '"';
    if (!fontLoads.has(spec))
      fontLoads.set(spec, document.fonts.load(spec, '가A').catch(error => {
        fontLoads.delete(spec);
        throw error;
      }));
    return fontLoads.get(spec);
  }
  async function prepare(effect, time, read, root, fonts = noAssets, models = noAssets) {
    if (root && (canvasFonts.get(root) !== fonts || canvasModels.get(root) !== models)) {
      frozenGroups.delete(root);
      canvasFonts.set(root, fonts);
      canvasModels.set(root, models);
    }
    const f = sceneFrame(effect, time);
    const frames = new Map(),
      pending = [];
    function visit(layers, frame) {
      for (const [l, t] of active(layers, frame)) {
        if (l.type === 'group') {
          const image = l.prerender && root && cachedGroup(root, l);
          if (image) frames.set(l.id, image);
          else visit(l.layers, l.prerender ? 0 : t);
        }
        if (l.type === 'text' && (l.fontAsset || bundledFonts.includes(l.font)) && document.fonts) {
          if (l.fontAsset) frames.set(l, CutSceneFonts.resolve(fonts, l.fontAsset));
          if (bundledFonts.includes(l.font)) pending.push(loadFont(l.font, textWeight(l)));
          // The two display faces cover common syllables. Embed/load Pretendard for the remainder.
          if (l.font !== 'Pretendard') pending.push(loadFont('Pretendard', textWeight(l)));
        }
        if (l.type === 'media') {
          const offset = (l.sourceSeconds ?? 0) + (l.freeze ? 0 : t / effect.scene.fps);
          pending.push(Promise.resolve(read(l.assetId, offset)).then((img) => frames.set(l.id, img)));
        }
        if (l.type === 'scene3d') frames.set(l.id, CutSceneModels.resolve(models, l.model).scene);
      }
    }
    if (f < effect.scene.frames) visit(effect.scene.layers, f);
    await Promise.all(pending);
    return frames;
  }
  function mask(ctx, points, w, h, left = 0, top = 0) {
    if (!points) return;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(left + x * w, top + y * h) : ctx.moveTo(left + x * w, top + y * h)));
    ctx.closePath();
    ctx.clip();
  }
  function wipe(ctx, direction, progress, x, y, w, h) {
    if (!direction || progress >= 1) return;
    const horizontal = direction === 'left' || direction === 'right';
    ctx.beginPath();
    ctx.rect(x + (direction === 'right' ? w * (1 - progress) : 0),
      y + (direction === 'down' ? h * (1 - progress) : 0),
      horizontal ? w * progress : w, horizontal ? h : h * progress);
    ctx.clip();
  }
  function randomStream(seed) {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }
  function distress(ctx, glyphs, size, strength, bounds) {
    const path = new Path2D();
    path.rect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    for (const glyph of glyphs) {
      if (!glyph.ink) continue;
      const random = randomStream(Math.imul(glyph.index + 1, 198491317) ^ glyph.ch.codePointAt(0));
      const width = glyph.right - glyph.left, height = glyph.bottom - glyph.top;
      for (let n = 0; n < Math.ceil(68 * strength); n++) {
        const x = glyph.left + random() * width, y = glyph.top + random() * height;
        path.rect(x, y, size * (.014 + random() ** 2 * .15) * strength,
          size * (.009 + random() * .024) * strength);
      }
    }
    ctx.clip(path, 'evenodd');
  }
  function text(ctx, l, t, w, h, importedFamily) {
    const size = (l.size ?? 0.12) * h;
    const fallback = bundledFonts.includes(l.font) ? '"' + l.font + '", Pretendard, sans-serif' : (l.font ?? 'sans-serif');
    const family = importedFamily ? '"' + importedFamily + '", Pretendard, ' + fallback : fallback;
    ctx.font = textWeight(l) + ' ' + size + 'px ' + family;
    ctx.textBaseline = 'middle';
    const lines = l.text.split('\n');
    const count = Array.from(l.text).length;
    const visible = Math.ceil(count * (l.reveal ? Math.min(1, t / l.reveal) : value(l, 'visible', t)));
    const tracking = (l.tracking ?? 0) * size;
    let index = 0, word = -1;
    const glyphs = [];
    const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    lines.forEach((line, row) => {
      const chars = Array.from(line);
      const metrics = chars.map(ch => ctx.measureText(ch));
      const width = metrics.reduce((sum, v) => sum + v.width, 0) + Math.max(0, chars.length - 1) * tracking;
      let x = l.align === 'left' ? -w / 2 : l.align === 'right' ? w / 2 - width : -width / 2;
      const y = (row - (lines.length - 1) / 2) * size * 1.15;
      let inWord = false;
      for (const [i, ch] of chars.entries()) {
        const m = metrics[i], space = /\s/u.test(ch);
        if (!space && !inWord) word++;
        inWord = !space;
        const glyph = { ch, x, y, index, word, ink: !space };
        if ((l.wipe || l.distress) && !space) {
          glyph.left = x - m.actualBoundingBoxLeft;
          glyph.right = x + m.actualBoundingBoxRight;
          glyph.top = y - m.actualBoundingBoxAscent;
          glyph.bottom = y + m.actualBoundingBoxDescent;
          bounds.left = Math.min(bounds.left, glyph.left);
          bounds.right = Math.max(bounds.right, glyph.right);
          bounds.top = Math.min(bounds.top, glyph.top);
          bounds.bottom = Math.max(bounds.bottom, glyph.bottom);
        }
        glyphs.push(glyph);
        x += m.width + tracking;
        index++;
      }
      index++;
    });
    const strokeWidth = l.stroke ? (l.strokeWidth ?? .065) * size : 0;
    if (l.shadow) {
      ctx.shadowColor = l.shadow.color;
      ctx.shadowOffsetX = size * (l.shadow.x ?? 0);
      ctx.shadowOffsetY = size * (l.shadow.y ?? 0);
      ctx.shadowBlur = size * (l.shadow.blur ?? 0);
    }
    if ((l.wipe || l.distress) && Number.isFinite(bounds.left)) {
      const pad = strokeWidth / 2 + ctx.shadowBlur * 2 + 2;
      bounds.left -= pad + Math.max(0, -ctx.shadowOffsetX);
      bounds.right += pad + Math.max(0, ctx.shadowOffsetX);
      bounds.top -= pad + Math.max(0, -ctx.shadowOffsetY);
      bounds.bottom += pad + Math.max(0, ctx.shadowOffsetY);
      wipe(ctx, l.wipe, value(l, 'progress', t), bounds.left, bounds.top,
        bounds.right - bounds.left, bounds.bottom - bounds.top);
      if (l.distress) distress(ctx, glyphs, size, l.distress, bounds);
    }
    for (const { ch, x, y, index, word } of glyphs) {
      if (index >= visible || (l.wordStep && t < word * l.wordStep)) continue;
      ctx.fillStyle = l.highlights?.findLast(r => index >= r.from && index < r.to && t >= r.at)?.color
        ?? l.color ?? '#ffffff';
      if (strokeWidth) {
        ctx.strokeStyle = l.stroke;
        ctx.lineWidth = strokeWidth;
        ctx.lineJoin = 'round';
        ctx.strokeText(ch, x, y);
      }
      ctx.fillText(ch, x, y);
    }
  }
  function separateSlices(data, w, h, shifts) {
    // Separate channels of each strip, including the alpha of isolated sprites.
    const source = new Uint8ClampedArray(w * 4);
    for (let row = 0; row < h; row++) {
      const offset = row * w * 4, dx = shifts[row] * 4;
      if (!dx) continue;
      source.set(data.subarray(offset, offset + source.length));
      for (let x = 0; x < source.length; x += 4) {
        const r = Math.max(0, Math.min(source.length - 4, x - dx));
        const b = Math.max(0, Math.min(source.length - 4, x + dx));
        const alpha = Math.max(source[r + 3], source[x + 3], source[b + 3]);
        if (!alpha) continue;
        data[offset + x] = source[r] * source[r + 3] / alpha;
        data[offset + x + 1] = source[x + 1] * source[x + 3] / alpha;
        data[offset + x + 2] = source[b + 2] * source[b + 3] / alpha;
        data[offset + x + 3] = alpha;
      }
    }
  }
  function tintPixels(data, color, strength) {
    const opacity = color.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1;
    const gain = [1, 3, 5].map(start => {
      const channel = parseInt(color.slice(start, start + 2), 16) / 255;
      return 1 - (1 - channel) * .75 * strength * opacity;
    });
    for (let i = 0; i < data.length; i += 4) {
      data[i] *= gain[0];
      data[i + 1] *= gain[1];
      data[i + 2] *= gain[2];
    }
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
    const slices = l.mode === 'slices';
    const extend = (l.edge ?? (slices ? 'extend' : 'transparent')) === 'extend';
    const random = randomStream(Math.imul(Math.floor(phase * 2) + 1, 2654435761));
    const shifts = new Int16Array(slices ? h : 0);
    const shift = Math.round((l.rgb ?? 0) * strength * w * (slices ? .035 : .015));
    const height = l.mode === 'wave' ? Math.max(1, Math.round(h / 540)) : Math.ceil(h / count);
    for (let y = 0; y < h;) {
      const n = (y / h) * count;
      let stripHeight = height;
      let delta;
      if (slices) {
        stripHeight = Math.max(1, Math.round((.18 + 2.5 * random() ** 2) * h / count));
        delta = (random() * 2 - 1) * (.18 + .82 * random());
      } else if (l.mode === 'wave') {
        delta = Math.sin(n + phase);
      } else {
        delta = Math.sin(Math.floor(n + 0.5) * 72.34 + Math.floor(phase * 2) * 13.2) ** 9;
      }
      const bandHeight = Math.min(h - y, stripHeight);
      const dx = l.mode === 'rgb' ? 0 : Math.round(w * 0.09 * strength * delta);
      ctx.drawImage(canvas, 0, y, w, bandHeight, dx, y, w, bandHeight);
      if (extend && dx) {
        const sourceX = dx > 0 ? 0 : w - 1, destX = dx > 0 ? 0 : w + dx;
        ctx.drawImage(canvas, sourceX, y, 1, bandHeight, destX, y, Math.abs(dx), bandHeight);
      }
      if (slices) shifts.fill(Math.round(shift * (random() * 2 - 1)), y, y + bandHeight);
      y += bandHeight;
    }
    if (shift || (l.tint && strength)) {
      const pixels = ctx.getImageData(0, 0, w, h),
        data = pixels.data;
      if (slices && shift) {
        separateSlices(data, w, h, shifts);
      } else if (shift) {
        for (let row = 0; row < h; row++) {
          const start = row * w * 4, end = start + (w - 1) * 4;
          for (let i = end; i >= start; i -= 4) data[i] = data[Math.max(start, i - shift * 4)];
          for (let i = start; i <= end; i += 4) data[i + 2] = data[Math.min(end, i + shift * 4) + 2];
        }
      }
      if (l.tint && strength) tintPixels(data, l.tint, strength);
      ctx.putImageData(pixels, 0, 0);
    }
    return target;
  }
  function layers(ctx, list, frame, frames, root) {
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
        const scaleY = value(l, 'scaleY', t);
        if (scaleY <= 0) continue;
        if (scaleY !== 1) {
          const pivot = (value(l, 'pivotY', t) - .5) * height;
          ctx.transform(1, 0, 0, scaleY, 0, pivot * (1 - scaleY));
        }
        const skew = value(l, 'skewX', t);
        if (skew) ctx.transform(1, 0, Math.tan(skew * Math.PI / 180), 1, 0, 0);
        mask(ctx, l.localMask, width, height, -width / 2, -height / 2);
        if (l.type !== 'text')
          wipe(ctx, l.wipe, value(l, 'progress', t), -width / 2, -height / 2, width, height);
        ctx.globalAlpha = alpha;
        if (l.type === 'scene3d') CutThree.draw(ctx, frames.get(l.id), l, t, width, height);
        if (l.type === 'text') text(ctx, l, t, width, height, frames.get(l));
        if (l.type === 'rect') {
          ctx.fillStyle = l.color ?? '#000000';
          ctx.fillRect(-width / 2, -height / 2, width, height);
        }
        if (l.type === 'group') {
          let group = l.prerender && (frames.get(l.id) || cachedGroup(root, l));
          if (!group) {
            group = surface(canvas, 'group');
            const g = group.getContext('2d');
            g.clearRect(0, 0, w, h);
            layers(g, l.layers, l.prerender ? 0 : t, frames, root);
            if (l.prerender && !Array.from(frames.values()).some(image => !image)) {
              const frozen = document.createElement('canvas');
              frozen.width = w;
              frozen.height = h;
              frozen.getContext('2d').drawImage(group, 0, 0);
              cacheGroup(root, l, frozen);
            }
          }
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
    if (f < e.scene.frames) layers(ctx, e.scene.layers, f, frames, ctx.canvas);
  }
  window.CutSceneRender = Object.freeze({ prepare, draw });
})();
