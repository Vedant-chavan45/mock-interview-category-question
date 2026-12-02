/**
 * resumeRoutes.js
 * -----------------------------------------------------------------------
 * Module 4 — Resume Processing & Resume Intelligence
 * Owner: Siddhant Raikar
 *
 * Route table matches the LLD slide exactly:
 *   POST /api/resume/upload
 *   GET  /api/resume/:id
 *   GET  /api/resume/:id/context    (extra — needed by the Interview module)
 *   GET  /api/resume/:id/questions  (demo-only — see questionGeneratorService.js)
 * -----------------------------------------------------------------------
 */

const express = require('express');
const multer = require('multer');
const resumeController = require('../controllers/resumeController');
const { MAX_FILE_SIZE_BYTES } = require('../services/pdfService');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES, files: 1, fields: 4, parts: 5, fieldSize: 8192 },
});

const router = express.Router();

router.post('/validate', upload.single('resume'), resumeController.validateResumeUpload);
router.post('/upload', upload.single('resume'), resumeController.uploadResume);
router.get('/', resumeController.listSessions);
router.get('/:id', resumeController.getResume);
router.delete('/:id', resumeController.deleteSession);
router.get('/:id/session', resumeController.getSession);
router.get('/:id/context', resumeController.getContext);
router.get('/:id/practice', resumeController.getPractice);
router.get('/:id/questions', resumeController.getQuestions);
router.post('/:id/questions/:category', resumeController.generateCategoryQuestions);
router.put('/:id/questions/:category/:questionIndex/answer', resumeController.saveAnswerDraft);
router.post('/:id/questions/:category/:questionIndex/evaluate', resumeController.evaluateAnswer);

module.exports = router;
