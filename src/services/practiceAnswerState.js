'use strict';

// Questions are embedded in Resume.practice (Mixed). Each write is guarded by
// the original question, answer and revision, so regeneration/another tab
// cannot silently replace work or attach an old evaluation to new text.
const MAX_ANSWER_LENGTH = 8000;

function revisionOf(question) {
  return Number.isSafeInteger(question?.answerRevision) && question.answerRevision >= 0
    ? question.answerRevision : 0;
}

function questionGuard(path, question) {
  return {
    [`${path}.question`]: question.question,
    [`${path}.answer`]: typeof question.answer === 'string' ? question.answer : { $in: ['', null] },
    [`${path}.answerRevision`]: question.answerRevision == null ? { $in: [null, 0] } : question.answerRevision,
  };
}

function changedAnswerUpdate(answer, revision) {
  return { $set: { answer, answerRevision: revision + 1, evaluation: null } };
}

function validateDraftBody(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).some(key => !['answer', 'revision', 'question'].includes(key)) ||
      typeof body.answer !== 'string' || typeof body.question !== 'string' || !body.question.trim() ||
      !Number.isSafeInteger(body.revision) || body.revision < 0) {
    return 'Provide an answer, the exact question and a valid answer revision.';
  }
  if (body.answer.length > MAX_ANSWER_LENGTH) return `Answers must be ${MAX_ANSWER_LENGTH} characters or fewer.`;
  return null;
}

module.exports = { MAX_ANSWER_LENGTH, revisionOf, questionGuard, changedAnswerUpdate, validateDraftBody };
