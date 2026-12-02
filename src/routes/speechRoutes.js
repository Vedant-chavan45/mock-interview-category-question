'use strict';
const express = require('express');
const multer = require('multer');
const { transcribeAudio, SpeechError, MAX_AUDIO_BYTES } = require('../services/speechTranscriptionService');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 2, parts: 3, fieldSize: 1536 },
});

// Small per-authenticated-user throttle prevents accidental quota exhaustion.
// For multi-instance deployments replace this local map with a shared limiter.
const recentRequests = new Map();
function speechThrottle(req, res, next) {
  const key = String(req.user?.id || '');
  const now = Date.now();
  if (recentRequests.size > 500) {
    for (const [id, entries] of recentRequests) {
      const fresh = entries.filter(time => now - time < 60_000);
      if (fresh.length) recentRequests.set(id, fresh); else recentRequests.delete(id);
    }
  }
  const recent = (recentRequests.get(key) || []).filter(time => now - time < 60_000);
  if (recent.length >= 8) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ code: 'speech-local-limit', error: 'Too many voice requests. Wait a minute and retry.', retryAfterSeconds: 60 });
  }
  recent.push(now);
  recentRequests.set(key, recent);
  return next();
}

router.post('/transcribe', speechThrottle, (req, res, next) => {
  upload.single('audio')(req, res, error => {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      return res.status(tooLarge ? 413 : 400).json({ code: error.code, error: tooLarge
        ? 'Recording is too large. Keep recordings under three minutes.'
        : 'Invalid recording upload.' });
    }
    if (error) return res.status(400).json({ code: 'invalid-audio', error: 'Invalid recording upload.' });
    next();
  });
}, async (req, res) => {
  try {
    let terms = [];
    if (typeof req.body?.terms === 'string') {
      try { terms = JSON.parse(req.body.terms); } catch { /* ignore malformed optional hints */ }
    }
    const result = await transcribeAudio({ file: req.file, language: req.body?.language || 'en', terms });
    return res.json(result);
  } catch (error) {
    if (error instanceof SpeechError) {
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      return res.status(error.status).json({ error: error.message, code: error.code,
        ...(error.retryAfter ? { retryAfterSeconds: error.retryAfter } : {}) });
    }
    console.error('[speech] Unexpected transcription error:', error?.name || 'UnknownError');
    return res.status(500).json({ error: 'Speech transcription failed.', code: 'speech-error' });
  }
});

module.exports = router;
