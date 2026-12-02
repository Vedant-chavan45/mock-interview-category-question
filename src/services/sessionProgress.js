'use strict';

// Session list summaries must describe persisted work, never inferred scores.
// The raw question/answer content stays server-side.
const CATEGORY_IDS = Object.freeze([
  'domain_fundamentals', 'technical_concepts', 'project_deep_dive',
  'professional_experience', 'applied_scenarios', 'behavioral_collaboration',
]);
const QUESTIONS_PER_CATEGORY = 6;
const TOTAL_QUESTIONS = CATEGORY_IDS.length * QUESTIONS_PER_CATEGORY;

function summarizeSessionProgress(practice) {
  const categories = practice?.categories;
  let preparedQuestions = 0;
  let answeredQuestions = 0;
  let evaluatedQuestions = 0;

  for (const id of CATEGORY_IDS) {
    const questions = Array.isArray(categories?.[id]?.questions) ? categories[id].questions : [];
    for (const item of questions.slice(0, QUESTIONS_PER_CATEGORY)) {
      if (!item || typeof item.question !== 'string' || !item.question.trim()) continue;
      preparedQuestions += 1;
      if (typeof item.answer === 'string' && item.answer.trim()) {
        answeredQuestions += 1;
        if (Number.isFinite(item.evaluation?.score)) evaluatedQuestions += 1;
      }
    }
  }
  return { preparedQuestions, answeredQuestions, evaluatedQuestions, totalQuestions: TOTAL_QUESTIONS };
}

module.exports = { summarizeSessionProgress };
