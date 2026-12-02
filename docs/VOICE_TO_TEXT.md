# Voice-to-text interview answers

## Overview

- **Record answer** opens microphone permission in Chrome, Edge, or other supported modern browsers.
- **Pause / Resume** controls capture. **Stop & transcribe** stops the microphone immediately and sends the completed audio securely to the authenticated backend.
- The backend sends audio in-memory to Groq **`whisper-large-v3`**, its accuracy-oriented Whisper model, for transcription only.
- The result is appended to the **correct question's editable answer draft**. The user must review/edit it and click **Evaluate answer** manually.
- The user can move to another question while a stopped recording transcribes: the transcript is appended to its original question. An actively recording microphone is stopped on navigation.
- **Discard recording** cancels the recording/transcription. Failures retain the audio **in browser memory** for retry without rerecording, until discarded, successful, or the page is closed.
- No audio files are saved to disk or MongoDB by this application. Audio is still sent to **Groq as a third-party processor** when transcription is requested; consult Groq's policies for provider-side retention.

## Configuration

In the existing **private** `.env` file:

```env
GROQ_API_KEY=your-private-key
GROQ_STT_MODEL=whisper-large-v3
```

The speech setting is **independent of `AI_PROVIDER`**: a Groq key is required even if the interview questions use local Ollama. The existing Groq key can be reused. To prioritize speed and lower provider compute time instead, set `GROQ_STT_MODEL=whisper-large-v3-turbo`. The model can be changed without frontend edits.

Requires Node.js 20+ and microphone permission in a secure browser context (`http://localhost:5001` or HTTPS). The site must be visited from the same origin as the Express server. Don't expose the server publicly without HTTPS, user authentication, and production-ready quota enforcement.

## Accuracy and accessibility

- Defaults to **English** language detection constraint for technical interviews (typically increases accuracy). The UI also offers **Auto-detect language** for multilingual speech.
- Server provides **sanitized vocabulary hints** from the selected required skills plus common software terms; it never supplies a model-generated answer to the speech recognizer.
- Speech recognition may still miss proper nouns, accents, code symbols, or mishear quiet speech. Users should correct the editable transcript before scoring.
- The UI does **not** pretend to supply live captions or stream partial recognition while the microphone is open. It transcribes once after recording stops.
- Browser handles echo cancellation, noise suppression, and automatic gain where supported; using a headset or quiet room improves quality.
- Buttons have descriptive labels, a live status region, keyboard-accessible controls, and visible dark/light theme focus states.

## Reliability and limits

- The browser automatically stops capture after **3 minutes**; audio upload is limited to **12 MiB**.
- Supported audio containers: **WebM, MP4, OGG** (and WAV from compatible clients). The server checks their headers rather than trusting the multipart MIME string.
- The endpoint is `POST /api/speech/transcribe` behind the existing JWT authentication middleware and an in-process throttle of 8 requests/user/minute.
- The server keeps Groq credentials private, applies a 90-second request timeout, and handles 429 rate limits and service failures with non-leaking errors.
- A failed transcription can retry from the retained browser audio. It is not retried automatically, avoiding duplicate quota usage.
- Groq free-tier audio quotas and availability apply. The in-process throttle is not a distributed rate limiter; use Redis/shared enforcement for multi-instance production.
- Recordings are not preserved across page reloads, and transcripts aren't persisted to MongoDB until the user submits the answer for evaluation through the existing workflow. Do not navigate away before recording stops if you need its audio.

## Manual QA checklist

1. Log in, upload a valid resume, select role and required skills, prepare questions.
2. Under any question, click **Record answer**, allow microphone, speak for 5–10 seconds, click **Stop & transcribe**.
3. Verify the transcript appears in the correct answer box and can be edited or replaced. Scoring must not begin automatically.
4. Verify **Pause**/**Resume**, **Discard recording**, and microphone-denied behavior.
5. Test navigation while recording; capture should stop, and successful transcription should appear in the originating question when you return.
6. Disable network while transcribing: retry must use saved audio, not re-record.
7. Test English and auto-detect, silent audio, speech containing `C++`, `Node.js`, `SQL`, etc.
8. Confirm the browser requests `POST /api/speech/transcribe`, and that no `GROQ_API_KEY` appears in browser files, requests, or responses.
9. Test mobile browser in HTTPS context; test a desktop Chrome/Edge first. Browser codecs and hardware affect support.

## Automated QA

```powershell
node --test test/speechTranscription.test.js test/voiceDictationClient.test.js
npm test
```

These tests mock the Groq API; they **do not measure real-world speech-recognition word error rate**. Validate with samples spoken by actual candidates before claiming ChatGPT-level accuracy.
