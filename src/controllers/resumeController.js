const mongoose = require('mongoose');
const Resume = require('../models/Resume');
const pdfService = require('../services/pdfService');
const resumeValidityService = require('../services/resumeValidityService');
const resumeIntakeService = require('../services/resumeIntakeService');
const resumeParserService = require('../services/resumeParserService');
const ollamaService = require('../services/ollamaService');
const { getAIConfig, isValidAISource } = require('../ai/config');
const contextBuilder = require('../services/contextBuilder');
const questionGeneratorService = require('../services/questionGeneratorService');
const answerEvaluationService = require('../services/answerEvaluationService');
const { getQuestionCategory } = require('../services/questionCategories');
const { detectCoveredSkills, normalizeHistory, buildCoverageLedger } = require('../services/questionRotationService');
const { MAX_ANSWER_LENGTH, revisionOf, questionGuard, validateDraftBody } = require('../services/practiceAnswerState');
const { summarizeSessionProgress } = require('../services/sessionProgress');

const activeCategoryGenerations = new Set();
const activeAnswerEvaluations = new Set();
const MAX_REQUIRED_SKILLS = 20;
const MAX_SKILL_LENGTH = 80;

/**
 * Accept the requiredSkillset sent by the frontend as a JSON string
 * (multipart/form-data) or as an array (for other compatible callers).
 * Normalize whitespace and remove duplicate skills case-insensitively.
 */
function parseRequiredSkillset(value) {
  let skills;

  try {
    skills = Array.isArray(value) ? value : JSON.parse(value);
  } catch {
    const error = new Error('Required skillset must be a valid JSON array.');
    error.statusCode = 400;
    throw error;
  }

  if (!Array.isArray(skills)) {
    const error = new Error('Required skillset must be an array.');
    error.statusCode = 400;
    throw error;
  }

  if (skills.length === 0) {
    const error = new Error('Select at least one required skill.');
    error.statusCode = 400;
    throw error;
  }

  if (skills.length > MAX_REQUIRED_SKILLS) {
    const error = new Error(`Select no more than ${MAX_REQUIRED_SKILLS} skills.`);
    error.statusCode = 400;
    throw error;
  }

  const normalized = [];
  const seen = new Set();

  for (const skill of skills) {
    if (typeof skill !== 'string' || !skill.trim()) {
      const error = new Error('Every required skill must be a non-empty string.');
      error.statusCode = 400;
      throw error;
    }

    const clean = skill.trim();

    if (clean.length > MAX_SKILL_LENGTH) {
      const error = new Error(`Each skill must be ${MAX_SKILL_LENGTH} characters or fewer.`);
      error.statusCode = 400;
      throw error;
    }

    const key = clean.toLowerCase();

    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(clean);
    }
  }

  return normalized;
}

async function validateResumeUpload(req, res) {
  try {
    if (!mongoose.isObjectIdOrHexString(req.user.id)) {
      return res.status(401).json({ error: 'Invalid user identity. Please log in again.' });
    }
    const { pageCount } = await resumeIntakeService.inspectUploadedResume(req.file);
    return res.json({ valid: true, pageCount });
  } catch (err) {
    if (err instanceof resumeValidityService.NotAResumeError) {
      return res.status(422).json({ errorCode: 'not-a-resume', error: err.message });
    }
    if (err instanceof pdfService.UnreadableResumeError) {
      return res.status(422).json({ errorCode: 'unreadable-pdf', error: err.message });
    }
    console.error('[resumeController.validateResumeUpload] Could not validate uploaded PDF.');
    return res.status(500).json({ error: 'Unable to validate PDF resume.' });
  }
}

