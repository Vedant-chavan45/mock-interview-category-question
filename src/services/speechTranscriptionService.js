'use strict';

// Voice answers are ephemeral: no disk writes, no audio logs, and no database storage.
// Only the audio buffer and short vocabulary hints are sent to Groq.
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_TRANSCRIPT_LENGTH = 8000;
const REQUEST_TIMEOUT_MS = 90_000;
const TRANSCRIPTION_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const ALLOWED_MODELS = new Set(['whisper-large-v3', 'whisper-large-v3-turbo']);

class SpeechError extends Error {
  constructor(message, status = 400, code = 'speech-error', retryAfter = null) {
    super(message);
    this.name = 'SpeechError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function inspectAudioFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.size < 256) {
    throw new SpeechError('Record a spoken answer before requesting transcription.', 400, 'empty-audio');
  }
  if (file.size > MAX_AUDIO_BYTES) {
    throw new SpeechError('This recording is too large. Keep recordings under three minutes.', 413, 'audio-too-large');
  }
  const header = file.buffer;
  const ebml = header.length >= 4 && header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  const ogg = header.subarray(0, 4).toString('ascii') === 'OggS';
  const mp4 = header.subarray(4, 8).toString('ascii') === 'ftyp';
  const wav = header.subarray(0, 4).toString('ascii') === 'RIFF' && header.subarray(8, 12).toString('ascii') === 'WAVE';
  // Verify the actual container; a forged multipart MIME type is not enough.
  const format = ebml ? 'webm' : ogg ? 'ogg' : mp4 ? 'mp4' : wav ? 'wav' : null;
  if (!format) throw new SpeechError('Unsupported or invalid recording format. Use a modern browser with MediaRecorder support.', 415, 'invalid-audio');
  const suppliedMime = String(file.mimetype || '').toLowerCase().split(';')[0].trim();
  const expected = { webm: 'audio/webm', ogg: 'audio/ogg', mp4: 'audio/mp4', wav: 'audio/wav' }[format];
  if (suppliedMime && ![expected, 'application/octet-stream', ...(format === 'mp4' ? ['audio/x-m4a', 'video/mp4'] : [])].includes(suppliedMime)) {
    throw new SpeechError('The recording type does not match its file contents.', 415, 'invalid-audio');
  }
  return { extension: format, mime: expected };
}

function cleanTerms(terms) {
  if (!Array.isArray(terms)) return [];
  const cleaned = new Set();
  for (const value of terms.slice(0, 15)) {
    if (typeof value !== 'string') continue;
    const term = value.trim().replace(/\s+/g, ' ');
    if (term.length > 1 && term.length <= 45 && /^[\p{L}\p{N}\s+#.\-/&()]+$/u.test(term)) cleaned.add(term);
  }
  return [...cleaned].slice(0, 12);
}

function retryAfterSeconds(value) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(3600, Math.ceil(seconds));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(1, Math.min(3600, Math.ceil((date - Date.now()) / 1000)));
  return null;
}

async function transcribeAudio({ file, language = 'en', terms = [] }, options = {}) {
  const { extension, mime } = inspectAudioFile(file);
  const apiKey = (options.apiKey ?? process.env.GROQ_API_KEY ?? '').trim();
  if (!apiKey) throw new SpeechError('Voice transcription is not configured. Set GROQ_API_KEY in your local .env.', 503, 'speech-unavailable');
  const configuredModel = (options.model ?? process.env.GROQ_STT_MODEL ?? 'whisper-large-v3').trim();
  if (!ALLOWED_MODELS.has(configuredModel)) {
    throw new SpeechError('Unsupported speech model configured on server.', 503, 'speech-unavailable');
  }
  if (language !== 'en' && language !== 'auto') throw new SpeechError('Choose English or automatic language detection.', 400, 'invalid-language');

  const form = new FormData();
  form.set('file', new Blob([file.buffer], { type: mime }), `interview-answer.${extension}`);
  form.set('model', configuredModel);
  form.set('response_format', 'verbose_json');
  form.set('temperature', '0');
  if (language === 'en') {
    form.set('language', 'en');
    const spellings = cleanTerms(terms);
    // Vocabulary only: never supply the question, a candidate answer, or instructions to invent speech.
    const standard = ['C++', 'JavaScript', 'Node.js', 'REST API', 'SQL', 'Git', 'React', 'MongoDB'];
    const prompt = `Technical terms: ${[...new Set([...spellings, ...standard])].join(', ')}.`;
    form.set('prompt', prompt.slice(0, 450));
  }

  let response;
  try {
    response = await (options.fetchImpl || fetch)(TRANSCRIPTION_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new SpeechError('Transcription timed out. Retry your saved recording.', 504, 'speech-timeout');
    }
    throw new SpeechError('Cannot reach the speech service. Check your internet connection and retry.', 502, 'speech-network');
  }
  if (response.status === 429) {
    throw new SpeechError('Groq speech transcription quota was reached. Retry when it resets; your recording is still available.',
      429, 'speech-rate-limit', retryAfterSeconds(response.headers.get('retry-after')));
  }
  if (!response.ok) {
    // Do not leak provider error bodies, credentials, or user audio in logs or API responses.
    if (response.status === 401 || response.status === 403) throw new SpeechError('Groq rejected the configured API key for speech transcription.', 503, 'speech-unavailable');
    if (response.status === 413) throw new SpeechError('Recording exceeds the speech provider size limit.', 413, 'audio-too-large');
    if (response.status === 400 || response.status === 422) throw new SpeechError('This recording could not be processed. Try again with clear speech.', 422, 'invalid-audio');
    throw new SpeechError('The speech service is temporarily unavailable. Retry the saved recording.', 502, 'speech-provider');
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new SpeechError('Speech service returned an unreadable response. Retry the recording.', 502, 'speech-provider');
  }
  const transcription = typeof payload?.text === 'string' ? payload.text.replace(/\s+/g, ' ').trim() : '';
  const segments = Array.isArray(payload?.segments) ? payload.segments : [];
  if (!transcription || (segments.length && segments.every(segment => Number(segment.no_speech_prob) >= 0.95))) {
    throw new SpeechError('No clear speech was detected. Check your microphone and record again.', 422, 'no-speech');
  }
  if (transcription.length > MAX_TRANSCRIPT_LENGTH) {
    throw new SpeechError('Transcript is too long for one answer. Record a shorter response.', 422, 'transcript-too-long');
  }
  return { text: transcription, model: configuredModel };
}

module.exports = { transcribeAudio, inspectAudioFile, cleanTerms, retryAfterSeconds, SpeechError, MAX_AUDIO_BYTES };
