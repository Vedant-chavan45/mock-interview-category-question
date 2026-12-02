'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const script = fs.readFileSync(path.join(__dirname, '../public/js/voiceDictation.js'), 'utf8');

const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };

function browser({ provider, microphone } = {}) {
  let time = 10_000;
  const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
  const stream = { getTracks: () => tracks };
  class Element {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.events = {};
      this.attributes = {};
      this.isConnected = true;
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.textContent = '';
      this.classList = { toggle: () => {}, add: () => {} };
    }
    append(...children) { this.children.push(...children); }
    after(item) { this.sibling = item; }
    addEventListener(name, callback) { this.events[name] = callback; }
    setAttribute(name, value) { this.attributes[name] = value; }
    click() { assert.ok(this.events.click, `${this.tagName} has click handler`); return this.events.click(); }
  }
  class Recorder {
    static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
    constructor(_stream, config) {
      this.mimeType = config.mimeType;
      this.state = 'inactive';
      this.events = {};
    }
    addEventListener(name, cb) { this.events[name] = cb; }
    start() { this.state = 'recording'; }
    pause() { this.state = 'paused'; }
    resume() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        const bytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(1500)]);
        this.events.dataavailable({ data: new Blob([bytes], { type: 'audio/webm' }) });
        this.events.stop();
      });
    }
  }
  const fakeDate = class extends Date { static now() { return time; } };
  const window = { isSecureContext: true };
  const context = {
    window, document: { createElement: tag => new Element(tag), head: new Element('head') },
    navigator: { mediaDevices: { getUserMedia: microphone || (async () => stream) } },
    MediaRecorder: Recorder,
    Blob, Buffer, FormData, AbortController, Date: fakeDate, setInterval: () => 10, clearInterval() {},
    setTimeout: () => 11, clearTimeout() {},
    fetch: provider || (async () => ({ status: 200, ok: true, json: async () => ({ text: 'I designed a REST API.' }) })),
  };
  vm.runInNewContext(script, context, { filename: 'voiceDictation.js' });
  const controller = window.InterviewVoiceDictation.create();
  const transcripts = [];
  const textbox = new Element('textarea');
  const attach = (key = 'technical_concepts:0') => {
    const text = new Element('textarea');
    controller.attach({ key, textarea: text, getAuthHeaders: () => ({ Authorization: 'Bearer TOKEN' }),
      canStart: () => true, onUnauthorized: () => {}, onTranscript: value => { transcripts.push({ key, value }); return true; }, terms: ['REST API'] });
    return { root: text.sibling, record: text.sibling.children[0].children[0],
      pause: text.sibling.children[0].children[1], discard: text.sibling.children[0].children[2],
      language: text.sibling.children[0].children[3], status: text.sibling.children[1] };
  };
  return { controller, attach, transcripts, stream, tracks, tick: ms => { time += ms; } };
}

test('record, pause, resume, stop, transcribe into correct answer, release mic', async () => {
  const app = browser();
  const ui = app.attach();
  assert.match(ui.record.textContent, /Record answer/);
  ui.record.click(); await flush();
  assert.equal(app.controller.getBusy(), true);
  assert.match(ui.status.textContent, /Recording/);
  app.tick(1000);
  ui.pause.click();
  assert.match(ui.status.textContent, /Paused/);
  app.tick(800);
  ui.pause.click();
  app.tick(1200);
  ui.record.click(); await flush();
  assert.equal(app.controller.getBusy(), false);
  assert.equal(app.tracks[0].stopped, true);
  assert.deepEqual(app.transcripts, [{ key: 'technical_concepts:0', value: 'I designed a REST API.' }]);
  assert.match(ui.status.textContent, /Transcript inserted/);
});

test('a provider failure can retry the same audio without reopening microphone', async () => {
  let calls = 0;
  const app = browser({ provider: async () => {
    calls++;
    return calls === 1
      ? { status: 429, ok: false, json: async () => ({ error: 'Speech quota reached.', retryAfterSeconds: 20 }) }
      : { status: 200, ok: true, json: async () => ({ text: 'Second attempt.' }) };
  } });
  const ui = app.attach();
  ui.record.click(); await flush(); app.tick(2000);
  ui.record.click(); await flush();
  assert.match(ui.record.textContent, /Retry transcription/);
  assert.match(ui.status.textContent, /20 seconds/);
  assert.equal(app.tracks[0].stopped, true);
  ui.record.click(); await flush();
  assert.equal(calls, 2);
  assert.equal(app.controller.getBusy(), false);
  assert.equal(app.transcripts[0].value, 'Second attempt.');
});

test('changing questions stops the active mic but keeps transcription attached to original key', async () => {
  const app = browser();
  const ui1 = app.attach('domain_fundamentals:0');
  ui1.record.click(); await flush(); app.tick(1800);
  app.controller.stopOnNavigation();
  const ui2 = app.attach('domain_fundamentals:1');
  await flush();
  assert.equal(app.tracks[0].stopped, true);
  assert.deepEqual(app.transcripts, [{ key: 'domain_fundamentals:0', value: 'I designed a REST API.' }]);
  assert.match(ui2.record.textContent, /Record answer/);
});

test('discarding while microphone permission is pending closes late-arriving stream', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const app = browser({ microphone: () => pending });
  const ui = app.attach();
  ui.record.click(); await flush();
  assert.match(ui.status.textContent, /Waiting for microphone/);
  ui.discard.click();
  assert.equal(app.controller.getBusy(), false);
  release(app.stream); await flush();
  assert.equal(app.tracks[0].stopped, true);
});