async function uploadResume(req, res) {
  try {
    if (!mongoose.isObjectIdOrHexString(req.user.id)) {
      return res.status(401).json({
        error: 'Invalid user identity. Please log in again.',
      });
    }

    const targetRole = typeof req.body?.targetRole === 'string'
      ? req.body.targetRole.trim()
      : '';

    if (!targetRole) {
      return res.status(400).json({
        error: 'Please select a target role.',
      });
    }

    if (targetRole.length > 120) {
      return res.status(400).json({
        error: 'Target role must be 120 characters or fewer.',
      });
    }

    const requiredSkillset = parseRequiredSkillset(req.body?.requiredSkillset);

    // Recheck file server-side even if the frontend already ran preflight.
    const { pageCount, parsedResume } = await resumeIntakeService.inspectUploadedResume(req.file);
    const analysis = await ollamaService.analyseResume(parsedResume);

    // Preserve the existing internal interview type while the UI uses
    // Required Skillset as the question-prioritization input.
    const resumeContext = contextBuilder.build(parsedResume, analysis, {
      interviewType: 'Technical',
      targetRole,
      requiredSkillset,
    });

    const resume = await Resume.create({
      userId: req.user.id,
      file: {
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
      },
      parsedResume,
      analysis,
      resumeContext,
      pageCount,
    });

    return res.status(201).json({
      resumeId: resume._id.toString(),
      pageCount,
      parsedResume,
      analysis,
    });
  } catch (err) {
    if (err instanceof resumeValidityService.NotAResumeError) {
      return res.status(422).json({ error: err.message, errorCode: 'not-a-resume' });
    }
    if (err instanceof pdfService.UnreadableResumeError) {
      return res.status(422).json({ error: err.message, errorCode: 'unreadable-pdf' });
    }

    if (err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }

    console.error('[resumeController.uploadResume] Failed to process or save resume.');
    return res.status(500).json({ error: 'Failed to process resume.' });
  }
}

// All authenticated reads share the same ownership boundary.
// Invalid IDs (including old demo JWT subjects) never reach Mongoose casting.
async function findOwnedResume(req) {
  if (!mongoose.isObjectIdOrHexString(req.params.id) ||
      !mongoose.isObjectIdOrHexString(req.user.id)) {
    return null;
  }
  return Resume.findOne({
    _id: req.params.id,
    userId: req.user.id,
  }).lean();
}

async function getResume(req, res) {
  try {
    const record = await findOwnedResume(req);
    if (!record) return res.status(404).json({ error: 'Resume not found.' });
    return res.json({ parsedResume: record.parsedResume, analysis: record.analysis });
  } catch {
    console.error('[resumeController.getResume] Database read failed.');
    return res.status(500).json({ error: 'Failed to retrieve resume.' });
  }
}

async function getContext(req, res) {
  try {
    const record = await findOwnedResume(req);
    if (!record) return res.status(404).json({ error: 'Resume not found.' });
    return res.json(record.resumeContext);
  } catch {
    console.error('[resumeController.getContext] Database read failed.');
    return res.status(500).json({ error: 'Failed to retrieve resume context.' });
  }
}

// The practice endpoint restores category question sets and evaluations for this owned resume.
async function getPractice(req, res) {
  try {
    const record = await findOwnedResume(req);
    if (!record) return res.status(404).json({ error: 'Resume not found.' });
    const categories = record.practice?.categories && typeof record.practice.categories === 'object'
      ? record.practice.categories : {};
    return res.json({ categories });
  } catch {
    console.error('[resumeController.getPractice] Database read failed.');
    return res.status(500).json({ error: 'Failed to retrieve interview practice data.' });
  }
}

// Recent resumes are scoped to the authenticated owner; no raw resume text is
// included in the listing. Sessions can be resumed across browser restarts.
async function listSessions(req, res) {
  try {
    if (!mongoose.isObjectIdOrHexString(req.user.id)) return res.status(401).json({ error: 'Invalid user identity.' });
    const rows = await Resume.find({ userId: req.user.id })
      .sort({ updatedAt: -1, _id: -1 }).limit(12)
      .select('file.originalName resumeContext.targetRole resumeContext.requiredSkillset practice.categories createdAt updatedAt')
      .lean();
    return res.json({ sessions: rows.map(row => ({
      resumeId: String(row._id),
      fileName: row.file?.originalName || 'Resume',
      targetRole: row.resumeContext?.targetRole || 'Not specified',
      requiredSkillset: row.resumeContext?.requiredSkillset || [],
      progress: summarizeSessionProgress(row.practice),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })) });
  } catch {
    console.error('[resumeController.listSessions] Session lookup failed.');
    return res.status(500).json({ error: 'Could not list saved interviews.' });
  }
}

