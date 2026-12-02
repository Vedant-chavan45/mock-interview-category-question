'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Resume = require('../src/models/Resume');
const controller = require('../src/controllers/resumeController');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/continue-interviews.css'), 'utf8');
const routes = fs.readFileSync(path.join(root, 'src/routes/resumeRoutes.js'), 'utf8');
const owner = '000000000000000000000001';
const foreign = '000000000000000000000002';
const id = '100000000000000000000001';
function res() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
function req(userId = owner, resumeId = id) {
  return { user: { id: userId }, params: { id: resumeId } };
}

test('server exposes an authenticated owner-scoped DELETE /api/resume/:id', async t => {
  assert.match(routes, /router\.delete\('\/:id', resumeController\.deleteSession\)/);
  const writes = t.mock.method(Resume, 'deleteOne', async filter => ({ deletedCount: filter.userId === owner ? 1 : 0 }));
  const success = res();
  await controller.deleteSession(req(), success);
  assert.equal(success.statusCode, 200);
  assert.deepEqual(success.body, { deleted: true, resumeId: id });
  assert.deepEqual(writes.mock.calls[0].arguments[0], { _id: id, userId: owner });
  const denied = res();
  await controller.deleteSession(req(foreign), denied);
  assert.equal(denied.statusCode, 404);
  assert.equal(writes.mock.calls[1].arguments[0].userId, foreign);
  assert.equal(writes.mock.calls[1].arguments[0]._id, id);
});

test('malformed IDs and identities never invoke database deletion', async t => {
  const writes = t.mock.method(Resume, 'deleteOne', async () => ({ deletedCount: 1 }));
  for (const [userId, resumeId, expected] of [
    [owner, 'wrong-id', 404], ['bad-user', id, 401], [owner, '__proto__', 404],
  ]) {
    const response = res();
    await controller.deleteSession(req(userId, resumeId), response);
    assert.equal(response.statusCode, expected);
  }
  assert.equal(writes.mock.callCount(), 0);
});

test('database failures return a safe error and do not claim success', async t => {
  t.mock.method(Resume, 'deleteOne', async () => { throw new Error('private database address'); });
  t.mock.method(console, 'error', () => {});
  const response = res();
  await controller.deleteSession(req(), response);
  assert.equal(response.statusCode, 500);
  assert.match(response.body.error, /could not delete/i);
  assert.doesNotMatch(JSON.stringify(response.body), /database address/i);
});

