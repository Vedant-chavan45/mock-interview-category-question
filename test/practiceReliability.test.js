'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Resume = require('../src/models/Resume');
const controller = require('../src/controllers/resumeController');
const evaluator = require('../src/services/answerEvaluationService');

const owner = '000000000000000000000001';
const other = '000000000000000000000002';
const resumeId = '100000000000000000000001';
const category = 'domain_fundamentals';
const path = `practice.categories.${category}.questions.0`;
const questionText = 'How would you verify an API response?';
function respond() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
function request({ userId = owner, body = {}, id = resumeId, questionIndex = '0' } = {}) {
  return { user: { id: userId }, params: { id, category, questionIndex }, body };
}
function setupDb(t, initial = {}) {
  const item = { question: questionText, answer: '', answerRevision: 0, evaluation: null, ...initial };
  const stored = { _id: resumeId, userId: owner, file: { originalName: 'resume.pdf' },
    resumeContext: { targetRole: 'Backend Developer', requiredSkillset: ['Node.js'] },
    pageCount: 1, parsedResume: { skills: ['Node.js'] },
    analysis: { summary: 'Candidate summary.' },
    practice: { categories: { [category]: { status: 'ready', questions: [item, ...Array.from({ length: 5 }, (_, i) => ({ question: `Question ${i + 2}`, answer: '', answerRevision: 0, evaluation: null }))] } } },
  };
  t.mock.method(Resume, 'findOne', ({ userId }) => ({ lean: async () => userId === owner ? structuredClone(stored) : null }));
  const writes = t.mock.method(Resume, 'updateOne', async (filter, change) => {
    if (filter.userId !== owner || filter._id !== resumeId || filter[`${path}.question`] !== item.question) return { matchedCount: 0 };
    const rev = filter[`${path}.answerRevision`];
    if (rev?.$in ? !rev.$in.includes(item.answerRevision) : rev !== item.answerRevision) return { matchedCount: 0 };
    const val = filter[`${path}.answer`];
    if (val?.$in ? !val.$in.includes(item.answer) : val !== item.answer) return { matchedCount: 0 };
    for (const [key, value] of Object.entries(change.$set)) {
      const suffix = key.slice(path.length + 1);
      item[suffix] = value;
    }
    return { matchedCount: 1 };
  });
  return { item, stored, writes };
}

test('model paraphrases are grounded in an actual excerpt rather than creating false zero', () => {
  const answer = 'I would verify the response status code and inspect the JSON response body. I would also check errors.';
  const result = evaluator.validateEvaluation({
    relevance: 'good', score: 8.5,
    evidence: ['Verify status code and response body'],
    feedback: 'Relevant testing steps, with some missing negative cases.',
    strengths: ['Status and response validation are covered.'],
    improvements: ['Explain authentication and boundary cases.'],
  }, answer);
  assert.equal(result.score, 8.5);
  assert.equal(result.relevance, 'good');
  assert.ok(answer.includes(result.evidence[0]), 'Recovered evidence must be taken verbatim from the submitted answer.');
  assert.throws(() => evaluator.validateEvaluation({
    relevance: 'good', score: 9, evidence: ['SQL knowledge and database normalization'],
    feedback: 'The response is relevant to database design.', strengths: ['SQL experience'],
    improvements: ['Provide further reasoning.'],
  }, 'Unrelated banter about holidays.'), { code: 'EVALUATION_INVALID_EVIDENCE' });
});

test('draft validation and authorization reject malformed requests and foreign resumes', async t => {
  setupDb(t);
  for (const body of [
    { answer: 'Test', revision: 0 },
    { answer: 'Test', revision: -1, question: questionText },
    { answer: 'A'.repeat(8001), revision: 0, question: questionText },
    { answer: 'Test', revision: 0, question: questionText, extra: 'injection' },
  ]) {
    const response = respond();
    await controller.saveAnswerDraft(request({ body }), response);
    assert.ok([400, 413].includes(response.statusCode));
  }
  const denied = respond();
  await controller.saveAnswerDraft(request({ userId: other, body: { answer: 'Test', revision: 0, question: questionText } }), denied);
  assert.equal(denied.statusCode, 404);
});

