'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../public/js/answerDraftPersistence');
const context = { resumeId: 'resume', categoryId: 'technical_concepts', index: 0, question: 'What is REST?', answer: '', revision: 0 };

test('debounced drafts are saved with revisions and never lose an edit typed during an in-flight save', async () => {
  const writes = [];
  const statuses = [];
  let complete;
  const manager = create({ delayMs: 1000, onStatus: (_, state) => statuses.push(state.status),
    save: async payload => {
      writes.push(payload);
      if (writes.length === 1) return new Promise(resolve => { complete = resolve; });
      return { answer: payload.answer, revision: payload.revision + 1 };
    },
  });
  manager.hydrate('technical_concepts:0', context);
  manager.edit('technical_concepts:0', 'First answer');
  const pending = manager.flush('technical_concepts:0');
  await new Promise(resolve => setImmediate(resolve));
  manager.edit('technical_concepts:0', 'First answer, updated midflight');
  complete({ answer: 'First answer', revision: 1 });
  assert.equal(await pending, true);
  assert.equal(manager.state('technical_concepts:0').saved, 'First answer, updated midflight');
  assert.equal(manager.state('technical_concepts:0').revision, 2);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].revision, 1);
  assert.equal(statuses.at(-1), 'saved');
  manager.reset();
});

test('a failed save leaves the draft in place for manual retry without marking it saved', async () => {
  let call = 0;
  const manager = create({ delayMs: 1000, save: async payload => {
    if (++call === 1) throw new Error('Network interrupted');
    return { answer: payload.answer, revision: payload.revision + 1 };
  } });
  manager.hydrate('technical_concepts:0', context);
  manager.edit('technical_concepts:0', 'Retryable answer');
  assert.equal(await manager.flush('technical_concepts:0'), false);
  assert.equal(manager.state('technical_concepts:0').status, 'error');
  assert.equal(manager.state('technical_concepts:0').value, 'Retryable answer');
  assert.equal(await manager.flush('technical_concepts:0'), true);
  assert.equal(manager.state('technical_concepts:0').revision, 1);
  manager.reset();
});

test('regenerating one category drops only its queued drafts, not work in another category', async () => {
  const writes = [];
  const manager = create({ delayMs: 1000, save: async payload => {
    writes.push(payload);
    return { answer: payload.answer, revision: payload.revision + 1 };
  } });
  manager.hydrate('technical_concepts:0', context);
  manager.hydrate('project_deep_dive:0', { ...context, categoryId: 'project_deep_dive' });
  manager.edit('technical_concepts:0', 'A');
  manager.edit('project_deep_dive:0', 'B');
  manager.forgetCategory('technical_concepts');
  assert.equal(manager.state('technical_concepts:0'), undefined);
  assert.equal(await manager.flushAll(), true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].answer, 'B');
  manager.reset();
});