// A single Resume document owns its analysis and all embedded interview practice.
// Deleting this owner-scoped document removes the whole interview atomically.
async function deleteSession(req, res) {
  if (!mongoose.isObjectIdOrHexString(req.user?.id)) {
    return res.status(401).json({ error: 'Invalid user identity.' });
  }
  if (!mongoose.isObjectIdOrHexString(req.params.id)) {
    return res.status(404).json({ error: 'Interview session not found.' });
  }
  try {
    const result = await Resume.deleteOne({ _id: req.params.id, userId: req.user.id });
    if (!result.deletedCount) return res.status(404).json({ error: 'Interview session not found.' });
    return res.json({ deleted: true, resumeId: req.params.id });
  } catch {
    console.error('[resumeController.deleteSession] Session deletion failed.');
    return res.status(500).json({ error: 'Could not delete this interview. Try again.' });
  }
}

async function getSession(req, res) {
  try {
    const record = await findOwnedResume(req);
    if (!record) return res.status(404).json({ error: 'Interview session not found.' });
    return res.json({
      resumeId: String(record._id),
      fileName: record.file?.originalName || 'Resume',
      targetRole: record.resumeContext?.targetRole || 'Not specified',
      requiredSkillset: record.resumeContext?.requiredSkillset || [],
      pageCount: record.pageCount,
      parsedResume: record.parsedResume,
      analysis: record.analysis,
    });
  } catch {
    console.error('[resumeController.getSession] Session lookup failed.');
    return res.status(500).json({ error: 'Could not restore the interview.' });
  }
}

async function saveAnswerDraft(req, res) {
  const category = getQuestionCategory(req.params.category);
  if (!category) return res.status(400).json({ error: 'Unsupported question category.' });
  const questionIndex = Number(req.params.questionIndex);
  if (!Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= 6) {
    return res.status(400).json({ error: 'Question index must be between 0 and 5.' });
  }
  const invalid = validateDraftBody(req.body);
  if (invalid) return res.status(req.body?.answer?.length > MAX_ANSWER_LENGTH ? 413 : 400).json({ error: invalid });
  try {
    const record = await findOwnedResume(req);
    if (!record) return res.status(404).json({ error: 'Resume not found.' });
    const categoryKey = `${req.user.id}:${req.params.id}:${category.id}`;
    if (activeCategoryGenerations.has(categoryKey)) return res.status(409).json({ error: 'Category regeneration is in progress.' });
    const practice = record.practice?.categories?.[category.id];
    if (practice?.status !== 'ready' || !Array.isArray(practice.questions) || practice.questions.length !== 6) {
      return res.status(409).json({ error: 'Generate interview questions before saving an answer.' });
    }
    const question = practice.questions[questionIndex];
    if (!question || question.question !== req.body.question || revisionOf(question) !== req.body.revision) {
      return res.status(409).json({ errorCode: 'stale-answer', error: 'This question or answer has changed in another tab. Copy your draft and reopen the saved interview.' });
    }
    const oldAnswer = typeof question.answer === 'string' ? question.answer : '';
    if (oldAnswer === req.body.answer) {
      return res.json({ answer: oldAnswer, revision: revisionOf(question), evaluation: question.evaluation || null });
    }
    const path = `practice.categories.${category.id}.questions.${questionIndex}`;
    const update = await Resume.updateOne({
      _id: req.params.id, userId: req.user.id, ...questionGuard(path, question),
    }, { $set: {
      [`${path}.answer`]: req.body.answer,
      [`${path}.answerRevision`]: revisionOf(question) + 1,
      [`${path}.evaluation`]: null,
    } });
    if (!update.matchedCount) {
      return res.status(409).json({ errorCode: 'stale-answer', error: 'Your answer changed in another tab. Copy your draft and reopen the interview.' });
    }
    return res.json({ answer: req.body.answer, revision: revisionOf(question) + 1, evaluation: null });
  } catch {
    console.error('[resumeController.saveAnswerDraft] Draft persistence failed.');
    return res.status(500).json({ error: 'Could not save your answer. Your text is still in this tab; retry saving.' });
  }
}

