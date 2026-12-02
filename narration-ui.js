/* Microphone recording dialog. Project edits and preview playback belong to the host editor. */
(() => {
  'use strict';

  let active = null;

  function timeLabel(seconds) {
    const tenths = Math.floor(seconds * 10);
    return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
  }

  function errorMessage(error) {
    const messages = {
      NotAllowedError: '마이크 권한이 필요합니다. 브라우저 설정에서 권한을 허용한 뒤 다시 시작하세요.',
      SecurityError: '브라우저에서 마이크 접근을 차단했습니다. 마이크 권한 설정을 확인하세요.',
      NotFoundError: '마이크를 찾을 수 없습니다. 마이크를 연결한 뒤 다시 시작하세요.',
      NotReadableError:
        '마이크에 연결할 수 없습니다. 연결 상태와 다른 앱의 마이크 사용 여부를 확인하세요.',
      NotSupportedError: '이 브라우저에서는 마이크를 녹음할 수 없습니다.',
    };
    return messages[error?.name] || error?.message || '녹음 중 오류가 발생했습니다. 다시 시작하세요.';
  }

  function open({ at, end, showDialog, stopPreview, playPreview, insert, toggleDuck, duckEnabled }) {
    active?.dispose();
    stopPreview();
    const startAt = Number.isFinite(at) ? Math.max(0, at) : 0;
    const limit = Number.isFinite(end) && end > startAt ? end - startAt : undefined;
    const supported = Boolean(window.CutVoiceover?.isSupported());
    const listeners = new AbortController();
    let phase = 'ready';
    let session = null,
      startedAt = 0,
      clockTimer,
      endTimer;
    const controller = {
      dispose,
      get recording() {
        return phase === 'recording';
      },
    };

    showDialog(
      '내레이션 녹음',
      `
      <p class="modal-note">시작 위치 <strong>${timeLabel(startAt)}</strong>${limit ? ` · 종료 위치 <strong>${timeLabel(end)}</strong>` : ''}</p>
      <div class="form-label"><label for="narrationLevel">마이크 입력 레벨</label>
        <meter id="narrationLevel" min="0" max="1" value="0" style="width:100%"></meter></div>
      <p class="modal-note">녹음 시간 <time id="narrationElapsed" style="font-variant-numeric:tabular-nums">0:00.0</time></p>
      <label class="modal-note"><input type="checkbox" id="narrationDuck"${duckEnabled ? ' checked' : ''}> 내레이션 중 배경음악 낮추기</label>
      <p class="modal-note" id="narrationStatus" role="status" aria-live="polite" aria-atomic="true"></p>`,
      '<button class="sub-btn" type="button" id="narrationCancel">취소</button>' +
        '<button class="primary" type="submit" id="narrationAction">녹음 시작</button>',
      () => {
        if (phase === 'ready' && supported) begin();
        else if (phase === 'recording') finish();
      },
    );

    const get = (id) => document.getElementById(id);
    const dialog = get('dialog'),
      action = get('narrationAction'),
      status = get('narrationStatus');
    const level = get('narrationLevel'),
      elapsed = get('narrationElapsed');
    const eventOptions = { signal: listeners.signal };
    const ownsDialog = () => active === controller && dialog.open && action.isConnected;
    active = controller;
    status.textContent = supported
      ? '녹음 시작을 누르면 마이크에 연결합니다.'
      : errorMessage({ name: 'NotSupportedError' });
    action.disabled = !supported;
    get('narrationDuck').addEventListener(
      'change',
      (event) => toggleDuck(event.target.checked),
      eventOptions,
    );
    get('narrationCancel').addEventListener('click', dismiss, eventOptions);
    dialog.addEventListener('cancel', dispose, eventOptions);
    dialog.addEventListener(
      'close',
      () => {
        // The shared dialog can already be showing another tool when a queued close event arrives.
        if (!ownsDialog()) dispose();
      },
      eventOptions,
    );
    window.addEventListener('pagehide', dismiss, eventOptions);

    function stopClock() {
      clearInterval(clockTimer);
      clearTimeout(endTimer);
    }

    function dispose() {
      if (active !== controller) return;
      active = null;
      listeners.abort();
      stopClock();
      if (phase === 'requesting') window.CutVoiceover.cancelPending();
      if (phase === 'recording') stopPreview();
      phase = 'closed';
      session?.cancel().catch(() => {});
      session = null;
    }

    function dismiss() {
      const visible = ownsDialog();
      dispose();
      if (visible) dialog.close();
    }

    function retry(error) {
      phase = 'ready';
      action.disabled = false;
      action.textContent = '다시 녹음';
      level.value = 0;
      status.textContent = errorMessage(error);
    }

    function updateClock() {
      const seconds = (performance.now() - startedAt) / 1000;
      elapsed.textContent = timeLabel(limit ? Math.min(seconds, limit) : seconds);
    }

    async function begin() {
      phase = 'requesting';
      action.disabled = true;
      elapsed.textContent = '0:00.0';
      status.textContent = '마이크 연결 중입니다. 권한 요청이 표시되면 허용하세요.';
      try {
        const acquired = await window.CutVoiceover.start({
          onLevel: (peak) => {
            if (ownsDialog() && phase === 'recording') level.value = peak;
          },
          onEnded: () => {
            if (ownsDialog() && phase === 'recording') finish(true);
          },
        });
        if (!ownsDialog()) {
          await acquired.cancel();
          return;
        }
        session = acquired;
        phase = 'recording';
        action.textContent = '녹음 중지 및 추가';
        action.disabled = false;
        status.textContent = '녹음 중입니다.';
        startedAt = performance.now();
        clockTimer = setInterval(updateClock, 150);
        if (limit) endTimer = setTimeout(finish, limit * 1000);
        action.focus();
        await playPreview();
      } catch (error) {
        if (!ownsDialog()) return;
        if (phase === 'recording')
          status.textContent = '영상을 미리 볼 수 없습니다. 마이크 녹음은 계속 중입니다.';
        else if (phase === 'requesting') retry(error);
      }
    }

    async function finish(deviceLost = false) {
      if (phase !== 'recording' || !ownsDialog()) return;
      phase = 'finishing';
      stopClock();
      updateClock();
      stopPreview();
      level.value = 0;
      action.disabled = true;
      status.textContent = deviceLost
        ? '마이크 연결이 끊어져 녹음한 부분을 추가합니다.'
        : '녹음한 음성을 타임라인에 추가합니다.';
      try {
        const file = await session.stop();
        session = null;
        if (!ownsDialog()) return;
        await insert(file, startAt, limit);
        if (ownsDialog()) dismiss();
      } catch (error) {
        session = null;
        if (ownsDialog()) retry(error);
      }
    }
  }

  window.NarrationUI = {
    open,
    get recording() {
      return active?.recording ?? false;
    },
  };
})();