test('saving a changed answer atomically clears old evaluation; stale revisions cannot overwrite it', async t => {
  const { item, writes } = setupDb(t, { answer: 'Old answer', evaluation: { score: 7, feedback: 'Previous evaluation.' } });
  const first = respond();
  await controller.saveAnswerDraft(request({ body: { answer: 'Improved answer', revision: 0, question: questionText } }), first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.revision, 1);
  assert.equal(first.body.evaluation, null);
  assert.equal(item.answer, 'Improved answer');
  assert.equal(item.evaluation, null);
  const stale = respond();
  await controller.saveAnswerDraft(request({ body: { answer: 'Old tab overwrites', revision: 0, question: questionText } }), stale);
  assert.equal(stale.statusCode, 409);
  assert.equal(item.answer, 'Improved answer');
  const noChange = respond();
  await controller.saveAnswerDraft(request({ body: { answer: 'Improved answer', revision: 1, question: questionText } }), noChange);
  assert.equal(noChange.body.revision, 1);
  assert.equal(writes.mock.callCount(), 1);
});

test('provider failure preserves the latest answer and removes a score for older content', async t => {
  const { item } = setupDb(t, { answer: 'Old answer', evaluation: { score: 9 } });
  t.mock.method(evaluator, 'evaluateAnswer', async () => { throw Object.assign(new Error('Quota'), { code: 'GROQ_RATE_LIMITED' }); });
  const response = respond();
  await controller.evaluateAnswer(request({ body: { answer: 'New answer', revision: 0, question: questionText } }), response);
  assert.equal(response.statusCode, 429);
  assert.equal(response.body.answerSaved, true);
  assert.equal(response.body.revision, 1);
  assert.equal(item.answer, 'New answer');
  assert.equal(item.evaluation, null);
});

test('evaluation started on one revision cannot attach a stale score after another tab edits', async t => {
  const { item } = setupDb(t, { answer: 'Initial answer' });
  let settle;
  t.mock.method(evaluator, 'evaluateAnswer', () => new Promise(resolve => { settle = resolve; }));
  const first = respond();
  const pending = controller.evaluateAnswer(request({ body: { answer: 'Initial answer', revision: 0, question: questionText } }), first);
  await new Promise(resolve => setImmediate(resolve));
  const draft = respond();
  await controller.saveAnswerDraft(request({ body: { answer: 'Updated in another tab', revision: 0, question: questionText } }), draft);
  assert.equal(draft.statusCode, 200);
  settle({ relevance: 'good', score: 8.5, evidence: ['Initial answer'], feedback: 'Helpful response.',
    strengths: ['A correct approach.'], improvements: ['Add more detail.'], model: 'mock' });
  await pending;
  assert.equal(first.statusCode, 409);
  assert.equal(item.answer, 'Updated in another tab');
  assert.equal(item.evaluation, null);
});

test('session reads are scoped to the owner, without exposing raw resumes in the listing', async t => {
  const { stored } = setupDb(t);
  stored.updatedAt = new Date('2026-11-23');
  const get = respond();
  await controller.getSession(request(), get);
  assert.equal(get.statusCode, 200);
  assert.equal(get.body.fileName, 'resume.pdf');
  assert.equal(get.body.targetRole, 'Backend Developer');
  const denied = respond();
  await controller.getSession(request({ userId: other }), denied);
  assert.equal(denied.statusCode, 404);
  t.mock.method(Resume, 'find', () => ({ sort: () => ({ limit: () => ({ select: () => ({ lean: async () => [stored] }) }) }) }));
  const listing = respond();
  await controller.listSessions(request(), listing);
  assert.equal(listing.statusCode, 200);
  assert.equal(listing.body.sessions[0].targetRole, 'Backend Developer');
  assert.ok(!Object.hasOwn(listing.body.sessions[0], 'parsedResume'));
});