// The older mixed-question demo endpoint is kept for compatibility.
async function getQuestions(req, res) {
  try {
    const record = await findOwnedResume(req);
    if (!record) return res.status(404).json({ error: 'Resume not found.' });
    const result = await questionGeneratorService.generateQuestions(record.resumeContext);
    return res.json(result);
  } catch {
    console.error('[resumeController.getQuestions] Failed to read resume or generate questions.');
    return res.status(500).json({ error: 'Failed to generate questions.' });
  }
}

/** Keep diagnosis actionable without returning model output, resume text, or secrets. */
function classifyQuestionGenerationFailure(err) {
  const code = String(err?.code || '');
  const status = err?.response?.status ?? err?.status;
  if (code === 'QUESTION_QUALITY_REJECTED' || code === 'INVALID_TECHNICAL_OUTPUT' || code === 'INVALID_QUALITY_REVIEW') {
    return { status: 502, errorCode: 'question-quality-rejected',
      error: 'The AI returned questions that did not pass the quality checks. Your previous questions were preserved; please retry.' };
  }
  if (getAIConfig().provider === 'groq') {
    if (code === 'GROQ_RATE_LIMITED') return { status: 429, errorCode: 'ai-rate-limited',
      error: 'Free Groq rate limit reached. Wait for the quota to reset, then retry.' };
    if (code === 'GROQ_API_KEY_MISSING' || code === 'GROQ_AUTH_FAILED') return { status: 503, errorCode: 'ai-auth',
      error: 'Groq API key is missing or invalid. Check GROQ_API_KEY in your local .env.' };
    if (code === 'GROQ_MODEL_UNAVAILABLE') return { status: 502, errorCode: 'ai-model',
      error: 'Configured Groq model is unavailable. Check GROQ_MODEL and your Groq console.' };
    if (code === 'GROQ_REQUEST_REJECTED' || code === 'GROQ_INVALID_CONFIG') return { status: 502, errorCode: 'ai-request',
      error: 'Groq rejected the request. Check the selected model and GROQ_RESPONSE_FORMAT.' };
    if (code === 'GROQ_OUTPUT_LIMIT' || code === 'GROQ_INVALID_RESPONSE') return { status: 502, errorCode: 'invalid-generation',
      error: 'The AI returned an incomplete response. The previous questions were preserved.' };
    if (code === 'ECONNABORTED' || code === 'QUESTION_GENERATION_TIMEOUT') return { status: 504, errorCode: 'ai-timeout',
      error: 'Groq inference timed out. Check the provider status and generation timeout.' };
    return { status: 503, errorCode: 'ai-unavailable',
      error: 'Hosted AI inference is temporarily unavailable. Review the backend error code.' };
  }
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ERR_NETWORK'].includes(code)) {
    return { status: 503, errorCode: 'ollama-unreachable',
      error: 'Cannot connect to the configured Ollama server. Run npm run check:ollama to diagnose the connection.' };
  }
  if (status === 404) {
    return { status: 502, errorCode: 'ollama-model-not-found',
      error: 'Ollama could not find the configured model. Run ollama list and compare it with OLLAMA_MODEL in .env.' };
  }
  if (status === 400 || status === 422) {
    return { status: 502, errorCode: 'ollama-request-rejected',
      error: 'Ollama rejected the generation request. Check model compatibility and run npm run check:ollama.' };
  }
  if (['QUESTION_GENERATION_TIMEOUT', 'ECONNABORTED', 'ETIMEDOUT'].includes(code)) {
    return { status: 504, errorCode: 'ollama-timeout',
      error: 'The local AI model took too long to generate and review the questions. Check Ollama performance and QUESTION_GENERATION_TIMEOUT_MS.' };
  }
  if (['OLLAMA_OUTPUT_LIMIT', 'OLLAMA_INCOMPLETE_STREAM', 'OLLAMA_EMPTY_RESPONSE', 'OLLAMA_INVALID_RESPONSE',
    'INVALID_SKILL_PLAN', 'INVALID_QUALITY_REVIEW', 'QUESTION_QUALITY_REJECTED'].includes(code) ||
      err?.message === 'Invalid generated questions.' || err?.diagnosticReason?.includes('question-validation-error') ||
      err instanceof SyntaxError) {
    return { status: 502, errorCode: 'invalid-generation',
      error: code === 'OLLAMA_OUTPUT_LIMIT'
        ? 'Ollama stopped before completing the structured response. Try a faster or more capable model, or increase the generation context and token limits.'
        : 'Ollama returned an incomplete or invalid question set. The previous questions were preserved. Check the server diagnostics.' };
  }
  return { status: 503, errorCode: 'generation-failed',
    error: 'AI question generation failed. Check the backend terminal for its error code, then run npm run check:ollama.' };
}

