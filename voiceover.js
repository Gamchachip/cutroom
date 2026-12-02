/* Local mono microphone recording. The audio graph outputs silence to avoid feedback. */
(() => {
  'use strict';

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  let current = null;

  function isSupported() {
    return Boolean(
      navigator.mediaDevices?.getUserMedia &&
        window.AudioWorkletNode &&
        AudioContextClass &&
        'audioWorklet' in AudioContextClass.prototype,
    );
  }

  // Collect samples on the audio thread so editing or painting the timeline cannot stall capture.
  const processorSource = `
    class VoiceoverProcessor extends AudioWorkletProcessor {
      constructor() {
        super();
        this.buffer = new Int16Array(2048);
        this.position = 0;
        this.peak = 0;
        this.recording = true;
        this.port.onmessage = () => {
          this.recording = false;
          this.flush();
          this.port.postMessage({ done: true });
        };
      }
      flush() {
        if (!this.position) return;
        const samples = this.position === this.buffer.length ? this.buffer : this.buffer.slice(0, this.position);
        this.port.postMessage({ buffer: samples.buffer, peak: this.peak }, [samples.buffer]);
        this.buffer = new Int16Array(2048);
        this.position = 0;
        this.peak = 0;
      }
      process(inputs) {
        if (!this.recording) return false;
        const channel = inputs[0][0];
        if (channel) {
          for (const value of channel) {
            const sample = Math.max(-1, Math.min(1, value));
            this.peak = Math.max(this.peak, Math.abs(sample));
            this.buffer[this.position++] = Math.round(sample * (sample < 0 ? 32768 : 32767));
            if (this.position === this.buffer.length) this.flush();
          }
        }
        return true;
      }
    }
    registerProcessor('cutroom-voiceover', VoiceoverProcessor);
  `;
  // file:// pages have an opaque origin. A data URL also loads in the standalone offline editor.
  const processorUrl = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(processorSource);

  function waveFile(chunks, byteLength, sampleRate) {
    if (!byteLength) throw new Error('녹음된 소리가 없습니다. 마이크를 확인하고 다시 녹음하세요.');
    if (byteLength > 0xffffffff - 36) throw new Error('WAV 파일의 최대 크기를 초과했습니다.');
    const header = new DataView(new ArrayBuffer(44));
    function label(offset, value) {
      for (let i = 0; i < value.length; i++) header.setUint8(offset + i, value.charCodeAt(i));
    }
    label(0, 'RIFF');
    header.setUint32(4, 36 + byteLength, true);
    label(8, 'WAVE');
    label(12, 'fmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true); // PCM
    header.setUint16(22, 1, true); // mono
    header.setUint32(24, sampleRate, true);
    header.setUint32(28, sampleRate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    label(36, 'data');
    header.setUint32(40, byteLength, true);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return new File([header, ...chunks], `내레이션-${stamp}.wav`, { type: 'audio/wav' });
  }

  async function start({ onLevel, onEnded } = {}) {
    if (!isSupported())
      throw new DOMException('이 브라우저에서 마이크 녹음을 사용할 수 없습니다.', 'NotSupportedError');
    if (current) throw new DOMException('이미 녹음이 진행 중입니다.', 'InvalidStateError');

    let phase = 'starting';
    let context, stream, source, processor;
    let finishing, closing, acknowledgeDrain;
    let chunks = [];
    let byteLength = 0;
    const aborted = new DOMException('녹음을 취소했습니다.', 'AbortError');
    const lifetime = new AbortController();
    const interrupted = new Promise((_, reject) => {
      lifetime.signal.addEventListener('abort', () => reject(lifetime.signal.reason), { once: true });
    });
    const session = { stop, cancel };
    const owner = {
      cancelPending: () => {
        if (phase === 'starting') cancel();
      },
    };
    current = owner;
    window.addEventListener('pagehide', cancel);

    function disconnectMic() {
      for (const track of stream?.getTracks() || []) {
        track.removeEventListener('ended', microphoneEnded);
        track.stop();
      }
      source?.disconnect();
      stream = source = null;
    }

    function release() {
      if (closing) return closing;
      window.removeEventListener('pagehide', cancel);
      if (current === owner) current = null;
      disconnectMic();
      if (processor) {
        processor.port.onmessage = processor.onprocessorerror = null;
        processor.port.close();
        processor.disconnect();
      }
      closing =
        context && context.state !== 'closed' ? context.close().catch(() => {}) : Promise.resolve();
      return closing;
    }

    function cancel() {
      if (phase === 'finished' || phase === 'cancelled') return release();
      phase = 'cancelled';
      lifetime.abort(aborted);
      acknowledgeDrain?.();
      chunks = [];
      return release();
    }

    function microphoneEnded() {
      if (phase === 'starting') {
        lifetime.abort(new DOMException('마이크 연결이 끊어졌습니다.', 'NotReadableError'));
      } else if (phase === 'recording') {
        // Finalize even if the caller does not react. Its later stop() retrieves the same WAV.
        stop().catch(() => {});
        onEnded?.();
      }
    }

    function stop() {
      if (finishing) return finishing;
      if (phase !== 'recording') return Promise.reject(aborted);
      phase = 'stopping';
      disconnectMic();
      finishing = (async () => {
        try {
          await new Promise((resolve) => {
            // A suspended context or a disconnected audio backend may never deliver the final reply.
            const timeout = setTimeout(resolve, 500);
            acknowledgeDrain = () => {
              clearTimeout(timeout);
              resolve();
            };
            processor.port.postMessage('stop');
          });
          lifetime.signal.throwIfAborted();
          return waveFile(chunks, byteLength, context.sampleRate);
        } finally {
          acknowledgeDrain = null;
          chunks = [];
          phase = 'finished';
          await release();
        }
      })();
      return finishing;
    }

    async function setup() {
      context = new AudioContextClass();
      const permission = navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1 },
        video: false,
      });
      const microphone = permission.then((acquired) => {
        // The browser can grant permission after the user closed the recording interface.
        if (lifetime.signal.aborted) {
          acquired.getTracks().forEach((track) => track.stop());
          throw lifetime.signal.reason;
        }
        stream = acquired;
        for (const track of stream.getAudioTracks()) track.addEventListener('ended', microphoneEnded);
      });
      await Promise.all([microphone, context.resume(), context.audioWorklet.addModule(processorUrl)]);
      lifetime.signal.throwIfAborted();
      const tracks = stream.getAudioTracks();
      if (!tracks.some((track) => track.readyState === 'live'))
        throw new Error('활성 마이크를 찾을 수 없습니다.');
      source = context.createMediaStreamSource(stream);
      processor = new AudioWorkletNode(context, 'cutroom-voiceover', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      processor.port.onmessage = ({ data }) => {
        if (data.done) {
          acknowledgeDrain?.();
          return;
        }
        if (phase !== 'recording' && phase !== 'stopping') return;
        chunks.push(data.buffer);
        byteLength += data.buffer.byteLength;
        if (phase === 'recording') onLevel?.(data.peak);
      };
      processor.onprocessorerror = microphoneEnded;
      source.connect(processor);
      processor.connect(context.destination);
      phase = 'recording';
      return session;
    }

    try {
      return await Promise.race([setup(), interrupted]);
    } catch (error) {
      lifetime.abort(error);
      phase = 'cancelled';
      await release();
      throw error;
    }
  }

  window.CutVoiceover = {
    isSupported,
    start,
    cancelPending() {
      current?.cancelPending();
    },
  };
})();
