'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/continue-interviews.css'), 'utf8');
const controller = fs.readFileSync(path.join(root, 'src/controllers/resumeController.js'), 'utf8');
const { summarizeSessionProgress } = require('../src/services/sessionProgress');

test('saved interview table occurs directly after original setup card, never above workflow', () => {
  const setupStart = html.indexOf('id="setupPanel"');
  const history = html.indexOf('id="recentSessions"');
  const placeholder = html.indexOf('id="workspacePlaceholder"');
  assert.ok(setupStart > 0 && history > setupStart && placeholder > history);
  assert.doesNotMatch(html, /YOUR SAVED WORK/);
  assert.equal((html.match(/id="recentSessions"/g) || []).length, 1);
  assert.match(html, /<link rel="stylesheet" href="\/css\/continue-interviews\.css"/);
  assert.doesNotMatch(html, /workspaceGuide|workspace-hero|workspaceCore|startNewInterview/);
});

test('saved sessions retain resume restoration and compact view-all control', () => {
  assert.match(js, /function renderRecentSessions\(/);
  assert.match(js, /function recentSessionIcon\(/);
  assert.match(js, /async function restoreSession\(resumeId\)/);
  assert.match(js, /state\.sessionsExpanded/);
  assert.match(js, /\$\('showAllSessions'\)\.addEventListener/);
  assert.match(js, /progress\.totalQuestions/);
  assert.match(css, /grid-template-columns: 40px minmax\(0, 1fr\)/);
  assert.match(css, /@media \(max-width: 600px\)/);
  assert.match(css, /data-ri-step="3"/);
});

test('session progress counts only persisted work without returning answer text', () => {
  assert.match(controller, /progress: summarizeSessionProgress\(row\.practice\)/);
  assert.match(controller, /\.select\('file\.originalName resumeContext\.targetRole resumeContext\.requiredSkillset practice\.categories createdAt updatedAt'\)/);
  const first = summarizeSessionProgress({categories: {technical_concepts:{questions:[
    {question:'Explain a transaction',answer:'Use atomicity',evaluation:{score:8}},
    {question:'What is a race condition?',answer:'',evaluation:null},
    {question:'Explain a deadlock',answer:'Wait-for cycle',evaluation:null},
  ]}}});
  assert.deepEqual(first,{preparedQuestions:3,answeredQuestions:2,evaluatedQuestions:1,totalQuestions:36});
  const empty = summarizeSessionProgress({categories:{}});
  assert.deepEqual(empty,{preparedQuestions:0,answeredQuestions:0,evaluatedQuestions:0,totalQuestions:36});
  assert.equal(JSON.stringify(first).includes('atomicity'),false);
});
