/* Shared frame compositor for the preview and the file encoder. Times are in seconds. */
(() => {
  'use strict';

  const surfaces = new WeakMap();
  const layouts = new Map();
  const fontFamily =
    'Pretendard, "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", Arial, sans-serif';
  const trailerFont = '"Galmuri Trailer", ' + fontFamily;
  const trailerPresets = new Set(['chapter-impact', 'feature-strip', 'end-lockup', 'desktop-copy']);
  let trailerFontReady;
  const segmenter =
    typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ko', { granularity: 'grapheme' }) : null;
  const clamp = (n, low = 0, high = 1) => Math.min(high, Math.max(low, n));
  const number = (n, fallback) => (Number.isFinite(n) ? n : fallback);
  // Project time is stored in seconds; sums of exact frame durations can differ by a few ulps.
  const beforeCut = (t, boundary) => t < boundary - 1e-9;
  const mix = (a, b, p) => a + (b - a) * p;
  const smooth = (n) => {
    const p = clamp(n);
    return p * p * (3 - 2 * p);
  };
  const strength = (e) => clamp(number(e.intensity, 1));
  const color = (e, fallback) =>
    typeof e.color === 'string' && CSS.supports('color', e.color) ? e.color : fallback;
  const graphemes = (text) =>
    segmenter
      ? Array.from(segmenter.segment(text), (part) => part.segment)
      : Array.from(text.normalize('NFC'));

  function stateFor(canvas) {
    if (!surfaces.has(canvas)) surfaces.set(canvas, { request: 0, buffers: new Map() });
    return surfaces.get(canvas);
  }

  function buffer(state, name, w, h) {
    let surface = state.buffers.get(name);
    if (!surface) {
      surface = document.createElement('canvas');
      state.buffers.set(name, surface);
    }
    if (surface.width !== w) surface.width = w;
    if (surface.height !== h) surface.height = h;
    return surface;
  }

  function solid(ctx, fill, x, y, w, h) {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
  }

  const matte = '#07090c';

  function drawFrame(ctx, frame, x, y, w, h, fx = 0.5, fy = 0.5, fit = 'cover') {
    if (!frame || w < 0.01 || h < 0.01) return;
    const sw = frame.videoWidth || frame.naturalWidth || frame.displayWidth || frame.width;
    const sh = frame.videoHeight || frame.naturalHeight || frame.displayHeight || frame.height;
    if (!(sw > 0 && sh > 0)) return;
    if (fit === 'contain') {
      const scale = Math.min(w / sw, h / sh);
      const dw = sw * scale;
      const dh = sh * scale;
      solid(ctx, matte, x, y, w, h);
      ctx.drawImage(frame, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
      return;
    }
    const scale = Math.max(w / sw, h / sh);
    const cropW = Math.min(sw, w / scale);
    const cropH = Math.min(sh, h / scale);
    ctx.drawImage(
      frame,
      (sw - cropW) * clamp(number(fx, 0.5)),
      (sh - cropH) * clamp(number(fy, 0.5)),
      cropW,
      cropH,
      x,
      y,
      w,
      h,
    );
  }

  function drawClip(ctx, frame, clip, w, h) {
    drawFrame(ctx, frame, 0, 0, w, h, clip?.focusX, clip?.focusY, clip?.fit);
  }

  function clipAt(clips, time) {
    let start = 0;
    for (let index = 0; index < clips.length; index++) {
      const clip = clips[index];
      const duration = Math.max(0, number(clip.duration, 0));
      if (duration && beforeCut(time, start + duration)) return { index, clip, start, end: start + duration };
      start += duration;
    }
    return null;
  }

  function edges(effect, t, seconds) {
    const ramp = Math.min(seconds, (effect.end - effect.start) / 2);
    if (!(ramp > 0)) return { enter: 1, leave: 1 };
    return { enter: smooth((t - effect.start) / ramp), leave: smooth((effect.end - t) / ramp) };
  }

  function splitScene(ctx, base, second, effect, t, w, h, endOnSecondary) {
    const power = strength(effect);
    const { enter, leave } = edges(effect, t, number(effect.ramp, 0.4));
    const ratio = clamp(number(effect.ratio, 0.5));
    const secFocusX = effect.secondaryFocusX;
    const secFocusY = effect.secondaryFocusY;
    const unit = Math.min(w, h);

    if (effect.preset === 'pip') {
      const appear = enter * (endOnSecondary ? 1 : leave);
      const expand = endOnSecondary ? 1 - leave : 0;
      const fraction = clamp(number(effect.ratio, 0.34));
      const focusX = mix(0.5, number(effect.focusX, 0.5), appear);
      const focusY = mix(0.5, number(effect.focusY, 0.5), appear);
      drawFrame(ctx, base, 0, 0, w, h, focusX, focusY);
      const inset = Math.min(unit * 0.045, (unit * (1 - fraction)) / 2);
      const iw = mix(w * fraction * mix(0.88, 1, appear), w, expand);
      const ih = mix(h * fraction * mix(0.88, 1, appear), h, expand);
      const x = mix(w - iw - inset, 0, expand);
      const y = mix(h - ih - inset + (1 - appear) * inset, 0, expand);
      if (iw < 0.01 || ih < 0.01) return;
      ctx.save();
      ctx.globalAlpha = appear;
      const border = Math.max(1, unit * 0.004) * (1 - expand);
      ctx.shadowColor = 'rgba(0,0,0,.55)';
      ctx.shadowBlur = unit * 0.022;
      solid(ctx, '#e8e9e8', x - border, y - border, iw + 2 * border, ih + 2 * border);
      ctx.shadowBlur = 0;
      drawFrame(
        ctx,
        second,
        x,
        y,
        iw,
        ih,
        mix(number(secFocusX, 0.5), 0.5, expand),
        mix(number(secFocusY, 0.5), 0.5, expand),
      );
      ctx.restore();
      return;
    }

    let boundary = mix(1, ratio, enter);
    boundary = endOnSecondary ? boundary * leave : mix(1, boundary, leave);
    const horizontal = effect.preset === 'horizontal';
    const axis = horizontal ? h : w;
    const cut = Math.round(axis * boundary);
    const fx = mix(0.5, number(effect.focusX, 0.5), enter * (endOnSecondary ? 1 : leave));
    const fy = mix(0.5, number(effect.focusY, 0.5), enter * (endOnSecondary ? 1 : leave));
    // Blend secondary framing into the next clip's ordinary centered crop at the cut.
    const focusBlend = endOnSecondary ? leave : 1;
    const sx = mix(0.5, number(secFocusX, 0.5), focusBlend);
    const sy = mix(0.5, number(secFocusY, 0.5), focusBlend);
    const line = cut > 0 && cut < axis ? Math.max(1, unit * 0.003) * enter * leave * power : 0;
    if (horizontal) {
      drawFrame(ctx, base, 0, 0, w, cut, fx, fy);
      drawFrame(ctx, second, 0, cut, w, h - cut, sx, sy);
      solid(ctx, 'rgba(238,240,238,.9)', 0, cut - line / 2, w, line);
    } else {
      drawFrame(ctx, base, 0, 0, cut, h, fx, fy);
      drawFrame(ctx, second, cut, 0, w - cut, h, sx, sy);
      solid(ctx, 'rgba(238,240,238,.9)', cut - line / 2, 0, line, h);
    }
  }

  function blendTransition(ctx, state, incoming, clip, effect, t, w, h) {
    if (!incoming) return;
    const power = strength(effect);
    const phase = clamp((t - effect.start) / (effect.end - effect.start));
    const p = mix(phase, smooth(phase), power);
    ctx.save();
    if (effect.preset === 'wipe') {
      const mask = buffer(state, 'wipe', w, h).getContext('2d');
      mask.save();
      mask.clearRect(0, 0, w, h);
      drawClip(mask, incoming, clip, w, h);
      const soft = Math.max(1, w * mix(0.02, 0.085, power));
      const edge = mix(-soft, w, p);
      const gradient = mask.createLinearGradient(edge, 0, edge + soft, 0);
      gradient.addColorStop(0, '#fff');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      mask.globalCompositeOperation = 'destination-in';
      solid(mask, gradient, 0, 0, w, h);
      mask.restore();
      ctx.drawImage(mask.canvas, 0, 0);
    } else {
      ctx.globalAlpha = p;
      if (clip.fit === 'contain') {
        // Fade the picture and its opaque bars together at a single opacity.
        const layer = buffer(state, 'blend-shot', w, h).getContext('2d');
        drawClip(layer, incoming, clip, w, h);
        ctx.drawImage(layer.canvas, 0, 0);
      } else {
        drawClip(ctx, incoming, clip, w, h);
      }
      if (effect.preset === 'dip') {
        ctx.globalAlpha = (1 - Math.abs(2 * p - 1)) * power;
        solid(ctx, '#060708', 0, 0, w, h);
      }
    }
    ctx.restore();
  }

  function random(seed) {
    let n = Math.imul(seed ^ (seed >>> 16), 0x21f0aaad);
    n = Math.imul(n ^ (n >>> 15), 0x735a2d97);
    return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
  }

  let grain;
  let scan;
  function texture(ctx, kind, unit, alpha, tick) {
    if (alpha <= 0) return;
    if (!grain && kind === 'noise') {
      grain = document.createElement('canvas');
      grain.width = grain.height = 96;
      const g = grain.getContext('2d');
      const data = g.createImageData(96, 96);
      for (let i = 0; i < data.data.length; i += 4) {
        const value = Math.floor(255 * random(i + 13));
        data.data.set([value, value, value, 255], i);
      }
      g.putImageData(data, 0, 0);
    } else if (!scan && kind === 'lines') {
      scan = document.createElement('canvas');
      scan.width = 1;
      scan.height = 4;
      solid(scan.getContext('2d'), '#030408', 0, 3, 1, 1);
    }
    const noise = kind === 'noise';
    const pitch = noise ? unit / 440 : unit / 620;
    const pattern = ctx.createPattern(noise ? grain : scan, 'repeat');
    const matrix = new DOMMatrix().scale(pitch, pitch);
    if (noise)
      matrix.translateSelf(Math.floor(96 * random(tick + 33)), Math.floor(96 * random(tick + 603)));
    pattern.setTransform(matrix);
    ctx.save();
    ctx.globalAlpha = alpha;
    solid(ctx, pattern, 0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.restore();
  }

  function tintedCopy(state, frame, key, tint, w, h) {
    const layer = buffer(state, key, w, h).getContext('2d');
    layer.save();
    layer.drawImage(frame, 0, 0);
    layer.globalCompositeOperation = 'multiply';
    solid(layer, tint, 0, 0, w, h);
    layer.restore();
    return layer.canvas;
  }

  function crt(ctx, state, effect, t, w, h) {
    const power = strength(effect);
    if (!power) return;
    const unit = Math.min(w, h);
    const tick = Math.floor(t * 24 + 1e-7);
    const mode = effect.preset;
    ctx.save();
    if (mode === 'rgb') {
      const red = tintedCopy(state, ctx.canvas, 'red', '#ff0000', w, h);
      const cyan = tintedCopy(state, ctx.canvas, 'cyan', '#00ffff', w, h);
      const shift = unit * 0.0035 * power;
      solid(ctx, '#000', 0, 0, w, h);
      // Keep edge pixels covered when the color channels offset in opposite directions.
      ctx.drawImage(red, -shift, 0);
      ctx.drawImage(red, w - 1, 0, 1, h, w - shift, 0, shift, h);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(cyan, shift, 0);
      ctx.drawImage(cyan, 0, 0, 1, h, 0, 0, shift, h);
      ctx.globalCompositeOperation = 'source-over';
    } else if (mode === 'phosphor') {
      const phosphor = buffer(state, 'phosphor', w, h).getContext('2d');
      phosphor.save();
      phosphor.filter = 'grayscale(1)';
      phosphor.drawImage(ctx.canvas, 0, 0);
      phosphor.filter = 'none';
      phosphor.globalCompositeOperation = 'multiply';
      solid(phosphor, '#88ffc0', 0, 0, w, h);
      phosphor.restore();
      ctx.globalAlpha = power * 0.9;
      ctx.drawImage(phosphor.canvas, 0, 0);
      ctx.globalAlpha = 1;
    } else if (mode === 'vhs') {
      const tape = buffer(state, 'tape', w, h).getContext('2d');
      tape.drawImage(ctx.canvas, 0, 0);
      const pulse = random(tick + 437);
      for (let i = 0; i < 3; i++) {
        const seed = tick * 13 + i * 61;
        const y = Math.floor(random(seed + 8) * (h - 1));
        const thickness = Math.min(h - y, Math.max(1, unit * (0.002 + 0.012 * random(seed + 41))));
        const dx = (random(seed + 89) - 0.5) * w * (pulse > 0.85 ? 0.042 : 0.01) * power;
        ctx.drawImage(tape.canvas, 0, y, w, thickness, dx, y, w, thickness);
      }
      const band = ((t * 0.21 + 0.18) % 1) * (h + unit * 0.08) - unit * 0.08;
      const glow = ctx.createLinearGradient(0, band, 0, band + unit * 0.065);
      glow.addColorStop(0, 'rgba(250,240,230,0)');
      glow.addColorStop(0.75, 'rgba(250,240,230,.10)');
      glow.addColorStop(1, 'rgba(250,240,230,0)');
      ctx.globalAlpha = power;
      solid(ctx, glow, 0, band, w, unit * 0.065);
      ctx.globalAlpha = 1;
      texture(ctx, 'noise', unit, (0.08 + pulse * 0.045) * power, tick);
    }
    texture(ctx, 'lines', unit, power * (mode === 'scanline' ? 0.61 : 0.32), tick);
    const shade = ctx.createRadialGradient(w / 2, h / 2, unit * 0.27, w / 2, h / 2, Math.hypot(w, h) / 2);
    shade.addColorStop(0, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,0,.72)');
    ctx.globalAlpha = power * (mode === 'scanline' || mode === 'phosphor' ? 0.46 : 0.23);
    solid(ctx, shade, 0, 0, w, h);
    ctx.restore();
  }

  // These transitions follow each shot's own source clock on both sides of its cut.
  // A signal switch loses vertical hold, bends the top scanlines and briefly drops line data.
  // Sampling the composed shot also makes its titles travel with the raster.
  function syncBreak(ctx, state, effect, t, w, h) {
    const phase = clamp((t - effect.start) / (effect.end - effect.start));
    const power = strength(effect) * smooth(1 - Math.abs(phase * 2 - 1));
    if (!power) return;
    const tick = Math.floor((t - effect.start) * 60 + 0.00001);
    const seed = tick * 137 + Math.round(effect.start * 997);
    const frame = buffer(state, 'sync-input', w, h);
    frame.getContext('2d').drawImage(ctx.canvas, 0, 0);
    const raster = buffer(state, 'sync-raster', w, h);
    const rows = raster.getContext('2d');
    solid(rows, '#071115', 0, 0, w, h);
    const tracking = (0.09 + phase * 0.76) * h;
    const direction = phase < 0.5 ? 1 : -1;
    const pitch = Math.max(1, Math.round(h / 210));
    for (let y = 0; y < h; y += pitch) {
      const line = y / h;
      const hook = 0.14 * Math.exp(-line * 8) * Math.sin(line * 14 + 1.1);
      const distance = (y - tracking) / (h * 0.062);
      const tear = Math.exp(-distance * distance) * (0.045 + random(seed + y) * 0.085);
      const offset = Math.round(direction * w * power * (hook + tear));
      const height = Math.min(pitch, h - y);
      rows.drawImage(frame, 0, y, w, height, offset, y, w, height);
    }
    const roll = Math.round(power * power * h * (phase < 0.5 ? 0.18 : -0.11));
    ctx.drawImage(raster, 0, roll);
    if (roll) {
      ctx.drawImage(raster, 0, roll + (roll > 0 ? -h : h));
      solid(ctx, 'rgba(5,12,15,.85)', 0, roll > 0 ? roll : roll + h, w, Math.max(1, h * .011 * power));
    }
    // A narrow burst of zero-mean snow crosses the cut. Sparse dropouts last a scanline.
    const noise = buffer(state, 'sync-snow', 280, 20);
    const nctx = noise.getContext('2d');
    const data = nctx.createImageData(noise.width, noise.height);
    for (let i = 0; i < data.data.length; i += 4) {
      const level = Math.round(random(seed * 421 + i) * 232);
      data.data[i] = data.data[i + 1] = data.data[i + 2] = level;
      data.data[i + 3] = 255;
    }
    nctx.putImageData(data, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = power * .78;
    ctx.drawImage(noise, 0, tracking + roll, w, Math.max(2, h * .047 * power));
    ctx.globalAlpha = power * .66;
    for (let i = 0; i < 25; i++) {
      const s = seed + i * 19;
      solid(ctx, i % 3 ? '#d4e2da' : '#070d10', w * random(s), h * random(s + 1),
        w * (.006 + .12 * random(s + 2)), Math.max(1, Math.round(h / 480)));
    }
    ctx.restore();
  }

  function cutTransition(ctx, state, effect, t, w, h) {
    const phase = clamp((t - effect.start) / (effect.end - effect.start));
    const lead = CutTimeline.transitionLead(effect.preset);
    const envelope = phase < lead ? phase / lead : lead === 1 ? 1 : (1 - phase) / (1 - lead);
    const amount = smooth(envelope) * strength(effect);
    if (amount <= 0) return;
    ctx.save();
    if (effect.preset.startsWith('fade-')) {
      ctx.globalAlpha = amount;
      solid(ctx, effect.preset === 'fade-white' ? '#fff' : '#000', 0, 0, w, h);
    } else {
      const frame = buffer(state, 'cut-frame', w, h).getContext('2d');
      frame.drawImage(ctx.canvas, 0, 0);
      const unit = Math.min(w, h);
      const tick = Math.floor(t * 30 + 1e-7);
      if (effect.preset === 'crt-power') {
        const height = Math.max(1, h * (1 - Math.pow(amount, 1.4)));
        const width = Math.max(2, w * (1 - 0.97 * Math.pow(amount, 12)));
        const left = (w - width) / 2,
          top = (h - height) / 2;
        solid(ctx, '#020403', 0, 0, w, h);
        ctx.drawImage(frame.canvas, left, top, width, height);
        texture(ctx, 'lines', unit, amount * 0.3, tick);
        ctx.globalAlpha = amount ** 3;
        ctx.shadowColor = '#adffd8';
        ctx.shadowBlur = unit * 0.018;
        solid(ctx, '#dbffea', left, h / 2, width, Math.max(1, unit * 0.003));
      } else if (effect.preset === 'crt-roll') {
        const shift = smooth(phase) * h;
        ctx.globalAlpha = amount;
        ctx.drawImage(frame.canvas, 0, shift);
        ctx.drawImage(frame.canvas, 0, shift - h);
        const band = Math.max(3, h * 0.08);
        const grad = ctx.createLinearGradient(0, shift - band, 0, shift + band);
        grad.addColorStop(0, 'transparent');
        grad.addColorStop(0.48, 'rgba(4,10,12,.86)');
        grad.addColorStop(0.53, 'rgba(216,237,236,.77)');
        grad.addColorStop(1, 'transparent');
        solid(ctx, grad, 0, shift - band, w, band * 2);
        texture(ctx, 'noise', unit * 2.3, amount * 0.3, tick);
        texture(ctx, 'lines', unit, amount * 0.5, tick);
      } else if (effect.preset === 'crt-glitch') {
        for (let i = 0; i < 8; i++) {
          const seed = tick * 19 + i * 73;
          const y = Math.floor(random(seed + 5) * (h - 1));
          const band = Math.min(h - y, Math.max(1, h * (0.015 + 0.085 * random(seed + 29))));
          const dx = (random(seed + 47) - 0.5) * w * 0.3 * amount;
          ctx.drawImage(frame.canvas, 0, y, w, band, dx, y, w, band);
          ctx.drawImage(frame.canvas, 0, y, w, band, dx + (dx > 0 ? -w : w), y, w, band);
        }
        crt(ctx, state, { preset: 'rgb', intensity: amount }, t, w, h);
        texture(ctx, 'noise', unit * 2.3, 0.37 * amount, tick);
      } else if (effect.preset === 'zoom-through') {
        const zoom = 1 + 0.38 * amount;
        ctx.drawImage(frame.canvas, ((1 - zoom) * w) / 2, ((1 - zoom) * h) / 2, w * zoom, h * zoom);
      }
    }
    ctx.restore();
  }

  // Lay out the entire caption before revealing it. A typewriter never shifts earlier letters.
  function textLayout(ctx, text, font, maxWidth) {
    const key = JSON.stringify([text, font, maxWidth]);
    if (layouts.has(key)) return layouts.get(key);
    ctx.font = font;
    const rows = [];
    let runs = [];
    let width = 0;
    let word = 0;
    let glyph = 0;
    let space = 0;
    function finishRow() {
      rows.push({ runs, width });
      runs = [];
      width = 0;
      space = 0;
    }
    function append(part, chars, index) {
      const advance = ctx.measureText(part).width;
      const offset = width + (runs.length ? space : 0);
      runs.push({ text: part, chars, word: index, glyph, x: offset });
      glyph += chars.length;
      width = offset + advance;
      space = 0;
    }
    for (const token of text.replace(/\r\n?/g, '\n').match(/\n|[^\S\n]+|\S+/gu) || []) {
      if (token === '\n') {
        finishRow();
        continue;
      }
      if (/^\s/u.test(token)) {
        space = ctx.measureText(token).width;
        continue;
      }
      const chars = graphemes(token);
      const advance = ctx.measureText(token).width;
      if (runs.length && width + space + advance > maxWidth) finishRow();
      if (advance <= maxWidth) {
        append(token, chars, word);
      } else {
        let chunk = '';
        let chunkChars = [];
        for (const char of chars) {
          if (chunk && ctx.measureText(chunk + char).width > maxWidth) {
            append(chunk, chunkChars, word);
            finishRow();
            chunk = '';
            chunkChars = [];
          }
          chunk += char;
          chunkChars.push(char);
        }
        if (chunk) append(chunk, chunkChars, word);
      }
      word++;
    }
    finishRow();
    const result = {
      rows,
      width: rows.reduce((max, row) => Math.max(max, row.width), 0),
      count: glyph,
      words: word,
      font,
    };
    if (layouts.size >= 100) layouts.delete(layouts.keys().next().value);
    layouts.set(key, result);
    return result;
  }

  function fitText(ctx, text, size, weight, width, maxHeight, family = fontFamily) {
    let layout;
    for (let attempt = 0; attempt < 4; attempt++) {
      layout = textLayout(ctx, text, weight + ' ' + size.toFixed(2) + 'px ' + family, width);
      const height = layout.rows.length * size * 1.29;
      if (height <= maxHeight || size <= 4 || attempt === 3) break;
      size = Math.max(4, size * Math.min(0.94, Math.sqrt(maxHeight / height)));
    }
    const step = size * 1.29;
    return { ...layout, size, step, height: step * layout.rows.length };
  }

  function pill(ctx, x, y, w, h, radius, fill) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.max(0, Math.min(radius, w / 2, h / 2)));
    ctx.fillStyle = fill;
    ctx.fill();
  }

  function highlightedWord(e, time, count) {
    const timings = e.wordTimes || e.wordTimings;
    const dt = time - e.start;
    if (Array.isArray(timings) && timings.length) {
      for (let i = 0; i < Math.min(count, timings.length); i++) {
        const item = timings[i];
        const start = typeof item === 'number' ? item : item?.start;
        const nextItem = timings[i + 1];
        const next = typeof nextItem === 'number' ? nextItem : nextItem?.start;
        const end = number(item?.end, number(next, e.end - e.start));
        if (dt >= start && dt < end) return i;
      }
      return -1;
    }
    return Math.min(count - 1, Math.floor((dt / (e.end - e.start)) * count));
  }

  function caption(ctx, e, t, w, h) {
    const text = String(e.text ?? '');
    if (!text.trim()) return;
    if (e.preset === 'desktop-copy') {
      const unit = Math.min(w, h);
      const layout = fitText(ctx, text, unit * .067, 700, w * .84, h * .48, trailerFont);
      const pad = unit * .055;
      const left = clamp(w * number(e.x, .5) - layout.width / 2, pad, w - pad - layout.width);
      const top = clamp(h * number(e.y, .76) - layout.height / 2, pad, h - pad - layout.height);
      const ink = color(e, '#f5d38e');
      const { leave } = edges(e, t, .12);
      ctx.save();
      ctx.font = layout.font;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(1, unit * .005);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#12282a';
      for (const [i, row] of layout.rows.entries()) {
        const enter = smooth((t - e.start - Math.min(i * .038, (e.end - e.start) * .12)) /
          Math.min(.18, (e.end - e.start) * .28));
        ctx.globalAlpha = mix(1, enter * leave, strength(e));
        const y = top + (i + .5) * layout.step + (1 - enter) * strength(e) * unit * .027;
        for (const run of row.runs) {
          const x = left + run.x;
          ctx.strokeText(run.text, x, y);
          ctx.fillStyle = '#18282b';
          ctx.fillText(run.text, x + unit * .002, y + unit * .004);
          ctx.fillStyle = i === layout.rows.length - 1 ? ink : '#f5f2e5';
          ctx.fillText(run.text, x, y);
        }
      }
      ctx.restore();
      return;
    }
    if (trailerPresets.has(e.preset)) {
      trailerCaption(ctx, e, t, w, h, text);
      return;
    }
    const unit = Math.min(w, h);
    const power = strength(e);
    const layout = fitText(ctx, text, unit * 0.062, 750, w * 0.85, h * 0.75);
    const pad = layout.size * 0.32;
    const safe = unit * 0.035;
    const halfWidth = layout.width / 2 + pad;
    const cx = clamp(w * number(e.x, 0.5), safe + halfWidth, w - safe - halfWidth);
    const cy = clamp(h * number(e.y, 0.82), safe + layout.height / 2, h - safe - layout.height / 2);
    const { enter, leave } = edges(e, t, 0.15);
    const preset = e.preset;
    const active = preset === 'highlight' ? highlightedWord(e, t, layout.words) : -1;
    const accent = color(e, preset === 'highlight' ? '#ffe36a' : '#ffffff');
    const dt = t - e.start;
    const revealTime = Math.min((e.end - e.start) * 0.7, Math.max(0.18, layout.count / 16));
    const typed =
      preset === 'typewriter'
        ? Math.min(
            layout.count,
            Math.floor(mix(layout.count, layout.count * clamp(dt / revealTime), power)),
          )
        : layout.count;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalAlpha = mix(1, enter * leave, power);
    if (preset === 'pop') {
      const p = clamp(dt / Math.min(0.32, (e.end - e.start) * 0.45));
      const overshoot = 1 + 2.3 * (p - 1) ** 3 + 1.3 * (p - 1) ** 2;
      const scale = mix(1, mix(0.77, 1, overshoot), power);
      ctx.scale(scale, scale);
    }
    ctx.font = layout.font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let i = 0; i < layout.rows.length; i++) {
      const row = layout.rows[i];
      if (!row.runs.length || typed <= row.runs[0].glyph) continue;
      const x = -row.width / 2;
      const y = (i + 0.5) * layout.step - layout.height / 2;
      pill(
        ctx,
        x - pad,
        y - layout.step * 0.45,
        row.width + pad * 2,
        layout.step * 0.91,
        layout.size * 0.13,
        'rgba(10,12,15,.74)',
      );
      for (const run of row.runs) {
        const visible = typed - run.glyph;
        if (visible <= 0) break;
        ctx.fillStyle = preset === 'highlight' && run.word !== active ? '#ffffff' : accent;
        const part = visible >= run.chars.length ? run.text : run.chars.slice(0, visible).join('');
        ctx.fillText(part, x + run.x, y);
      }
    }
    ctx.restore();
  }

  function printRows(ctx, layout, x, top, centered, fill) {
    ctx.font = layout.font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = fill;
    for (let i = 0; i < layout.rows.length; i++) {
      const row = layout.rows[i];
      const left = centered ? x - row.width / 2 : x;
      for (const run of row.runs) ctx.fillText(run.text, left + run.x, top + (i + 0.5) * layout.step);
    }
  }

  // A native pixel grid keeps outlines, corners and the Korean glyphs crisp at export sizes.
  function chapterBackdrop(ctx, w, h) {
    const sky = ctx.createLinearGradient(0, 0, w * 0.26, h);
    sky.addColorStop(0, '#201a2b');
    sky.addColorStop(0.65, '#544258');
    sky.addColorStop(1, '#80657a');
    solid(ctx, sky, 0, 0, w, h);
    for (let i = 0; i < 54; i++) {
      const x = Math.floor(random(i * 17 + 5) * w),
        y = Math.floor(random(i * 13 + 9) * h * 0.67);
      solid(ctx, i % 5 === 0 ? '#8c778b' : '#64556f', x, y, 1, 1);
    }
    // Two ranks of file towers; the folded top corners echo the game's file icons.
    for (let layer = 0; layer < 2; layer++) {
      const step = layer ? 29 : 17,
        base = layer ? 0.93 : 0.85;
      for (let i = -1; i * step < w + step; i++) {
        const x = i * step + (layer ? 8 : 0),
          noise = random(i + layer * 89 + 21);
        const edgeWeight = Math.abs((x + step * 0.5) / w - 0.5) * 2;
        const top = Math.round(h * (base - noise * 0.15 - edgeWeight * 0.11));
        const width = Math.round(step * (0.56 + noise * 0.33)),
          fold = Math.max(2, Math.round(width * 0.25));
        const ink = layer ? '#221b2b' : '#3e3046';
        solid(ctx, ink, x, top + fold, width, h - top);
        for (let r = 0; r < fold; r++) solid(ctx, ink, x, top + r, width - fold + r, 1);
        solid(ctx, layer ? '#3b2c40' : '#534058', x + width - fold, top + fold, fold, 1);
        if (layer && i % 3 === 0) {
          solid(ctx, '#4e394d', x + 3, top + fold + 6, Math.max(2, width - 9), 1);
          solid(ctx, '#4e394d', x + 3, top + fold + 9, 4, 1);
        }
      }
    }
  }

  function trailerCaption(ctx, e, t, width, height, text) {
    const w = Math.round((240 * width) / Math.min(width, height)),
      h = Math.round((240 * height) / Math.min(width, height));
    const state = stateFor(ctx.canvas);
    const plate = buffer(state, 'trailer-lettering', w, h);
    const g = plate.getContext('2d');
    // This canvas is reused between cues, including after the strip's exit fade.
    g.globalAlpha = 1;
    g.clearRect(0, 0, w, h);
    const chapter = e.preset === 'chapter-impact',
      strip = e.preset === 'feature-strip',
      ending = !chapter && !strip;
    if (chapter) chapterBackdrop(g, w, h);
    if (ending) {
      const shade = g.createLinearGradient(0, 0, w * 0.77, h * 0.8);
      shade.addColorStop(0, 'rgba(28,16,39,.28)');
      shade.addColorStop(0.65, 'rgba(35,18,42,.62)');
      shade.addColorStop(1, 'rgba(23,12,29,.93)');
      solid(g, shade, 0, 0, w, h);
    }
    const [first, ...other] = text.trim().split(/\r?\n/u);
    const maxWidth = w * (ending ? 0.84 : 0.88),
      maxHeight = h * (strip ? 0.4 : 0.68);
    let size = strip ? 20 : ending ? 28 : 32;
    // Keep a single-word game name together when switching from landscape to Shorts.
    if (ending) {
      g.font = '700 ' + size + 'px ' + trailerFont;
      size = Math.min(
        size,
        Math.max(16, Math.floor((size * maxWidth) / Math.max(1, g.measureText(first).width))),
      );
    }
    const title = fitText(g, ending ? first : text, size, 700, maxWidth, maxHeight, trailerFont);
    const sub =
      ending && other.join('').trim()
        ? fitText(g, other.join('\n').trim(), 16, 700, maxWidth, h * 0.2, trailerFont)
        : null;
    const gap = sub ? 5 : 0;
    const block = title.height + (sub ? gap + sub.height : 0);
    const scale = Math.min(1, maxHeight / block, maxWidth / Math.max(title.width, sub?.width || 0, 1));
    const half = Math.max(title.width, sub?.width || 0) * scale * 0.5;
    const margin = w * 0.06;
    const cx = clamp(w * number(e.x, ending ? 0.62 : 0.5), half + margin, w - half - margin);
    const cy = clamp(
      h * number(e.y, strip ? 0.89 : ending ? 0.67 : 0.5),
      (block * scale) / 2 + 6,
      h - (block * scale) / 2 - 6,
    );
    if (strip) {
      const band = Math.ceil(title.height * scale + 12);
      const top = Math.floor(cy - band * 0.75),
        bottom = Math.ceil(cy + band * 0.68);
      const shade = g.createLinearGradient(0, top, 0, bottom);
      shade.addColorStop(0, 'rgba(9,8,14,0)');
      shade.addColorStop(0.27, 'rgba(9,8,14,.77)');
      shade.addColorStop(0.7, 'rgba(9,8,14,.88)');
      shade.addColorStop(1, 'rgba(9,8,14,0)');
      const fade = Math.min(1, (t - e.start) / 0.1, (e.end - t) / 0.14);
      g.globalAlpha = mix(1, clamp(fade), strength(e));
      solid(g, shade, 0, top, w, bottom - top);
    }
    const elapsed = Math.max(0, t - e.start);
    const entrance = 1 - clamp(elapsed / Math.min(ending ? 0.34 : 0.25, (e.end - e.start) * 0.32));
    const zoom = entrance ** 2 * strength(e);
    g.save();
    g.translate(Math.round(cx), Math.round(cy));
    g.scale(scale, scale);
    // The short streaks collapse into lettering that holds still until the cut.
    g.scale(1 + zoom * (ending ? 0.1 : 0.38), 1 + zoom * (ending ? 0.06 : 0.22));
    function letters(layout, top, ink, streak) {
      g.font = layout.font;
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      g.lineJoin = 'round';
      g.lineWidth = layout.size >= 25 ? 3.5 : 2.5;
      for (let i = 0; i < layout.rows.length; i++) {
        const row = layout.rows[i],
          y = Math.round(top + (i + 0.5) * layout.step);
        for (const run of row.runs) {
          const x = Math.round(run.x - row.width / 2);
          if (streak && zoom > 0.02) {
            g.fillStyle = 'rgba(221,213,240,.20)';
            for (const offset of [-7, -3, 3, 7]) g.fillText(run.text, x + zoom * offset, y);
          }
          g.strokeStyle = '#1c1524';
          g.strokeText(run.text, x, y + 2);
          g.fillStyle = '#60435f';
          g.fillText(run.text, x, y + 2);
          g.strokeStyle = '#211929';
          g.strokeText(run.text, x, y);
          g.fillStyle = ink;
          g.fillText(run.text, x, y);
        }
      }
    }
    letters(title, -block / 2, color(e, ending ? '#fae4ef' : '#e3d9f4'), true);
    if (sub) {
      g.globalAlpha = 1 - clamp((0.18 - elapsed) / 0.18) * strength(e);
      letters(sub, -block / 2 + title.height + gap, '#d9c9dc', false);
    }
    g.restore();
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(plate, 0, 0, width, height);
    ctx.restore();
  }

  function motion(ctx, e, t, w, h) {
    const unit = Math.min(w, h);
    const text = String(e.text ?? '').trim();
    const power = strength(e);
    const { enter, leave } = edges(e, t, 0.34);
    const appear = mix(1, enter * leave, power);
    const accent = color(e, '#adf28c');
    ctx.save();
    ctx.globalAlpha = appear;
    if (e.preset === 'target') {
      const x = w * clamp(number(e.x, 0.5));
      const y = h * clamp(number(e.y, 0.5));
      const r = unit * 0.094 * mix(1.26, 1, appear);
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1, unit * 0.004);
      ctx.shadowColor = '#111';
      ctx.shadowBlur = unit * 0.006;
      for (let i = 0; i < 4; i++) {
        const angle = (i * Math.PI) / 2 + 0.12;
        ctx.beginPath();
        ctx.arc(x, y, r, angle, angle + Math.PI * 0.39);
        ctx.stroke();
      }
      const arm = unit * 0.015;
      ctx.beginPath();
      ctx.moveTo(x - arm, y);
      ctx.lineTo(x + arm, y);
      ctx.moveTo(x, y - arm);
      ctx.lineTo(x, y + arm);
      ctx.stroke();
      ctx.shadowBlur = 0;
      if (text) {
        const label = fitText(ctx, text, unit * 0.033, 700, w * 0.7, h * 0.3);
        const bottom = y + r + unit * 0.02;
        const top =
          bottom + label.height + unit * 0.02 <= h
            ? bottom
            : Math.max(unit * 0.02, y - r - unit * 0.02 - label.height);
        const half = label.width / 2 + unit * 0.02;
        const cx = clamp(x, half, w - half);
        pill(ctx, cx - half, top, half * 2, label.height, unit * 0.005, 'rgba(7,11,13,.82)');
        printRows(ctx, label, cx, top, true, accent);
      }
    } else if (e.preset === 'lowerthird' && text) {
      const [name, ...rest] = text.split(/\r?\n/);
      const primary = fitText(ctx, name, unit * 0.064, 750, w * 0.76, h * 0.38);
      const secondary = rest.length
        ? fitText(ctx, rest.join('\n'), unit * 0.038, 500, w * 0.76, h * 0.24)
        : null;
      const pad = unit * 0.027;
      const bw = Math.max(primary.width, secondary?.width || 0) + pad * 2;
      const bh = primary.height + (secondary?.height || 0) + pad * 1.35;
      const x = clamp(w * number(e.x, 0.075), 0, w - bw) - (1 - appear) * unit * 0.095;
      const y = clamp(h * number(e.y, 0.77) - bh / 2, 0, h - bh);
      solid(ctx, 'rgba(8,12,17,.89)', x, y, bw, bh);
      solid(ctx, accent, x, y, unit * 0.007, bh);
      printRows(ctx, primary, x + pad, y + pad * 0.65, false, '#fff');
      if (secondary)
        printRows(ctx, secondary, x + pad, y + pad * 0.65 + primary.height, false, '#d2d7dc');
    } else if (text) {
      const title = fitText(ctx, text, unit * 0.092, 800, w * 0.84, h * 0.63);
      const margin = unit * 0.032;
      const cx = clamp(w * number(e.x, 0.5), title.width / 2 + margin, w - title.width / 2 - margin);
      const cy = clamp(h * number(e.y, 0.5), title.height / 2 + margin, h - title.height / 2 - margin);
      const dy = (1 - appear) * unit * 0.035;
      ctx.shadowColor = 'rgba(0,0,0,.88)';
      ctx.shadowBlur = unit * 0.013;
      ctx.shadowOffsetY = unit * 0.003;
      printRows(ctx, title, cx, cy - title.height / 2 + dy, true, '#fff');
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      const bar = unit * 0.13 * appear;
      solid(ctx, accent, cx - bar / 2, cy + title.height / 2 + unit * 0.012 + dy, bar, unit * 0.004);
    }
    ctx.restore();
  }

  async function draw(canvas, project, time, assets, getFrame) {
    const state = stateFor(canvas);
    const request = ++state.request;
    const clips = project.clips || [];
    const duration = clips.reduce((sum, clip) => sum + Math.max(0, number(clip.duration, 0)), 0);
    const end = (project.audio || []).reduce((last, c) => Math.max(last, c.start + c.duration), duration);
    const t = clamp(number(time, 0), 0, Math.max(0, CutScene.horizon(project,end) - 0.000001));
    const active = (project.effects || []).filter((e) => !beforeCut(t, e.start) && beforeCut(t, e.end));
    if (active.some((e) => e.type === 'caption' && trailerPresets.has(e.preset)) && document.fonts) {
      trailerFontReady ??= document.fonts.load('700 16px "Galmuri Trailer"', '가').catch(() => []);
      await trailerFontReady;
      if (request !== state.request) return false;
    }
    const current = t < duration ? clipAt(clips, t) : null;
    const next = current && clips.slice(current.index + 1).find((clip) => clip.duration > 0);
    const split = active.findLast((e) => e.type === 'split' && assets.has(e.assetId));
    const transition =
      current &&
      active.findLast(
        (e) =>
          e.type === 'transition' &&
          (e.targetClipId
            ? e.targetClipId === current.clip.id || e.targetClipId === next?.id
            : Math.abs(e.end - current.end) < 0.0001),
      );
    const spec = transition && CutTimeline.transitionPresets[transition.preset];
    const useBlend = transition && (!spec || spec.blend);
    const signalSwitch = transition?.preset === 'crt-sync-break';
    const read = (assetId, offset) => {
      const asset = assets.get(assetId);
      if (!asset) return null;
      const limit = Number.isFinite(asset.duration) ? Math.max(0, asset.duration - 0.000001) : Infinity;
      return getFrame(asset, clamp(offset, 0, limit));
    };
    const scenes = active.filter(e => e.type === 'scene');
    let frames;
    try {
      frames = await Promise.all([
        current
          ? read(current.clip.assetId, number(current.clip.sourceStart, 0) + t - current.start)
          : null,
        split ? read(split.assetId, number(split.sourceStart, 0) + t - split.start) : null,
        useBlend && next ? read(next.assetId, number(next.sourceStart, 0) - (current.end - t)) : null,
        ...scenes.map(e => CutSceneRender.prepare(e, t, read, canvas, project.sceneFonts, project.sceneModels)),
      ]);
    } catch (error) {
      if (request !== state.request) return false;
      throw error;
    }
    if (request !== state.request) return false;
    const [base, second, incoming] = frames;
    const { width: w, height: h } = canvas;
    if (!w || !h) return false;
    const ctx = canvas.getContext('2d');
    ctx.save();
    try {
      ctx.resetTransform();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      solid(ctx, matte, 0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      if (split && second) {
        // Expand to the next shot only when its source time also continues the inset shot.
        const secondaryEnd = number(split.sourceStart, 0) + split.end - split.start;
        const endOnSecondary =
          next?.assetId === split.assetId &&
          Math.abs(split.end - current.end) < 0.0001 &&
          Math.abs(number(next.sourceStart, 0) - secondaryEnd) <= 1 / 30;
        splitScene(ctx, base, second, split, t, w, h, endOnSecondary);
      } else {
        drawClip(ctx, base, current?.clip, w, h);
      }
      if (useBlend) blendTransition(ctx, state, incoming, next, transition, t, w, h);
      else if (transition && !signalSwitch) cutTransition(ctx, state, transition, t, w, h);
      for (const e of active) if (e.type === 'crt') crt(ctx, state, e, t, w, h);
      for (const e of active) if (e.type === 'motion') motion(ctx, e, t, w, h);
      for (const e of active) if (e.type === 'caption') caption(ctx, e, t, w, h);
      if (signalSwitch) syncBreak(ctx, state, transition, t, w, h);
      scenes.forEach((e,i) => CutSceneRender.draw(ctx,e,t,frames[3+i]));
    } finally {
      ctx.restore();
    }
    return true;
  }

  window.StudioRender = Object.freeze({ draw });
})();
