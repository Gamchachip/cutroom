// Sample the actual reference independently of the editing timeline. A track rectangle
// identifies a visible detail in the LAST sample, so dropped objects can be traced backwards.
(() => {
  'use strict';
  function validBox(box) {
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return false;
    const [x, y, w, h] = box;
    return x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1.000001 && y + h <= 1.000001;
  }
  function pixelBox(box, w, h) {
    const x = Math.min(w - 1, Math.round(box[0] * w)),
      y = Math.min(h - 1, Math.round(box[1] * h));
    return [
      x,
      y,
      Math.max(1, Math.min(w - x, Math.round(box[2] * w))),
      Math.max(1, Math.min(h - y, Math.round(box[3] * h))),
    ];
  }
  // A local change can be large even when it moves too few pixels to win a scene-cut ranking.
  function localChange(before, after, w, h) {
    const means = [];
    for (let row = 0; row < 4; row++)
      for (let col = 0; col < 4; col++) {
        let total = 0,
          count = 0;
        for (let y = Math.floor((row * h) / 4); y < Math.floor(((row + 1) * h) / 4); y++)
          for (let x = Math.floor((col * w) / 4); x < Math.floor(((col + 1) * w) / 4); x++) {
            const p = (y * w + x) * 4;
            total +=
              Math.abs(before[p] - after[p]) +
              Math.abs(before[p + 1] - after[p + 1]) +
              Math.abs(before[p + 2] - after[p + 2]);
            count += 3;
          }
        means.push(total / Math.max(1, count));
      }
    const maximum = Math.max(...means),
      at = means.indexOf(maximum);
    const corner = (i) => Math.min(0.5, Math.max(0, i / 4 - 0.125));
    return {
      score: maximum - [...means].sort((a, b) => a - b)[8],
      region: [corner(at % 4), corner(Math.floor(at / 4)), 0.5, 0.5],
    };
  }
  function matchPatch(last, current, w, h, rect) {
    const [x, y, pw, ph] = pixelBox(rect, w, h);
    const step = Math.max(1, Math.ceil(Math.sqrt((pw * ph) / 96)));
    let sum = 0,
      square = 0;
    const offsets = [],
      values = [];
    for (let j = 0; j < ph; j += step)
      for (let i = 0; i < pw; i += step) {
        const offset = j * w + i,
          value = last[y * w + x + offset];
        offsets.push(offset);
        values.push(value);
        sum += value;
        square += value * value;
      }
    const n = offsets.length,
      variance = square - (sum * sum) / n;
    if (n < 6 || variance < 16 * n) return null;
    // Search the vertical corridor around the resting position. Normalized correlation
    // tolerates brightness changes. Keep low-texture and ambiguous matches out of the track.
    const radius = Math.ceil(w * 0.09),
      minX = Math.max(0, x - radius),
      maxX = Math.min(w - pw, x + radius);
    const cols = maxX - minX + 1,
      scores = new Float32Array(cols * (h - ph + 1));
    let best = -1,
      bx = x,
      by = y;
    for (let cy = 0; cy <= h - ph; cy++)
      for (let cx = minX; cx <= maxX; cx++) {
        const pos = cy * w + cx;
        let s = 0,
          ss = 0,
          xy = 0;
        for (let k = 0; k < n; k++) {
          const v = current[pos + offsets[k]];
          s += v;
          ss += v * v;
          xy += v * values[k];
        }
        const v = ss - (s * s) / n;
        const score = v > n ? (xy - (s * sum) / n) / Math.sqrt(v * variance) : -1;
        scores[cy * cols + cx - minX] = score;
        if (score > best) {
          best = score;
          bx = cx;
          by = cy;
        }
      }
    if (best < 0.72) return null;
    for (let cy = 0; cy <= h - ph; cy++)
      for (let cx = minX; cx <= maxX; cx++) {
        if (Math.abs(cx - bx) <= Math.max(2, pw / 3) && Math.abs(cy - by) <= Math.max(2, ph / 3)) continue;
        if (scores[cy * cols + cx - minX] > best - 0.035) return null;
      }
    return { dx: bx - x, dy: by - y, confidence: +best.toFixed(3) };
  }
  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  async function sample(asset, start, end, options, read) {
    const { fps = 30, regions = [[0, 0, 1, 1]], tracks = [] } = options;
    const count = Math.ceil((end - start) * fps - 1e-7);
    if (
      ![start, end, fps].every(Number.isFinite) ||
      start < 0 ||
      end > asset.duration ||
      fps < 1 ||
      fps > 120 ||
      count < 1 ||
      count > 240 ||
      !Array.isArray(regions) ||
      !regions.length ||
      regions.length > 4 ||
      !Array.isArray(tracks) ||
      tracks.length > 4 ||
      ![...regions, ...tracks].every(validBox)
    )
      throw new Error('영상 안의 1~240개 샘플과 정규화 영역 [x,y,w,h]를 지정하세요 (최대 네 영역).');
    const sc = Math.min(1, 240 / Math.max(asset.width, asset.height));
    const small = canvas(
      Math.max(1, Math.round(asset.width * sc)),
      Math.max(1, Math.round(asset.height * sc)),
    );
    const ctx = small.getContext('2d', { willReadFrequently: true }),
      photos = [],
      times = [],
      sheets = [];
    const cw = 236,
      ch = 132,
      perPage = 12;
    let pages = [];
    for (let i = 0; i < count; i++) {
      const t = start + i / fps,
        img = await read(asset, t);
      times.push(+t.toFixed(6));
      if (tracks.length) {
        ctx.drawImage(img, 0, 0, small.width, small.height);
        const rgba = ctx.getImageData(0, 0, small.width, small.height).data;
        const gray = new Uint8Array(rgba.length / 4);
        for (let k = 0; k < gray.length; k++)
          gray[k] = (77 * rgba[k * 4] + 150 * rgba[k * 4 + 1] + 29 * rgba[k * 4 + 2]) >> 8;
        photos.push(gray);
      }
      const slot = i % perPage;
      if (!slot)
        pages = regions.map(() => canvas(4 * cw, Math.ceil(Math.min(perPage, count - i) / 4) * (ch + 22)));
      regions.forEach((region, r) => {
        const c = pages[r].getContext('2d');
        const [sx, sy, sw, sh] = pixelBox(region, img.width, img.height);
        const k = Math.min(cw / sw, ch / sh),
          x = (slot % 4) * cw,
          y = Math.floor(slot / 4) * (ch + 22);
        c.fillStyle = '#11141a';
        c.fillRect(x, y, cw, ch + 22);
        c.drawImage(img, sx, sy, sw, sh, x + (cw - sw * k) / 2, y + (ch - sh * k) / 2, sw * k, sh * k);
        c.font = '14px monospace';
        c.fillStyle = 'white';
        c.fillText(t.toFixed(4) + ' s', x + 5, y + ch + 16);
        if (slot === perPage - 1 || i === count - 1)
          sheets.push({
            region: r + 1,
            page: Math.floor(i / perPage) + 1,
            image: pages[r].toDataURL('image/jpeg', 0.9),
          });
      });
    }
    return {
      start,
      end,
      fps,
      times,
      regions,
      tracks,
      trackingSize: [small.width, small.height],
      offsets: tracks.map((rect) =>
        photos.map((frame) => matchPatch(photos[photos.length - 1], frame, small.width, small.height, rect)),
      ),
      sheets,
    };
  }
  window.CutReferenceMotion = Object.freeze({ sample, matchPatch, localChange });
})();
