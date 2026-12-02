/* Voice dictation for the interview answer editor. Audio is kept in memory
 * until transcription succeeds or the user discards it. No autosubmission. */
(() => {
  'use strict';
  const MAX_RECORD_MS = 180000;
  const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
  const options = [
    ['audio/webm;codecs=opus', 'webm'],
    ['audio/mp4', 'mp4'],
    ['audio/ogg;codecs=opus', 'ogg'],
    ['audio/webm', 'webm'],
  ];

  function supportedRecorderFormat() {
    if (typeof MediaRecorder === 'undefined') return null;
    return options.find(([mime]) => MediaRecorder.isTypeSupported(mime)) || null;
  }

  function elapsedLabel(session) {
    const delta = Math.max(0, Date.now() - session.recordStarted - (session.pausedDuration || 0) -
      (session.pausedAt ? Date.now() - session.pausedAt : 0));
    const seconds = Math.floor(delta / 1000);
    return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function createVoiceDictation() {
    let active = null;
    let visible = null;
    let sessionNumber = 0;
    const messages = new Map();

    function clearTimers(session) {
      if (session.clock) clearInterval(session.clock);
      if (session.deadline) clearTimeout(session.deadline);
      session.clock = null;
      session.deadline = null;
    }
    function closeMicrophone(session) {
      session.stream?.getTracks().forEach(track => track.stop());
      session.stream = null;
    }
    function saveMessage(key, message, kind = 'info') {
      messages.set(key, { message, kind });
      if (messages.size > 80) messages.delete(messages.keys().next().value);
    }
    function updateUI() {
      if (!visible || !visible.root.isConnected) return;
      const { key, record, pause, discard, language, label, textarea } = visible;
      const session = active;
      const ours = session?.key === key;
      const phase = ours ? session.phase : 'idle';
      const blocked = Boolean(session && !ours);
      const accessible = typeof visible.canStart === 'function' ? visible.canStart() : true;
      record.disabled = blocked || !accessible || (ours && ['permission', 'stopping', 'transcribing'].includes(phase));
      record.textContent = phase === 'recording' || phase === 'paused' ? '■ Stop & transcribe'
        : phase === 'failed' ? '↻ Retry transcription'
          : phase === 'ready' ? 'Insert transcript'
            : '● Record answer';
      record.setAttribute('aria-label', phase === 'recording' || phase === 'paused' ? 'Stop recording and transcribe speech'
        : phase === 'failed' ? 'Retry transcription of retained recording'
          : phase === 'ready' ? 'Insert transcribed speech into answer'
            : 'Record your spoken answer');
      pause.hidden = !ours || !['recording', 'paused'].includes(phase);
      pause.textContent = phase === 'paused' ? '▶ Resume' : 'Ⅱ Pause';
      pause.disabled = !accessible;
      discard.hidden = !ours;
      language.disabled = Boolean(session);
      visible.root.classList.toggle('is-recording', ours && (phase === 'recording' || phase === 'paused'));
      visible.root.classList.toggle('is-processing', ours && ['permission', 'stopping', 'transcribing'].includes(phase));
      const prior = messages.get(key);
      label.className = 'voice-status' + (prior?.kind === 'error' ? ' is-error' : prior?.kind === 'success' ? ' is-success' : '');
      label.textContent = ours
        ? phase === 'permission' ? 'Waiting for microphone permission…'
          : phase === 'recording' ? `Recording ${elapsedLabel(session)} · Speak clearly. Maximum 3 minutes.`
            : phase === 'paused' ? `Paused at ${elapsedLabel(session)}.`
              : phase === 'stopping' ? 'Finishing recording…'
                : phase === 'transcribing' ? 'Transcribing with Whisper Large V3… Do not close this page.'
                  : phase === 'failed' ? session.error || 'Transcription failed. Your recording is retained; retry without speaking again.'
                    : phase === 'ready' ? 'Transcript is ready, but your answer is near the 8,000-character limit. Shorten it, then insert.'
                      : 'Click to start recording.'
        : blocked ? 'Finish the other recording or transcription first.'
          : prior?.message || (accessible ? 'Record your answer, stop, then review the editable transcript.' : 'Recording is unavailable while this answer is being evaluated.');
      if (ours && phase === 'failed') label.classList.add('is-error');
      if (ours && phase === 'ready') label.classList.add('is-error');
      textarea.setAttribute('aria-busy', 'false');
    }

    function discardSession(message = '') {
      if (!active) return;
      const session = active;
      active = null;
      session.cancelled = true;
      clearTimers(session);
      session.controller?.abort();
      if (session.recorder?.state !== 'inactive') {
        try { session.recorder.stop(); } catch { /* recorder already stopped */ }
      }
      closeMicrophone(session);
      session.chunks = [];
      session.audio = null;
      if (message) saveMessage(session.key, message, 'info');
      updateUI();
    }

    function finishSession(session, text) {
      if (active !== session || session.cancelled) return;
      try {
        const wasInserted = session.onTranscript(text);
        if (wasInserted === false) {
          session.phase = 'ready';
          session.transcript = text;
          updateUI();
          return;
        }
        saveMessage(session.key, 'Transcript inserted. Check technical terms before evaluating your answer.', 'success');
        active = null;
        session.audio = null;
      } catch {
        session.phase = 'ready';
        session.transcript = text;
        session.error = 'Transcript is ready but could not be inserted. Try again.';
      }
      updateUI();
    }

    async function transcribe(session) {
      if (active !== session || session.cancelled || !session.audio) return;
      session.phase = 'transcribing';
      session.controller = new AbortController();
      updateUI();
      const body = new FormData();
      body.append('audio', session.audio, `answer.${session.extension}`);
      body.append('language', session.language);
      body.append('terms', JSON.stringify(session.terms));
      try {
        const response = await fetch('/api/speech/transcribe', {
          method: 'POST', headers: session.getAuthHeaders(), body, signal: session.controller.signal,
        });
        if (active !== session || session.cancelled) return;
        if (response.status === 401) { discardSession(); session.onUnauthorized(response); return; }
        const data = await response.json().catch(() => ({}));
        if (active !== session || session.cancelled) return;
        if (!response.ok || typeof data.text !== 'string' || !data.text.trim()) {
          const delay = data.retryAfterSeconds ? ` Try again in approximately ${data.retryAfterSeconds} seconds.` : '';
          throw new Error((typeof data.error === 'string' ? data.error : 'Unable to transcribe this recording.') + delay);
        }
        finishSession(session, data.text.trim());
      } catch (error) {
        if (active !== session || session.cancelled || error?.name === 'AbortError') return;
        session.phase = 'failed';
        session.error = error?.message || 'Speech transcription failed. Retry without rerecording.';
        updateUI();
      }
    }

    function stopRecording(session) {
      if (active !== session || !['recording', 'paused'].includes(session.phase)) return;
      if (session.pausedAt) {
        session.pausedDuration += Date.now() - session.pausedAt;
        session.pausedAt = null;
      }
      session.phase = 'stopping';
      clearTimers(session);
      try { session.recorder.stop(); } catch {
        saveMessage(session.key, 'Recording could not be finalized. Please record again.', 'error');
        discardSession();
      }
      updateUI();
    }

    async function startRecording(context) {
      if (active) return;
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !supportedRecorderFormat()) {
        saveMessage(context.key, 'Your browser cannot record audio here. Use Chrome or Edge on localhost or HTTPS.', 'error');
        updateUI();
        return;
      }
      const [mime, extension] = supportedRecorderFormat();
      const session = {
        ...context, id: ++sessionNumber, extension, mime, chunks: [], audio: null,
        phase: 'permission', cancelled: false, pausedDuration: 0, pausedAt: null,
      };
      active = session;
      messages.delete(context.key);
      updateUI();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false,
        });
        if (active !== session || session.cancelled) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        session.stream = stream;
        const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64000 });
        session.recorder = recorder;
        recorder.addEventListener('dataavailable', event => {
          if (!session.cancelled && event.data?.size) session.chunks.push(event.data);
        });
        recorder.addEventListener('error', () => {
          if (active !== session) return;
          saveMessage(session.key, 'The recording failed. Please try again.', 'error');
          discardSession();
        });
        recorder.addEventListener('stop', () => {
          closeMicrophone(session);
          clearTimers(session);
          if (active !== session || session.cancelled) return;
          const actualMime = recorder.mimeType || mime;
          const audio = new Blob(session.chunks, { type: actualMime });
          session.chunks = [];
          const recordedMs = Date.now() - session.recordStarted - (session.pausedDuration || 0);
          if (recordedMs < 900 || audio.size < 256) {
            saveMessage(session.key, 'No speech was recorded. Speak for at least one second.', 'error');
            discardSession();
            return;
          }
          if (audio.size > MAX_AUDIO_BYTES) {
            saveMessage(session.key, 'Recording is too large. Try a shorter answer.', 'error');
            discardSession();
            return;
          }
          session.audio = audio;
          void transcribe(session);
        });
        session.recordStarted = Date.now();
        recorder.start(1000);
        session.phase = 'recording';
        session.clock = setInterval(updateUI, 1000);
        session.deadline = setTimeout(() => stopRecording(session), MAX_RECORD_MS);
        updateUI();
      } catch (error) {
        if (active !== session || session.cancelled) return;
        const reason = error?.name;
        const message = reason === 'NotAllowedError' || reason === 'PermissionDeniedError'
          ? 'Microphone access was blocked. Allow microphone permission in browser site settings.'
          : reason === 'NotFoundError' ? 'No microphone was detected. Connect a microphone and retry.'
            : reason === 'NotReadableError' ? 'Microphone is being used by another app or is unavailable.'
              : 'Could not start recording. Check your microphone and browser support.';
        saveMessage(session.key, message, 'error');
        discardSession();
      }
    }

    function pauseOrResume() {
      if (!active?.recorder) return;
      try {
        if (active.phase === 'recording') {
          active.recorder.pause();
          active.pausedAt = Date.now();
          active.phase = 'paused';
        } else if (active.phase === 'paused') {
          active.recorder.resume();
          active.pausedDuration += Date.now() - active.pausedAt;
          active.pausedAt = null;
          active.phase = 'recording';
        }
      } catch {
        // Browser may not implement pause even when it implements MediaRecorder.
        saveMessage(active.key, 'Pause/resume is not supported by this browser.', 'error');
      }
      updateUI();
    }

    function attach({ key, textarea, getAuthHeaders, canStart, onUnauthorized, onTranscript, terms }) {
      if (!textarea || !textarea.isConnected) return;
      const root = document.createElement('div');
      root.className = 'ri-voice-input';
      const actions = document.createElement('div');
      actions.className = 'voice-actions';
      const record = document.createElement('button');
      record.type = 'button';
      record.className = 'voice-record-button';
      const pause = document.createElement('button');
      pause.type = 'button';
      pause.className = 'voice-secondary-button';
      const discard = document.createElement('button');
      discard.type = 'button';
      discard.className = 'voice-secondary-button voice-discard';
      discard.textContent = '✕ Discard recording';
      const language = document.createElement('select');
      language.className = 'voice-language';
      language.setAttribute('aria-label', 'Transcription language');
      for (const [value, title] of [['en', 'English'], ['auto', 'Auto-detect language']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = title;
        language.append(option);
      }
      const label = document.createElement('span');
      label.className = 'voice-status';
      label.setAttribute('role', 'status');
      label.setAttribute('aria-live', 'polite');
      const note = document.createElement('p');
      note.className = 'voice-privacy';
      note.textContent = 'Audio is sent to Groq for transcription only after you stop. Review the text before evaluation.';
      record.addEventListener('click', () => {
        if (active?.key === key) {
          if (active.phase === 'recording' || active.phase === 'paused') stopRecording(active);
          else if (active.phase === 'failed') void transcribe(active);
          else if (active.phase === 'ready') finishSession(active, active.transcript);
          return;
        }
        if (active || !canStart()) return;
        void startRecording({ key, language: language.value, getAuthHeaders, onUnauthorized, onTranscript,
          terms: Array.isArray(terms) ? terms : [] });
      });
      pause.addEventListener('click', pauseOrResume);
      discard.addEventListener('click', () => {
        if (active?.key === key) discardSession('Recording discarded.');
      });
      actions.append(record, pause, discard, language);
      root.append(actions, label, note);
      textarea.after(root);
      visible = { key, root, record, pause, discard, language, label, textarea, canStart };
      updateUI();
    }

    function stopOnNavigation() {
      if (!active) return;
      if (active.phase === 'permission') discardSession('Recording cancelled.');
      else if (active.phase === 'recording' || active.phase === 'paused') stopRecording(active);
      // A completed recording may finish transcribing after navigating to another question;
      // its transcript is still appended to the correct answer draft.
    }

    return { attach, stopOnNavigation, cancelAll: () => discardSession(),
      getBusy: () => Boolean(active), getActiveKey: () => active?.key || null };
  }

  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/css/voiceDictation.css';
  document.head.append(style);
  window.InterviewVoiceDictation = { create: createVoiceDictation };
})();
