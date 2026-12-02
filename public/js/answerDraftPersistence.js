/* Answer persistence coordinator. No answer text is stored in browser storage.
 * A versioned save queue protects against stale writes from other tabs and
 * keystrokes made while an earlier network request is still in flight.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.InterviewAnswerDrafts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function create({ save, onStatus = () => {}, onPersisted = () => {}, delayMs = 750 } = {}) {
    if (typeof save !== 'function') throw new TypeError('Draft save function is required.');
    const entries = new Map();
    const wait = (entry, ms = delayMs) => {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => { entry.timer = null; void flush(entry.key); }, ms);
    };
    const report = (entry, state, error = '') => {
      entry.status = state;
      entry.error = error;
      onStatus(entry.key, { status: state, error });
    };
    function hydrate(key, values) {
      const previous = entries.get(key);
      if (previous && previous.resumeId === values.resumeId && previous.question === values.question) return;
      if (previous?.timer) clearTimeout(previous.timer);
      if (previous) previous.active = false;
      const entry = {
        key, resumeId: values.resumeId, categoryId: values.categoryId, index: values.index,
        question: values.question, value: String(values.answer || ''), saved: String(values.answer || ''),
        revision: Number.isSafeInteger(values.revision) && values.revision >= 0 ? values.revision : 0,
        status: 'saved', error: '', active: true, timer: null, flight: null,
      };
      entries.set(key, entry);
      return entry;
    }
    function edit(key, value) {
      const entry = entries.get(key);
      if (!entry || !entry.active) return;
      entry.value = String(value);
      if (entry.value === entry.saved && !entry.flight) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        report(entry, 'saved');
        return;
      }
      report(entry, 'pending');
      wait(entry);
    }
    async function flush(key) {
      const entry = entries.get(key);
      if (!entry || !entry.active) return true;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
      // One in-flight write per question. A later edit is saved only AFTER
      // receiving the server's new revision from the earlier request.
      if (entry.flight) {
        const ok = await entry.flight;
        if (!ok || !entry.active) return false;
        return flush(key);
      }
      if (entry.value === entry.saved) {
        report(entry, 'saved');
        return true;
      }
      const submitted = entry.value;
      const previousRevision = entry.revision;
      report(entry, 'saving');
      entry.flight = (async () => {
        try {
          const response = await save({
            key, resumeId: entry.resumeId, categoryId: entry.categoryId, index: entry.index,
            question: entry.question, answer: submitted, revision: previousRevision,
          });
          if (!entry.active || entries.get(key) !== entry) return false;
          if (response?.answer !== submitted || !Number.isSafeInteger(response.revision) ||
              response.revision <= previousRevision) {
            throw new Error('The server did not confirm the latest draft. Retry saving.');
          }
          entry.saved = response.answer;
          entry.revision = response.revision;
          onPersisted(key, response);
          if (entry.value === entry.saved) report(entry, 'saved');
          else report(entry, 'pending');
          return true;
        } catch (error) {
          if (entry.active) report(entry, 'error', error?.message || 'Could not save draft.');
          return false;
        } finally {
          if (entry.active && entry.value !== entry.saved && entry.status !== 'error') wait(entry, 0);
        }
      })();
      const ok = await entry.flight;
      entry.flight = null;
      return ok && (entry.value === entry.saved ? true : flush(key));
    }
    function state(key) {
      const entry = entries.get(key);
      return entry && { value: entry.value, saved: entry.saved, revision: entry.revision, status: entry.status, error: entry.error };
    }
    function acceptEvaluation(key, value) {
      const entry = entries.get(key);
      if (!entry || !entry.active || entry.value !== value.answer ||
          !Number.isSafeInteger(value.revision) || value.revision < entry.revision) return false;
      entry.revision = value.revision;
      entry.saved = value.answer;
      report(entry, 'saved');
      return true;
    }
    async function flushAll(categoryId = null) {
      const keys = [...entries.values()]
        .filter(entry => entry.active && (categoryId === null || entry.categoryId === categoryId))
        .map(entry => entry.key);
      const results = await Promise.all(keys.map(flush));
      return results.every(Boolean);
    }
    function pending() {
      return [...entries.values()].filter(entry => entry.active && entry.value !== entry.saved).map(entry => ({
        key: entry.key, resumeId: entry.resumeId, categoryId: entry.categoryId,
        index: entry.index, question: entry.question,
        answer: entry.value, revision: entry.revision,
      }));
    }
    function forgetCategory(categoryId) {
      for (const [key, entry] of entries) {
        if (entry.categoryId !== categoryId) continue;
        if (entry.timer) clearTimeout(entry.timer);
        entry.active = false;
        entries.delete(key);
      }
    }
    function reset() {
      for (const entry of entries.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.active = false;
      }
      entries.clear();
    }
    return { hydrate, edit, flush, flushAll, state, acceptEvaluation, pending, forgetCategory, reset };
  }
  return { create };
});