async function generateCategoryQuestions(req, res) {
  const category = getQuestionCategory(req.params.category);
  if (!category) return res.status(400).json({ error: 'Unsupported question category.' });
  const body = req.body;
  if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)) {
    return res.status(400).json({ error: 'Category generation does not accept request data.' });
  }
  try {
    const record = await findOwnedResume(req);
    if (!record) return res.status(404).json({ error: 'Resume not found.' });
    const key = `${req.user.id}:${req.params.id}:${category.id}`;
    if (activeCategoryGenerations.has(key) || [...activeAnswerEvaluations].some((activeKey) => activeKey.startsWith(`${key}:`))) {
      return res.status(409).json({ error: 'Generation or answer evaluation is already in progress for this category.' });
    }
    activeCategoryGenerations.add(key);
    const generation = new AbortController();
    const abortIfDisconnected = () => { if (!res.writableEnded) generation.abort(); };
    res.on?.('close', abortIfDisconnected);
    try {
      const existing = record.practice?.categories?.[category.id];
      const historicalSets = normalizeHistory(existing?.history);
      if (Array.isArray(existing?.questions) && existing.questions.length) {
        historicalSets.push({
          questions: existing.questions.map((question) => ({ ...question })),
          skillsCovered: Array.isArray(existing.skillsCovered) ? existing.skillsCovered : [],
          coverage: Array.isArray(existing.coverage) ? existing.coverage : [],
          generationNumber: Number.isInteger(existing.generationNumber) ? existing.generationNumber : undefined,
        });
      }
      const force = req.get?.('X-Regenerate') === 'true' ||
        req.headers?.['x-regenerate'] === 'true' || historicalSets.length > 0;
      // One interview across six categories: share prior questions for
      // cross-category diversity without changing per-category rotation history.
      const crossCategoryQuestions = Object.entries(record.practice?.categories || {})
        .filter(([otherId]) => otherId !== category.id)
        .flatMap(([, categoryState]) => [
          ...(Array.isArray(categoryState?.history) ? categoryState.history
            .flatMap((set) => Array.isArray(set?.questions) ? set.questions : []) : []),
          ...(Array.isArray(categoryState?.questions) ? categoryState.questions : []),
        ])
        .map((item) => typeof item === 'string' ? item : item?.question)
        .filter((value) => typeof value === 'string' && value.trim())
        .slice(-24);
      const result = await questionGeneratorService.generateCategoryQuestions(record.resumeContext, category.id,
        { force, signal: generation.signal, history: historicalSets, crossCategoryQuestions });
      if (result?.status !== 'ready' || !isValidAISource(result.source, result.model) ||
          !Array.isArray(result.questions) || result.questions.length !== 6) {
        return res.status(502).json({ category: category.id, status: 'failed', errorCode: 'invalid-generation',
          error: 'Question generation did not produce a validated AI question set. Retry to try again.' });
      }
      const generationNumber = Number.isInteger(existing?.generationNumber)
        ? existing.generationNumber + 1 : historicalSets.length + 1;
      const skillsCovered = detectCoveredSkills(result.questions, record.resumeContext.requiredSkillset);
      const coverage = result.questions.map((question) => ({
        primaryRequiredSkill: question.primaryRequiredSkill || '',
        primaryAssessmentTarget: question.primaryAssessmentTarget || '',
        subtopic: question.subtopic || '',
        assessmentObjective: question.assessmentObjective || '',
        coverageSignature: question.coverageSignature || '',
      })).filter((entry) => entry.primaryRequiredSkill || entry.primaryAssessmentTarget);
      const savedCategory = {
        categoryId: category.id,
        model: result.model,
        source: result.source,
        status: result.status,
        metrics: result.metrics,
        generatedAt: new Date(),
        questions: result.questions.map((question) => ({ ...question, answer: '', answerRevision: 0, evaluation: null })),
        skillsCovered,
        coverage,
        coverageLedger: buildCoverageLedger(historicalSets, record.resumeContext.requiredSkillset, result.questions, generationNumber),
        generationNumber,
        history: historicalSets.slice(-29).map((set) => ({
          questions: set.questions,
          skillsCovered: set.skillsCovered,
          coverage: set.coverage,
          generationNumber: set.generationNumber,
        })),
      };
      const update = await Resume.updateOne(
        { _id: req.params.id, userId: req.user.id },
        { $set: { [`practice.categories.${category.id}`]: savedCategory } },
      );
      if (update.matchedCount === 0) return res.status(404).json({ error: 'Resume not found.' });
      return res.json({ ...result, category: category.id, questions: savedCategory.questions,
        skillsCovered: savedCategory.skillsCovered, coverage: savedCategory.coverage,
        coverageLedger: savedCategory.coverageLedger, generationNumber: savedCategory.generationNumber });
    } catch (err) {
      if (generation.signal.aborted) return undefined;
      if (err?.code === 'INSUFFICIENT_RESUME_EVIDENCE') {
        return res.status(422).json({ category: category.id, status: 'insufficient-evidence',
          errorCode: 'insufficient-evidence', error: 'This resume does not contain enough documented evidence for this category.' });
      }
      const classified = classifyQuestionGenerationFailure(err);
      // Never log raw prompts or model responses: they can contain candidate résumé data.
      const safeReason = String(err?.diagnosticReason || err?.code || err?.name || 'unknown')
        .replace(/[\r\n]+/g, ' ').slice(0, 240);
      console.error(`[resumeController.generateCategoryQuestions] category=${category.id} errorCode=${classified.errorCode} cause=${safeReason} upstreamStatus=${err?.response?.status || 'none'}`);
      return res.status(classified.status).json({ category: category.id, status: 'failed',
        errorCode: classified.errorCode, error: classified.error });
    } finally {
      res.off?.('close', abortIfDisconnected);
      activeCategoryGenerations.delete(key);
    }
  } catch {
    console.error('[resumeController.generateCategoryQuestions] Resume lookup failed.');
    return res.status(500).json({ error: 'Failed to read the resume.' });
  }
}