test('the interface keeps the compact table and adds an accessible confirmation dialog', () => {
  assert.match(html, /id="setupPanel"[\s\S]*?id="recentSessions"[\s\S]*?<dialog id="deleteSessionDialog"/);
  assert.match(html, /aria-labelledby="deleteSessionTitle" aria-describedby="deleteSessionDescription"/);
  for (const field of ['deleteSessionRole', 'deleteSessionFile', 'deleteSessionProgress', 'deleteSessionUpdated', 'cancelDeleteSession', 'confirmDeleteSession']) {
    assert.match(html, new RegExp(`id="${field}"`));
  }
  assert.match(html, /This action cannot be undone/);
  assert.match(js, /deleteAction\.append\(recentSessionTrashIcon\(\)\)/);
  assert.match(js, /actions\.append\(action, deleteAction\)/);
  assert.match(js, /deleteAction\.setAttribute\('aria-label',/);
  assert.match(css, /\.recent-session-actions \{ display: flex;/);
  assert.match(css, /\.interview-delete-dialog::backdrop/);
  assert.match(css, /@media \(max-width: 600px\)/);
  assert.doesNotMatch(js, /\.innerHTML\s*=/);
});

function dialogHarness({ fetchHandler, current = null } = {}) {
  const elements = new Map();
  let deleteRequests = [];
  let refreshed = 0;
  let resetCount = 0;
  let reloaded = false;
  class Element {
    constructor() { this.listeners = {}; this.hidden = false; this.disabled = false; this.textContent = ''; this.open = false; }
    addEventListener(event, fn) { this.listeners[event] = fn; }
    focus() { this.focused = true; }
    showModal() { this.open = true; }
    close() { this.open = false; this.listeners.close?.(); }
  }
  const $ = name => { if (!elements.has(name)) elements.set(name, new Element()); return elements.get(name); };
  const session = { resumeId: id, targetRole: 'Backend Engineer', fileName: 'Candidate Resume.pdf', progress: { answeredQuestions: 8, totalQuestions: 36 } };
  const state = { authenticated: true, leaving: false, uploadBusy: false, restoringSession: false, deletingSessionId: '', recentSessions: [session], current };
  const start = js.indexOf('  let pendingDeleteSession = null;');
  const end = js.indexOf('  function renderRecentSessions() {', start);
  assert.ok(start >= 0 && end > start);
  const snippet = js.slice(start, end) + '\nglobalThis.openSessionDeletionForTest = openSessionDeletion;';
  const context = {
    $, state, text: value => typeof value === 'string' ? value : '',
    draftManager: { reset: () => { resetCount++; } },
    voiceRecorder: { cancelAll() {} },
    invalidateRequests: () => {},
    renderRecentSessions: () => { refreshed++; },
    loadRecentSessions: () => {},
    unauthorized: response => response.status === 401,
    headers: () => ({ Authorization: 'Bearer placeholder' }),
    status: (name, message) => { $(name).textContent = message; },
    fetch: async (...args) => { deleteRequests.push(args); return (fetchHandler || (async () => ({ ok: true, json: async () => ({ deleted: true, resumeId: id }) })))(...args); },
    window: { location: { reload: () => { reloaded = true; } } },
  };
  vm.runInNewContext(snippet, context, { filename: 'session-deletion-ui.js' });
  return { elements, $, state, session, open: context.openSessionDeletionForTest,
    requests: () => deleteRequests, refreshed: () => refreshed, resetCount: () => resetCount, reloaded: () => reloaded };
}

test('Cancel opens and closes without any deletion request, with real session details', () => {
  const browser = dialogHarness();
  browser.open(browser.session);
  assert.equal(browser.$('deleteSessionDialog').open, true);
  assert.equal(browser.$('deleteSessionRole').textContent, 'Backend Engineer');
  assert.equal(browser.$('deleteSessionFile').textContent, 'Candidate Resume.pdf');
  assert.equal(browser.$('deleteSessionProgress').textContent, '8 of 36 questions answered');
  assert.equal(browser.$('cancelDeleteSession').focused, true);
  browser.$('cancelDeleteSession').listeners.click();
  assert.equal(browser.$('deleteSessionDialog').open, false);
  assert.equal(browser.requests().length, 0);
});

test('Delete sends a single authenticated DELETE and removes the row only after success', async () => {
  let finish;
  const browser = dialogHarness({ fetchHandler: () => new Promise(resolve => { finish = resolve; }) });
  browser.open(browser.session);
  const promise = browser.$('confirmDeleteSession').listeners.click();
  assert.equal(browser.requests().length, 1);
  assert.equal(browser.requests()[0][0], `/api/resume/${id}`);
  assert.equal(browser.requests()[0][1].method, 'DELETE');
  assert.ok(browser.requests()[0][1].headers.Authorization);
  assert.equal(browser.state.recentSessions.length, 1, 'Do not remove before server confirmation');
  assert.equal(browser.$('confirmDeleteSession').disabled, true);
  finish({ ok: true, json: async () => ({ deleted: true, resumeId: id }) });
  await promise;
  assert.equal(browser.state.recentSessions.length, 0);
  assert.equal(browser.$('deleteSessionDialog').open, false);
  assert.match(browser.$('sessionDeleteFeedback').textContent, /Deleted interview/);
  assert.ok(browser.refreshed() > 0);
});

test('Failed DELETE preserves session and allows user to retry', async () => {
  const browser = dialogHarness({ fetchHandler: async () => ({ ok: false, status: 500, json: async () => ({ error: 'Deletion unavailable' }) }) });
  browser.open(browser.session);
  await browser.$('confirmDeleteSession').listeners.click();
  assert.equal(browser.state.recentSessions.length, 1);
  assert.equal(browser.$('deleteSessionDialog').open, true);
  assert.equal(browser.$('deleteSessionError').hidden, false);
  assert.equal(browser.$('deleteSessionError').textContent, 'Deletion unavailable');
  assert.equal(browser.$('confirmDeleteSession').disabled, false);
});

test('Deleting the currently loaded interview clears drafts and reloads workspace', async () => {
  const browser = dialogHarness({ current: { id } });
  browser.open(browser.session);
  await browser.$('confirmDeleteSession').listeners.click();
  assert.equal(browser.resetCount(), 1);
  assert.equal(browser.reloaded(), true);
});
