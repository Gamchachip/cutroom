(() => {
  'use strict';
  const ai = () => window.CUTROOM_AI;
  async function tile(url) {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  }
  async function collect(brief) {
    const images = [];
    if (brief.reference) {
      const d = brief.reference.duration;

      // Compare sampled frames, then give the director finer samples around the strongest changes.
      const canvas = document.createElement('canvas');
      canvas.width = 24;
      canvas.height = 14;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }),
        differences = [];
      const count = Math.max(2, Math.min(72, Math.ceil(d * 2)));
      let last;
      for (let i = 0; i < count; i++) {
        const t = (d * i) / count,
          img = await tile(await ai().referenceFrame(t));
        ctx.drawImage(img, 0, 0, 24, 14);
        const pixels = ctx.getImageData(0, 0, 24, 14).data;
        if (last) {
          let delta = 0;
          for (let p = 0; p < pixels.length; p += 4)
            delta +=
              Math.abs(pixels[p] - last[p]) +
              Math.abs(pixels[p + 1] - last[p + 1]) +
              Math.abs(pixels[p + 2] - last[p + 2]);
          differences.push({ t, delta, local: CutReferenceMotion.localChange(last,pixels,24,14) });
        }
        last = pixels;
      }
      for (const [a, b] of [
        [0, d / 2],
        [d / 2, d],
      ])
        images.push({
          label: 'REFERENCE overview, timestamps in seconds',
          image: await ai().referenceSheet(a, b, 16),
        });
      const peaks = [];
      for (const { t } of differences.sort((a, b) => b.delta - a.delta)) {
        if (peaks.every((v) => Math.abs(v - t) > 1.6)) peaks.push(t);
        if (peaks.length === 2) break;
      }
      for (const t of peaks)
        images.push({
          label: 'REFERENCE close sampling, timestamps in seconds',
          image: await ai().referenceSheet(Math.max(0, t - 0.75), Math.min(d, t + 0.75), 10),
        });
      const detail = differences.reduce((best, item) => !best || item.local.score > best.local.score ? item : best, null);
      if (detail && detail.local.score > 8) {
        const start = Math.max(0, detail.t - Math.min(2, d/count)), end = Math.min(d, detail.t + .1);
        const motion = await ai().referenceMotion(start,end,{fps:Math.min(30,12/(end-start)), regions:[detail.local.region]});
        for (const sheet of motion.sheets) images.push({
          label:'REFERENCE local motion crop '+JSON.stringify(detail.local.region)+' (normalized x,y,w,h), seconds',
          image:sheet.image,
        });
      }
    }

    const keys = [];
    for (const m of brief.media) {
      const sample = m.kind === 'image' ? [0] : [0.08, 0.38, 0.68, 0.92];
      for (const fraction of sample) keys.push({ m, t: m.duration * fraction });
    }
    // Keep the request bounded while covering the entire source list.
    const limit = 320;
    const samples =
      keys.length <= limit
        ? keys
        : Array.from({ length: limit }, (_, i) => keys[Math.round((i * (keys.length - 1)) / (limit - 1))]);
    for (let start = 0; start < samples.length; start += 16) {
      const batch = samples.slice(start, start + 16),
        sheet = document.createElement('canvas');
      sheet.width = 4 * 240;
      sheet.height = Math.ceil(batch.length / 4) * 160;
      const c = sheet.getContext('2d');
      c.fillStyle = '#14161a';
      c.fillRect(0, 0, sheet.width, sheet.height);
      c.font = '15px monospace';
      for (const [i, { m, t }] of batch.entries()) {
        const img = await tile(await ai().mediaFrame(m.id, t));
        const x = (i % 4) * 240,
          y = Math.floor(i / 4) * 160,
          k = Math.min(240 / img.width, 136 / img.height);
        c.drawImage(
          img,
          x + (240 - img.width * k) / 2,
          y + (136 - img.height * k) / 2,
          img.width * k,
          img.height * k,
        );
        c.fillStyle = '#ffffff';
        c.fillText(m.alias + '  ' + t.toFixed(2) + 's', x + 5, y + 153);
      }
      images.push({
        label: 'GAME sources with M identifier and original timestamp',
        image: sheet.toDataURL('image/jpeg', 0.82),
      });
    }
    for (const model of brief.models ?? []) {
      images.push({ label: 'MODEL ' + model.name, image: await ai().modelSheet(model.name) });
    }
    return images;
  }
  window.sampleProjectFrames = collect;
})();
