/* Local media input, timeline audio, and MP4 encoding. Time values are seconds. */
(() => {
  'use strict';

  const base = new URL('.', document.currentScript.src || document.baseURI);
  const scripts = new Map();
  const assets = new WeakMap();
  let waveformQueue = Promise.resolve();
  const rate = 48000;
  const epsilon = 0.000001;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function library(file, name) {
    if (window[name]) return Promise.resolve(window[name]);
    if (!scripts.has(file)) {
      const script = document.createElement('script');
      const localPath = 'vendor/' + file;
      script.src = window.CutroomResources?.[localPath] || new URL(localPath, base).href;
      const promise = new Promise((resolve, reject) => {
        script.onload = () => resolve(window[name]);
        script.onerror = () => {
          scripts.delete(file);
          reject(new Error('편집기 구성 파일을 열 수 없습니다. vendor 폴더를 확인하세요. ' + file));
        };
      });
      scripts.set(file, promise);
      document.head.append(script);
    }
    return scripts.get(file);
  }

  const bunny = () => library('mediabunny.min.js', 'Mediabunny');

  function canvasOf(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function info(asset) {
    const state = assets.get(asset);
    if (!state) throw new Error('원본 파일을 다시 연결하세요.');
    return state;
  }

  async function load(file) {
    if (!(file instanceof Blob) || !file.size) throw new Error('비어 있는 파일입니다.');
    if (/^image\/(png|jpeg|webp)$/i.test(file.type) || (!file.type && /\.(png|jpe?g|webp)$/i.test(file.name ?? ''))) {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(160/bitmap.width,160/bitmap.height);
      const thumb = canvasOf(Math.max(1,Math.round(bitmap.width*scale)), Math.max(1,Math.round(bitmap.height*scale)));
      thumb.getContext('2d').drawImage(bitmap,0,0,thumb.width,thumb.height);
      const asset = {width:bitmap.width,height:bitmap.height,duration:5,isStill:true,hasAudio:false,thumbnail:thumb.toDataURL()};
      assets.set(asset,{bitmap});
      return asset;
    }
    const M = await bunny();
    const formats = M.ALL_FORMATS.filter((format) => format !== M.HLS);
    const input = new M.Input({ source: new M.BlobSource(file), formats });
    let asset;
    try {
      const [video, audio] = await Promise.all([
        input.getPrimaryVideoTrack(),
        input.getPrimaryAudioTrack(),
      ]);
      const tracks = [video, audio].filter(Boolean);
      if (!tracks.length) throw new Error('영상 또는 오디오 트랙을 찾을 수 없습니다.');
      const [first, end, width, height, videoDecodable, audioDecodable, videoFirst] = await Promise.all([
        input.getFirstTimestamp(tracks),
        input.computeDuration(tracks),
        video?.getDisplayWidth() ?? 0,
        video?.getDisplayHeight() ?? 0,
        video?.canDecode(),
        audio?.canDecode(),
        video?.getFirstTimestamp() ?? 0,
      ]);
      // Negative audio timestamps are encoder preroll. Positive container offsets are removed together.
      const origin = Math.max(0, first);
      const duration = end - origin;
      if (!(duration > 0 && Number.isFinite(duration)))
        throw new Error('파일의 재생 시간을 읽을 수 없습니다.');
      asset = { duration, width, height, hasAudio: Boolean(audio), thumbnail: '' };
      const state = {
        file,
        input,
        origin,
        video,
        audio,
        lifetime: new AbortController(),
        videoFirst,
        lanes: [],
        elementQueue: Promise.resolve(),
        videoSink: videoDecodable ? new M.CanvasSink(video) : null,
        audioSink: audioDecodable ? new M.AudioBufferSink(audio) : null,
      };
      assets.set(asset, state);
      const thumb = canvasOf(
        192,
        video ? Math.max(1, Math.min(512, Math.round((192 * height) / width))) : 108,
      );
      if (video) {
        const time = Math.min(0.12, duration / 4);
        let image;
        try {
          image = await frame(asset, time);
        } catch (error) {
          if (!state.videoSink) throw error;
          // A decoder may accept the codec configuration but reject an actual sample.
          state.videoSink = null;
          image = await frame(asset, time);
        }
        thumb.getContext('2d').drawImage(image, 0, 0, thumb.width, thumb.height);
      }
      asset.thumbnail = thumb.toDataURL('image/jpeg', 0.78);
      return asset;
    } catch (error) {
      if (asset) dispose(asset);
      else input.dispose();
      throw error;
    }
  }

  async function releaseLane(lane) {
    clearTimeout(lane.idle);
    const iterator = lane.iterator;
    lane.iterator = lane.current = lane.next = null;
    lane.ended = false;
    if (iterator) await iterator.return();
  }

  // Each active view has its own forward decoder. Seeking far starts at the nearest preceding keyframe.
  async function readLane(lane, sink, t) {
    if (!lane.iterator || t < lane.time || t - lane.time > 0.5) {
      await releaseLane(lane);
      lane.iterator = sink.canvases(t);
      lane.current = (await lane.iterator.next()).value;
    }
    while (!lane.ended) {
      if (!lane.next) {
        const item = await lane.iterator.next();
        if (item.done) {
          lane.ended = true;
          break;
        }
        lane.next = item.value;
      }
      if (lane.next.timestamp > t + epsilon) break;
      lane.current = lane.next;
      lane.next = null;
    }
    lane.time = t;
    if (!lane.current) throw new Error('원본에서 영상 프레임을 읽을 수 없습니다.');
    return lane.current.canvas;
  }

  function videoEvent(video, type, action) {
    return new Promise((resolve, reject) => {
      const finish = (event) => {
        clearTimeout(timer);
        video.removeEventListener(type, finish);
        video.removeEventListener('error', finish);
        if (event?.type === type) resolve();
        else reject(new Error('이 브라우저에서 원본 영상 코덱을 읽을 수 없습니다.'));
      };
      const timer = setTimeout(finish, 12000);
      video.addEventListener(type, finish);
      video.addEventListener('error', finish);
      action();
    });
  }

  // Some formats can be displayed by a native video element even without a WebCodecs decoder.
  async function elementFrame(state, asset, t) {
    if (!state.element) {
      const video = document.createElement('video');
      video.muted = video.playsInline = true;
      video.preload = 'auto';
      state.url = URL.createObjectURL(state.file);
      state.element = video;
      await videoEvent(video, 'loadeddata', () => {
        video.src = state.url;
      });
    }
    const video = state.element;
    const time = Math.max(0, Math.min(t, video.duration - epsilon));
    if (Math.abs(video.currentTime - time) > epsilon)
      await videoEvent(video, 'seeked', () => {
        video.currentTime = time;
      });
    const canvas = canvasOf(asset.width, asset.height);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  async function frame(asset, seconds) {
    const state = info(asset);
    if (state.bitmap) return state.bitmap;
    if (!state.video) throw new Error('이 원본에는 영상이 없습니다.');
    const local = Math.min(Math.max(0, Number(seconds) || 0), Math.max(0, asset.duration - epsilon));
    const t = Math.max(state.videoFirst, state.origin + local);
    if (!state.videoSink) {
      const task = state.elementQueue.then(() => elementFrame(state, asset, local));
      state.elementQueue = task.catch(() => {});
      return task;
    }
    const free = state.lanes.filter((lane) => !lane.busy);
    let lane = free
      .filter((lane) => lane.iterator && t >= lane.time && t - lane.time <= 0.5)
      .sort((a, b) => b.time - a.time)[0];
    if (!lane && state.lanes.length < 2) {
      lane = {};
      state.lanes.push(lane);
    }
    lane ??= free.sort((a, b) => a.used - b.used)[0];
    if (!lane) {
      const result = await state.videoSink.getCanvas(t);
      if (!result) throw new Error('원본에서 영상 프레임을 읽을 수 없습니다.');
      return result.canvas;
    }
    lane.busy = true;
    clearTimeout(lane.idle);
    try {
      return await readLane(lane, state.videoSink, t);
    } catch (error) {
      await releaseLane(lane).catch(() => {});
      throw error;
    } finally {
      lane.busy = false;
      lane.used = performance.now();
      lane.idle = setTimeout(() => {
        releaseLane(lane).catch(() => {});
      }, 1500);
    }
  }

  function dispose(asset) {
    const state = assets.get(asset);
    if (!state) return;
    assets.delete(asset);
    if (state.bitmap) { state.bitmap.close(); return; }
    state.lifetime.abort();
    for (const lane of state.lanes) {
      clearTimeout(lane.idle);
      if (!lane.busy) releaseLane(lane).catch(() => {});
    }
    state.input.dispose();
    if (state.element) {
      state.element.removeAttribute('src');
      state.element.load();
      URL.revokeObjectURL(state.url);
    }
  }

  function duckingEnvelope(clip) {
    const attack = 0.15, release = 0.25, low = 0.28;
    const ranges = clip.duckRanges.filter((r) => r && Number.isFinite(r.start) && Number.isFinite(r.end) &&
      r.start < r.end && r.end + release > clip.start && r.start - attack < clip.start + clip.duration)
      .sort((a, b) => a.start - b.start);
    if (!ranges.length) return [];
    const points = [];
    let { start, end } = ranges[0];
    points.push({ time: start - attack, value: 1 }, { time: start, value: low });
    for (let i = 1; i < ranges.length; i++) {
      const next = ranges[i];
      if (next.start <= end) {
        end = Math.max(end, next.end);
        continue;
      }
      points.push({ time: end, value: low });
      const gap = next.start - end;
      if (gap < attack + release) {
        // When ramps overlap, the quieter ramp changes at their intersection.
        const fraction = gap / (attack + release);
        points.push({ time: end + release * fraction, value: low + (1 - low) * fraction });
      } else {
        points.push({ time: end + release, value: 1 });
        if (next.start - attack > end + release) points.push({ time: next.start - attack, value: 1 });
      }
      points.push({ time: next.start, value: low });
      end = next.end;
    }
    points.push({ time: end, value: low }, { time: end + release, value: 1 });
    return points;
  }

  function audible(clips) {
    return clips.filter((c) => (c.syncBreak || c.asset?.hasAudio) && c.duration > 0 && (c.volume ?? 1) > 0)
      .map((clip) => Array.isArray(clip.duckRanges) && clip.duckRanges.length
        ? { ...clip, duckEnvelope: duckingEnvelope(clip) } : clip);
  }

  // Native decoding is also used by the mixer for tracks without a WebCodecs decoder.
  function decodeNative(state, ctx = new OfflineAudioContext(2, 1, rate)) {
    return state.file.arrayBuffer().then((data) => {
      state.lifetime.signal.throwIfAborted();
      return ctx.decodeAudioData(data);
    });
  }

  async function scanWaveform(asset, state) {
    const signal = state.lifetime.signal;
    signal.throwIfAborted();
    if (!state.audio) return new Float32Array(0);
    const peaks = new Float32Array(Math.max(512, Math.min(4096, Math.ceil(asset.duration * 100))));
    let yielded = performance.now();
    const collect = async (buffer, timestamp) => {
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
      const offset = (timestamp - state.origin) * buffer.sampleRate;
      const framesPerBin = (asset.duration * buffer.sampleRate) / peaks.length;
      const end = Math.min(buffer.length, Math.ceil(asset.duration * buffer.sampleRate - offset));
      for (let i = Math.max(0, Math.ceil(-offset)); i < end;) {
        // Bound each batch even for long files decoded via the browser's whole-file fallback.
        const bin = Math.min(peaks.length - 1, Math.floor((offset + i) / framesPerBin));
        const next = Math.min(end, i + 32768, Math.max(i + 1, Math.ceil((bin + 1) * framesPerBin - offset)));
        let peak = peaks[bin];
        for (const samples of channels) {
          for (let frame = i; frame < next; frame++) peak = Math.max(peak, Math.abs(samples[frame]));
        }
        peaks[bin] = Math.min(1, peak);
        i = next;
        if (performance.now() - yielded > 16) {
          await delay(0);
          signal.throwIfAborted();
          yielded = performance.now();
        }
      }
    };
    if (state.audioSink) {
      for await (const packet of state.audioSink.buffers(state.origin, state.origin + asset.duration)) {
        signal.throwIfAborted();
        await collect(packet.buffer, packet.timestamp);
      }
    } else {
      // Share an in-flight decode with playback, then release waveform-only PCM.
      state.waveformDecode = state.fallbackAudio ?? decodeNative(state);
      try {
        const buffer = await state.waveformDecode;
        signal.throwIfAborted();
        await collect(buffer, state.origin);
      } finally {
        state.waveformDecode = null;
      }
    }
    signal.throwIfAborted();
    return peaks;
  }

  // Equal-width bins cover [0, asset.duration). Values are max absolute amplitude across channels.
  async function waveform(asset) {
    const state = info(asset);
    if (!state.waveform) {
      state.waveform = waveformQueue.then(() => scanWaveform(asset, state));
      waveformQueue = state.waveform.catch(() => {
        state.waveform = null;
      });
    }
    return state.waveform;
  }

  function setClipGain(param, clip, blockStart, blockEnd) {
    const volume = clip.volume ?? 1;
    const fadeIn = Math.max(0, Math.min(clip.duration, Number(clip.fadeIn) || 0));
    const fadeOut = Math.max(0, Math.min(clip.duration, Number(clip.fadeOut) || 0));
    if (!fadeIn && !fadeOut) {
      param.value = volume;
      return;
    }
    const first = Math.max(0, blockStart - clip.start);
    const last = Math.min(clip.duration, blockEnd - clip.start);
    const at = (t) => volume * Math.min(1, fadeIn ? t / fadeIn : 1, fadeOut ? (clip.duration - t) / fadeOut : 1);
    const clock = (t) => Math.max(0, (clip.start - blockStart) + t);
    param.setValueAtTime(at(first), clock(first));
    // The quieter of the two ramps wins in a clip whose fades overlap.
    const corners = fadeIn + fadeOut > clip.duration
      ? [clip.duration * fadeIn / (fadeIn + fadeOut)]
      : [fadeIn, clip.duration - fadeOut];
    for (const t of corners) {
      if (t > first && t < last) param.linearRampToValueAtTime(at(t), clock(t));
    }
    param.linearRampToValueAtTime(at(last), clock(last));
  }

  function setDuckingGain(param, points, start, end) {
    let left = 0, right = points.length;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (points[middle].time <= start) left = middle + 1;
      else right = middle;
    }
    let next = left;
    const valueAt = (time) => {
      if (next === 0 || next === points.length) return 1;
      const a = points[next - 1], b = points[next];
      return a.value + (b.value - a.value) * (time - a.time) / (b.time - a.time);
    };
    param.setValueAtTime(valueAt(start), 0);
    while (next < points.length && points[next].time < end) {
      const point = points[next++];
      param.linearRampToValueAtTime(point.value, point.time - start);
    }
    param.linearRampToValueAtTime(valueAt(end), end - start);
  }

  function scheduleBuffer(ctx, gain, wrapped, fileStart, fileEnd, timelineOffset) {
    const start = Math.max(fileStart, wrapped.timestamp);
    const end = Math.min(fileEnd, wrapped.timestamp + wrapped.buffer.duration);
    if (end <= start) return;
    const node = ctx.createBufferSource();
    node.buffer = wrapped.buffer;
    node.connect(gain);
    node.start(Math.max(0, start + timelineOffset), start - wrapped.timestamp, end - start);
  }

  // Index the noise by cut-local sample so scrubbing and export block boundaries sound identical.
  function scheduleSyncBreak(ctx, clip, firstFrame, length) {
    const cutStart = Math.round(clip.start * rate);
    const total = Math.max(1, Math.round(clip.duration * rate));
    const from = Math.max(0, firstFrame - cutStart);
    const to = Math.min(total, firstFrame + length - cutStart);
    if (to <= from) return;
    const audio = ctx.createBuffer(1, to - from, rate);
    const samples = audio.getChannelData(0);
    const noise = (i) => {
      let hash = Math.imul(i ^ (i >>> 16), 0x21f0aaad);
      hash = Math.imul(hash ^ (hash >>> 15), 0x735a2d97);
      return ((hash ^ (hash >>> 15)) >>> 0) / 2147483648 - 1;
    };
    let previous = noise(cutStart + from - 1);
    for (let i = from; i < to; i++) {
      const phase = i / total;
      const offset = phase - 0.5;
      const burst = Math.exp(-Math.abs(offset) * (offset < 0 ? 12 : 8));
      const crackle = 0.38 + 0.62 * Math.sin(phase * 35 + 1) ** 2;
      const sample = noise(cutStart + i);
      const envelope = burst * crackle * Math.min(1, i / 96, (total - i) / 120);
      samples[i - from] = clip.volume * envelope * (0.42 * (sample - previous * .60)
        + .09 * Math.sin(2 * Math.PI * 115 * i / rate));
      previous = sample;
    }
    const node = ctx.createBufferSource();
    node.buffer = audio;
    node.connect(ctx.destination);
    node.start((cutStart + from - firstFrame) / rate);
  }

  // Decode only the source range covered by this block. The Web Audio graph handles sample-rate
  // conversion and channel downmix. Its render clock is independent of the speed of the video encoder.
  async function mix(clips, firstFrame, length, signal) {
    const start = firstFrame / rate;
    const end = (firstFrame + length) / rate;
    const active = clips.filter((c) => c.start < end && c.start + c.duration > start);
    if (!active.length) return new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate });
    const ctx = new OfflineAudioContext(2, length, rate);
    await Promise.all(
      active.map(async (clip) => {
        if (clip.syncBreak) {
          scheduleSyncBreak(ctx, clip, firstFrame, length);
          return;
        }
        const state = info(clip.asset);
        const sourceOffset = state.origin + (clip.sourceStart ?? 0) - clip.start;
        const fileStart = Math.max(start, clip.start) + sourceOffset;
        const fileEnd = Math.min(end, clip.start + clip.duration) + sourceOffset;
        const gain = ctx.createGain();
        setClipGain(gain.gain, clip, start, end);
        if (clip.duckEnvelope?.length) {
          // Separate gains multiply the narration envelope by the clip's existing fades and volume.
          const duck = ctx.createGain();
          setDuckingGain(duck.gain, clip.duckEnvelope, start, end);
          gain.connect(duck);
          duck.connect(ctx.destination);
        } else gain.connect(ctx.destination);
        const schedule = (packet) =>
          scheduleBuffer(ctx, gain, packet, fileStart, fileEnd, -sourceOffset - start);
        if (state.audioSink) {
          for await (const packet of state.audioSink.buffers(fileStart, fileEnd)) {
            signal?.throwIfAborted();
            schedule(packet);
          }
        } else {
          // Browser-level decodeAudioData is a fallback for codecs unavailable via WebCodecs.
          state.fallbackAudio ??= state.waveformDecode ?? decodeNative(state, ctx);
          const buffer = await state.fallbackAudio;
          signal?.throwIfAborted();
          schedule({ buffer, timestamp: state.origin });
        }
      }),
    );
    signal?.throwIfAborted();
    return ctx.startRendering();
  }

  let audioContext;
  let playback;

  function stopAudio() {
    if (!playback) return;
    playback.controller.abort();
    for (const node of playback.nodes) {
      node.stop();
      node.disconnect();
    }
    playback = null;
  }

  async function previewAudio(clips, timelineTime = 0) {
    stopAudio();
    const list = audible(clips).filter((c) => c.start + c.duration > timelineTime);
    if (!list.length) return;
    const ctx = (audioContext ??= new AudioContext());
    const session = { controller: new AbortController(), nodes: new Set() };
    playback = session;
    const first = Math.round(timelineTime * rate);
    const last = Math.ceil(Math.max(...list.map((c) => c.start + c.duration)) * rate);
    const firstLength = Math.min(12000, last - first);
    const [firstBuffer] = await Promise.all([
      mix(list, first, firstLength, session.controller.signal),
      ctx.resume(),
    ]);
    if (playback !== session) return;
    // The caller starts its visual clock when this first block is scheduled.
    const anchor = ctx.currentTime;
    const schedule = (buffer, when) => {
      const late = Math.max(0, ctx.currentTime - when);
      if (late >= buffer.duration) return;
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      session.nodes.add(node);
      node.onended = () => {
        session.nodes.delete(node);
        node.disconnect();
      };
      node.start(Math.max(ctx.currentTime, when), late);
    };
    schedule(firstBuffer, anchor);
    const pump = async () => {
      let position = first + firstLength;
      while (position < last && playback === session) {
        const when = anchor + (position - first) / rate;
        if (when > ctx.currentTime + 0.55) {
          await delay(Math.min(200, (when - ctx.currentTime - 0.4) * 1000));
          continue;
        }
        const length = Math.min(12000, last - position);
        const buffer = await mix(list, position, length, session.controller.signal);
        position += length;
        if (playback !== session) return;
        schedule(buffer, when);
      }
    };
    pump().catch((error) => {
      if (session.controller.signal.aborted) return;
      stopAudio();
      window.dispatchEvent(new CustomEvent('mediaioaudioerror', { detail: error }));
    });
  }

  const aacBitrate = 160000;
  let aacReady;
  async function prepareAudio(M) {
    if (!aacReady)
      aacReady = (async () => {
        if (await M.canEncodeAudio('aac', { sampleRate: rate, numberOfChannels: 2, bitrate: aacBitrate }))
          return;
        const extension = await library('mediabunny-aac-encoder.min.js', 'MediabunnyAacEncoder');
        extension.registerAacEncoder();
      })().catch((error) => {
        aacReady = null;
        throw error;
      });
    return aacReady;
  }

  async function encodeAudio(M, source, list, duration, signal) {
    const total = Math.max(1, Math.round(duration * rate));
    const pending = [];
    // AAC encoders pad the tail to 1024 samples. Give the MP4 muxer the true duration
    // of the final packet, so a reimport ends on the same timeline position.
    const encoder = new M.Output({ format: new M.AdtsOutputFormat(), target: new M.NullTarget() });
    const buffers = new M.AudioBufferSource({
      codec: 'aac',
      bitrate: aacBitrate,
      onEncodedPacket: (packet, meta) => pending.push({ packet, meta }),
    });
    encoder.addAudioTrack(buffers);
    const drain = async () => {
      for (const { packet, meta } of pending.splice(0)) {
        signal.throwIfAborted();
        if (packet.timestamp >= duration) continue;
        const length = Math.min(packet.duration || 1024 / rate, duration - packet.timestamp);
        await source.add(packet.clone({ duration: length }), meta);
      }
    };
    try {
      await encoder.start();
      for (let i = 0; i < total; i += rate) {
        signal.throwIfAborted();
        const buffer = await mix(list, i, Math.min(rate, total - i), signal);
        signal.throwIfAborted();
        await buffers.add(buffer);
        await drain();
      }
      await encoder.finalize();
      signal.throwIfAborted();
      await drain();
      source.close();
    } catch (error) {
      if (encoder.state !== 'finalized') await encoder.cancel().catch(() => {});
      throw error;
    }
  }

  async function renderFrames(options, canvas, signal, write) {
    const count = Math.ceil(options.duration * options.fps - 1e-8);
    let yielded = performance.now();
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const t = i / options.fps;
      await options.render(t, canvas);
      signal.throwIfAborted();
      await write(t, Math.min(1 / options.fps, options.duration - t));
      options.onProgress?.(((i + 1) / count) * 0.94);
      if (performance.now() - yielded > 60) {
        await delay(0);
        yielded = performance.now();
      }
    }
  }

  // Render an H.264 elementary track with the bundled WASM encoder when the device has no
  // WebCodecs H.264 encoder. Its frames are later remuxed, without transcoding, alongside AAC.
  async function softwareTrack(M, options, canvas, bitrate, signal) {
    const lib = await library('h264-mp4-encoder.web.js', 'HME');
    const enc = await lib.createH264MP4Encoder();
    const file = 'track-' + crypto.randomUUID() + '.mp4';
    let initialized = false;
    let created = false;
    try {
      enc.outputFilename = file;
      enc.width = canvas.width;
      enc.height = canvas.height;
      enc.frameRate = Math.round(options.fps);
      enc.kbps = Math.round(bitrate / 1000);
      enc.groupOfPictures = Math.max(1, Math.round(options.fps * 2));
      enc.speed = 5;
      enc.initialize();
      initialized = true;
      created = true;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      await renderFrames(options, canvas, signal, () => {
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        enc.addFrameRgba(data);
      });
      enc.finalize();
      initialized = false;
      const bytes = enc.FS.readFile(file);
      return new M.Input({ source: new M.BufferSource(bytes), formats: [M.MP4] });
    } finally {
      if (initialized) enc.finalize();
      if (created) enc.FS.unlink(file);
      enc.delete();
    }
  }

  async function copyVideo(M, input, source, options, signal) {
    const track = await input.getPrimaryVideoTrack();
    const decoderConfig = await track.getDecoderConfig();
    let i = 0;
    for await (const packet of new M.EncodedPacketSink(track).packets()) {
      signal.throwIfAborted();
      const t = i / options.fps;
      const duration = Math.min(1 / options.fps, options.duration - t);
      await source.add(packet.clone({ timestamp: t, duration }), i === 0 ? { decoderConfig } : undefined);
      i++;
    }
    source.close();
  }

  async function exportMP4(options) {
    const { width, height, fps, duration } = options;
    if (
      ![width, height].every((n) => Number.isInteger(n) && n > 0 && n % 2 === 0) ||
      !Number.isFinite(duration) ||
      duration <= 0 ||
      !Number.isFinite(fps) ||
      fps < 1 ||
      fps > 120
    )
      throw new Error('MP4 크기, 프레임 속도 또는 재생 시간이 올바르지 않습니다.');
    const controller = new AbortController();
    const signal = controller.signal;
    const abort = () => controller.abort(options.signal.reason);
    if (options.signal?.aborted) abort();
    signal.throwIfAborted();
    options.signal?.addEventListener('abort', abort, { once: true });
    let input;
    let output;
    let cancel;
    try {
      options.onProgress?.(0);
      const M = await bunny();
      const list = audible(options.clips ?? []);
      const bitrate = Math.round(Math.max(1000000, Math.min(40000000, width * height * fps * 0.15)));
      const [native] = await Promise.all([
        M.canEncodeVideo('avc', { width, height, frameRate: fps, bitrate, latencyMode: 'quality' }),
        prepareAudio(M),
      ]);
      signal.throwIfAborted();
      const canvas = canvasOf(width, height);
      if (!native) input = await softwareTrack(M, options, canvas, bitrate, signal);
      signal.throwIfAborted();
      const target = new M.BufferTarget();
      output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
      const video = native
        ? new M.CanvasSource(canvas, { codec: 'avc', bitrate, latencyMode: 'quality' })
        : new M.EncodedVideoPacketSource('avc');
      const audio = new M.EncodedAudioPacketSource('aac');
      const fullFrames = Math.abs(duration * fps - Math.round(duration * fps)) < 1e-8;
      output.addVideoTrack(video, fullFrames ? { frameRate: fps } : {});
      output.addAudioTrack(audio);
      await output.start();
      cancel = () => {
        output.cancel().catch(() => {});
      };
      signal.addEventListener('abort', cancel, { once: true });
      signal.throwIfAborted();
      const writeVideo = native
        ? renderFrames(options, canvas, signal, (t, length) => video.add(t, length)).then(() =>
            video.close(),
          )
        : copyVideo(M, input, video, options, signal);
      await Promise.all([writeVideo, encodeAudio(M, audio, list, duration, signal)]);
      signal.throwIfAborted();
      await output.finalize();
      signal.throwIfAborted();
      options.onProgress?.(1);
      return new Blob([target.buffer], { type: 'video/mp4' });
    } catch (error) {
      controller.abort();
      if (output && !cancel) await output.cancel().catch(() => {});
      if (options.signal?.aborted) options.signal.throwIfAborted();
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', abort);
      if (cancel) signal.removeEventListener('abort', cancel);
      input?.dispose();
    }
  }

  window.MediaIO = { load, frame, waveform, previewAudio, stopAudio, exportMP4, dispose };
})();