async function evaluateAnswer(req, res) {
  const category = getQuestionCategory(req.params.category);
  if (!category) return res.status(400).json({ error: 'Unsupported question category.' });
  const questionIndex = Number(req.params.questionIndex);
  if (!Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= 6) {
    return res.status(400).json({ error: 'Question index must be between 0 and 5.' });
  }
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['answer', 'revision', 'question'].includes(key)) ||
      typeof body.answer !== 'string' ||
      (body.revision !== undefined && (!Number.isSafeInteger(body.revision) || body.revision < 0)) ||
      (body.question !== undefined && (typeof body.question !== 'string' || !body.question.trim()))) {
    return res.status(400).json({ error: 'Submit an answer as a text string, with an optional question and revision.' });
  }
  const answer = body.answer;
  if (!answer.trim()) return res.status(400).json({ error: 'Enter an answer before requesting evaluation.' });
  if (answer.length > MAX_ANSWER_LENGTH) {
    return res.status(413).json({ error: `Answers must be ${MAX_ANSWER_LENGTH} characters or fewer.` });
  }

  try {
    const record = await findOwnedResume(req);
    if (!record) return res.status(404).json({ error: 'Resume not found.' });
    const categoryKey = `${req.user.id}:${req.params.id}:${category.id}`;
    if (activeCategoryGenerations.has(categoryKey)) {
      return res.status(409).json({ error: 'This category is being regenerated. Try again when it is ready.' });
    }
    const practiceCategory = record.practice?.categories?.[category.id];
    const questions = practiceCategory?.questions;
    if (!practiceCategory || practiceCategory.status !== 'ready' || !Array.isArray(questions) || questions.length !== 6) {
      return res.status(409).json({ error: 'Generate this category\'s questions before submitting an answer.' });
    }
    const question = questions[questionIndex];
    if (!question || typeof question.question !== 'string' || !question.question.trim()) {
      return res.status(404).json({ error: 'Question not found.' });
    }
    let revision = revisionOf(question);
    if ((body.revision !== undefined && body.revision !== revision) ||
        (body.question !== undefined && body.question !== question.question)) {
      return res.status(409).json({ errorCode: 'stale-answer', error: 'The question or answer was updated elsewhere. Reload the saved interview before evaluating.' });
    }
    const evaluationKey = `${categoryKey}:${questionIndex}`;
    if (activeAnswerEvaluations.has(evaluationKey)) {
      return res.status(409).json({ error: 'This answer is already being evaluated.' });
    }
    activeAnswerEvaluations.add(evaluationKey);
    const questionPath = `practice.categories.${category.id}.questions.${questionIndex}`;
    try {
      // Persist the current answer BEFORE calling an external model. Changing
      // the text invalidates the older score immediately, even if AI is down.
      const current = { ...question };
      if (answer !== (typeof current.answer === 'string' ? current.answer : '')) {
        const update = await Resume.updateOne({
          _id: req.params.id, userId: req.user.id, ...questionGuard(questionPath, current),
        }, { $set: {
          [`${questionPath}.answer`]: answer,
          [`${questionPath}.answerRevision`]: revision + 1,
          [`${questionPath}.evaluation`]: null,
        } });
        if (!update.matchedCount) return res.status(409).json({ errorCode: 'stale-answer', error: 'The answer changed in another tab. Reload the saved interview.' });
        revision += 1;
        current.answer = answer;
        current.answerRevision = revision;
      }
      let result;
      try {
        result = await answerEvaluationService.evaluateAnswer({
          question: question.question, answer,
          categoryLabel: category.label, categoryId: category.id,
          resumeContext: record.resumeContext,
        });
      } catch (err) {
        const safeCode = String(err?.code || 'EVALUATION_FAILED').replace(/[^A-Z0-9_-]/gi, '').slice(0, 60);
        console.error(`[resumeController.evaluateAnswer] category=${category.id} questionIndex=${questionIndex} code=${safeCode}`);
        const invalidModelResponse = safeCode.startsWith('EVALUATION_INVALID') || safeCode === 'EVALUATION_EMPTY_RESPONSE';
        const rateLimited = safeCode === 'GROQ_RATE_LIMITED';
        return res.status(invalidModelResponse ? 502 : rateLimited ? 429 : 503).json({
          errorCode: invalidModelResponse ? 'invalid-evaluation' : rateLimited ? 'ai-rate-limited' : 'evaluation-unavailable',
          answerSaved: true,
          revision,
          error: invalidModelResponse
            ? 'The AI response did not meet evidence and scoring validation. Your answer was saved; retry evaluation.'
            : rateLimited ? 'AI usage limit reached. Your answer was saved; retry after the quota resets.'
              : 'Answer saved, but AI evaluation is temporarily unavailable. Retry when the provider is available.',
        });
      }
      const evaluation = {
        score: result.score, relevance: result.relevance, evidence: result.evidence,
        feedback: result.feedback, strengths: result.strengths,
        improvements: result.improvements, model: result.model, evaluatedAt: new Date(),
      };
      // Do not attach a late evaluation to a newer draft from another tab.
      const update = await Resume.updateOne({
        _id: req.params.id, userId: req.user.id, ...questionGuard(questionPath, current),
      }, { $set: { [`${questionPath}.evaluation`]: evaluation } });
      if (!update.matchedCount) {
        return res.status(409).json({ errorCode: 'stale-answer', error: 'Your answer changed during evaluation. The old evaluation was discarded; reload the saved answer.' });
      }
      return res.json({ category: category.id, questionIndex, answer, revision, evaluation });
    } finally {
      activeAnswerEvaluations.delete(evaluationKey);
    }
  } catch {
    console.error('[resumeController.evaluateAnswer] Resume lookup or persistence failed.');
    return res.status(500).json({ error: 'Failed to save or evaluate the answer.' });
  }
}

module.exports = {
  validateResumeUpload,
  uploadResume,
  getResume,
  getContext,
  getPractice,
  listSessions,
  getSession,
  deleteSession,
  saveAnswerDraft,
  getQuestions,
  generateCategoryQuestions,
  evaluateAnswer,
};
