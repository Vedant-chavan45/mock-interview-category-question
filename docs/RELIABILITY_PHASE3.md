# AI Interview Studio — Evaluation Reliability and Session Recovery

## Changes in this patch

1. **No false zero from malformed AI citations.** When the evaluator's evidence is paraphrased, the backend attempts to identify an actual supporting excerpt in the submitted answer. If a relevant answer has no defensible evidence, the evaluation fails with a retryable response rather than issuing an unjustified `0/10`. A truly irrelevant answer may still receive zero.
2. **Answers are saved before evaluation.** Edited answer text atomically clears the evaluation of the previous answer. A failed provider call keeps the new text saved without attaching a stale score. Evaluation results can only be attached to the exact question, answer and revision that were evaluated.
3. **Authenticated autosave of answer drafts.** Drafts are saved after a short pause in typing, on field blur and before evaluation. A versioned write protects against stale updates from concurrent tabs. The interface shows Saved, Saving, Unsaved or a retryable error.
4. **Resume previous sessions.** Up to 12 recently updated resume/interview sessions appear after signing in. The owner can restore their parsed resume, role, required skills, questions, saved answers and scores without uploading again. The list exposes only session summaries.
5. **Tests brought up to date.** Old tests that mocked a retired multi-call technical generation flow now test the current compact technical format and optional reviewer correctly. The new regression tests exercise evidence grounding, concurrent updates, lost-provider-response handling, session ownership and the autosave queue.
6. **FreeRTOS classification.** The technical assessment target classifier recognizes FreeRTOS as a framework/platform.

## Install

Stop the Node server. Back up the project directory and extract the ZIP **over the current optimized project folder**. No database migration or new package is needed. The existing MongoDB document shape is compatible; missing `answerRevision` is treated as zero until the answer is edited.

```powershell
cd "C:\Users\vedan\Downloads\resume-interview-project-improved\resume-interview-project-optimized"
Expand-Archive "$HOME\Downloads\AI_Interview_Studio_Reliability_Phase3_Patch.zip" -DestinationPath . -Force
npm test
npm start
```

**Keep your existing `.env`, the voice transcription files and custom theme CSS.** The patch does not contain `.env`, `node_modules`, `public/css/studio.css` or speech transcription files. It updates `public/index.html` and `public/js/app.js` because those files are where the app integrates the new UI features. It retains their voice-to-text integration.

## API endpoints

- `GET /api/resume` — last 12 sessions for the signed-in user, with metadata only.
- `GET /api/resume/:id/session` — resume analysis and setup for the owner of a session.
- `GET /api/resume/:id/practice` — existing, owner-scoped saved question records; answer revisions are now included.
- `PUT /api/resume/:id/questions/:category/:questionIndex/answer` — save draft. Body: `{ "question": "exact stored question", "answer": "candidate's answer", "revision": 0 }`. Response: `{ "answer": "...", "revision": 1, "evaluation": null }` for an edited answer. Returns `409` for stale question or revision, `404` for wrong owner, `400/413` for invalid input.
- `POST /api/resume/:id/questions/:category/:questionIndex/evaluate` — unchanged URL; now accepts the optional `question` and `revision` used by the UI. Its successful response includes the updated revision and evaluation. On AI failure it returns an error with `answerSaved: true` and the revision, provided the answer had already been stored successfully.

## Manual quality checks

1. Answer a question, stop typing and confirm **Saved to your interview**.
2. Refresh or sign out, then sign in. Choose the saved session and confirm the draft, selected role and scores are restored.
3. Reopen a scored question, change the text and confirm the old score disappears before reevaluation. Simulate provider unavailability and verify the new answer remains saved.
4. Open the same account in two tabs. Edit the same question in both; one should report a conflict instead of silently overwriting the other.
5. Generate questions in every category, type and dictate an answer, navigate between questions, and verify the draft is saved to the correct question.
6. Verify the existing voice-to-text recording, theme toggle, centered brand icon and Groq model selection still work.
7. Test on your deployed environment with the database connected. Unit tests use mocks and do **not** prove a real browser, network or MongoDB transaction works in every scenario.

## Limits / next steps

- Autosave requires connectivity. A tab closed while data is still marked **Unsaved** may lose that unsaved text; the page-exit save is best-effort. No drafts are placed in localStorage for privacy.
- Concurrent-write protection is per question and checks revision + question + answer. The in-memory busy indicators and upload limits still need distributed coordination if this app is run behind multiple server instances.
- Server-side session storage will grow over time; add deletion, retention settings and downloadable data for a public-facing product.
- AI scoring remains probabilistic; the evidence guard prevents one class of false zero, not all grading errors.
- No live Groq or audio-transcription calls were made during automated tests. Keep your existing free-tier Groq settings and STT files.
