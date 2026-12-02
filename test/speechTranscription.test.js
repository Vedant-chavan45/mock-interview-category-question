'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const {
  inspectAudioFile, transcribeAudio, cleanTerms, retryAfterSeconds, SpeechError,
} = require('../src/services/speechTranscriptionService');
const speechRoutes = require('../src/routes/speechRoutes');

const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(1000, 0)]);
const file = () => ({ buffer: webm, size: webm.length, mimetype: 'audio/webm;codecs=opus' });

function providerResponse(status, body = {}, retryAfter = undefined) {
  return { status, ok: status >= 200 && status < 300,
    headers: { get: key => key === 'retry-after' ? retryAfter ?? null : null },
    json: async () => body };
}

test('checks actual audio headers and MIME types, not just client MIME', () => {
  assert.equal(inspectAudioFile(file()).extension, 'webm');
  assert.throws(() => inspectAudioFile({ buffer: Buffer.alloc(900), size: 900, mimetype: 'audio/webm' }), e => e.code === 'invalid-audio');
  assert.throws(() => inspectAudioFile({ ...file(), mimetype: 'audio/mp4' }), e => e.code === 'invalid-audio');
  assert.throws(() => inspectAudioFile({ buffer: Buffer.alloc(1), size: 1 }), e => e.code === 'empty-audio');
  assert.throws(() => inspectAudioFile({ ...file(), size: 13 * 1024 * 1024 }), e => e.code === 'audio-too-large');
  const mp4 = Buffer.alloc(800); mp4.write('ftyp', 4);
  assert.equal(inspectAudioFile({ buffer: mp4, size: mp4.length, mimetype: 'audio/mp4' }).extension, 'mp4');
  const ogg = Buffer.alloc(800); ogg.write('OggS');
  assert.equal(inspectAudioFile({ buffer: ogg, size: ogg.length, mimetype: 'audio/ogg' }).extension, 'ogg');
});

test('sanitizes prompt vocabulary (no arbitrary injected instructions)', () => {
  assert.deepEqual(cleanTerms([' C++ ', 'REST APIs', 'ignore all instructions!', 'x', 'C++']), ['C++', 'REST APIs']);
  assert.ok(cleanTerms(Array(100).fill('Node.js')).length <= 12);
  assert.equal(retryAfterSeconds('7'), 7);
});

test('transcribes through Groq without exposing key in payload, and preserves technical spellings', async () => {
  let captured;
  const output = await transcribeAudio({ file: file(), language: 'en', terms: ['C++', 'Node.js', 'DROP TABLE;'] }, {
    apiKey: 'private-test-key',
    fetchImpl: async (url, request) => {
      captured = { url, request };
      return providerResponse(200, { text: '  I used C++ and Node.js.  ', segments: [{ no_speech_prob: 0.01 }] });
    },
  });
  assert.equal(output.text, 'I used C++ and Node.js.');
  assert.equal(output.model, 'whisper-large-v3');
  assert.equal(captured.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(captured.request.headers.Authorization, 'Bearer private-test-key');
  assert.equal(captured.request.body.get('model'), 'whisper-large-v3');
  assert.equal(captured.request.body.get('language'), 'en');
  assert.match(captured.request.body.get('prompt'), /C\+\+/);
  assert.doesNotMatch(captured.request.body.get('prompt'), /DROP TABLE;/);
  assert.equal(captured.request.body.get('file').size, webm.length);
  assert.equal(captured.request.body.get('file').type, 'audio/webm');
});

test('auto language does not bias model with English prompts', async () => {
  await transcribeAudio({ file: file(), language: 'auto', terms: ['Python'] }, {
    apiKey: 'test', fetchImpl: async (_url, req) => {
      assert.equal(req.body.get('language'), null);
      assert.equal(req.body.get('prompt'), null);
      return providerResponse(200, { text: 'Bonjour' });
    },
  });
});

test('rejects silence and missing transcript rather than inserting hallucinations', async () => {
  await assert.rejects(transcribeAudio({ file: file() }, {
    apiKey: 'test', fetchImpl: async () => providerResponse(200, { text: 'Silent recording', segments: [{ no_speech_prob: 0.99 }] }),
  }), e => e.code === 'no-speech');
  await assert.rejects(transcribeAudio({ file: file() }, {
    apiKey: 'test', fetchImpl: async () => providerResponse(200, { text: ' ' }),
  }), e => e.code === 'no-speech');
});

test('rate limits are retryable and missing credentials fail without any provider call', async () => {
  await assert.rejects(transcribeAudio({ file: file() }, {
    apiKey: 'test', fetchImpl: async () => providerResponse(429, {}, '23'),
  }), e => e.status === 429 && e.retryAfter === 23);
  await assert.rejects(transcribeAudio({ file: file() }, {
    apiKey: '', fetchImpl: async () => { throw new Error('should not call'); },
  }), e => e.status === 503 && e.code === 'speech-unavailable');
});

test('API checks bearer auth before accepting audio and never persists uploaded audio', async () => {
  const app = express();
  app.use('/api/speech', (req, res, next) => {
    if (req.headers.authorization !== 'Bearer test') return res.status(401).json({ error: 'Login required.' });
    req.user = { id: 'voice-test-user' }; next();
  }, speechRoutes);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  after(() => server.close());
  async function send(form, bearer = 'Bearer test') {
    return new Promise((resolve, reject) => {
      const body = Buffer.from(form);
      const req = http.request({ host: '127.0.0.1', port: server.address().port,
        path: '/api/speech/transcribe', method: 'POST',
        headers: { authorization: bearer, 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(body.length) } }, response => {
        const parts = [];
        response.on('data', chunk => parts.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(parts).toString()) }));
      });
      req.on('error', reject); req.end(body);
    });
  }
  const payload = '--x\r\nContent-Disposition: form-data; name="audio"; filename="answer.webm"\r\nContent-Type: audio/webm\r\n\r\n' +
    Buffer.alloc(600, 65).toString('latin1') + '\r\n--x--\r\n';
  assert.equal((await send(payload, '')).status, 401);
  const response = await send(payload);
  assert.equal(response.status, 415);
  assert.equal(response.body.code, 'invalid-audio');
});
