(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const MAX_FILE_SIZE = 5 * 1024 * 1024;
  const state = { token: '', authenticated: false, leaving: false, file: null, current: null,
    uploadBusy: false, categoryBusy: '', categoryWorkflowEntered: false, selectedCategory: '',
    categoryQuestions: Object.create(null), questionPositions: Object.create(null), categoryErrors: Object.create(null), categoryInsufficient: Object.create(null),
    answerDrafts: Object.create(null), answerBusy: Object.create(null), answerErrors: Object.create(null),
    sessionsLoading: false, restoringSession: false, deletingSessionId: '', recentSessions: [], sessionsExpanded: false,
    practiceLoading: false, practiceLoadError: '', practiceLoadedFor: '',
    requiredSkillset: [], fileVerified: false, fileChecking: false, fileValidationId: 0,
    uploadId: 0, questionId: 0, authId: 0 };
  let authRequest, uploadRequest, questionRequest, fileValidationRequest;
  const answerRequests = new Map();
  // Load the optional dictation UI independently of the interview workflow.
  let voiceRecorder = null;
  const voiceReady = new Promise(resolve => {
    const script = document.createElement('script');
    script.src = '/js/voiceDictation.js';
    script.onload = () => {
      voiceRecorder = window.InterviewVoiceDictation?.create?.() || null;
      resolve(voiceRecorder);
    };
    script.onerror = () => resolve(null);
    document.head.append(script);
  });
  const questionCategories = [
    { id: 'domain_fundamentals', label: 'Role & Domain Fundamentals', description: 'Explore core principles and trade-offs that shape the target role and its technical domain.' },
    { id: 'technical_concepts', label: 'Technical Skills & Concepts', description: 'Assess practical understanding of the required skills and technologies for the target role.' },
    { id: 'project_deep_dive', label: 'Project Deep Dive', description: 'Probe real project decisions, individual contributions, constraints and verification.' },
    { id: 'professional_experience', label: 'Professional Experience', description: 'Discuss responsibilities, delivery, challenges and outcomes from the resume.' },
    { id: 'applied_scenarios', label: 'Applied Technical Scenarios', description: 'Work through realistic hypothetical problems relevant to the target role and required skills.' },
    { id: 'behavioral_collaboration', label: 'Behavioral & Collaboration', description: 'Explore communication, collaboration, feedback, ownership and learning.' },
  ];
  const ROLE_OPTIONS = [
    'Backend Developer',
    'Full Stack Developer',
    'Frontend Developer',
    'QA Engineer / Software Tester',
    'C++ / Systems / Embedded Engineer',
    'AI / ML Engineer',
    'Data Analyst / Data Engineer / SQL Developer',
    'Software Engineer (General)',
    'Software Engineer Intern',
    'Other (type a custom job title)',
  ];
  const SKILL_OPTIONS = {
    backend: [
      'Node.js', 'Express.js', 'REST APIs', 'API Design', 'SQL', 'MySQL', 'PostgreSQL',
      'MongoDB', 'Database Design', 'Authentication & Authorization', 'API Security',
      'Debugging', 'Performance Optimization', 'Automated Testing', 'Git',
    ],
    fullstack: [
      'HTML', 'CSS', 'JavaScript', 'TypeScript', 'React', 'Node.js', 'Express.js',
      'REST APIs', 'SQL', 'MySQL', 'MongoDB', 'Authentication', 'API Integration',
      'Responsive Design', 'Testing', 'Git',
    ],
    frontend: [
      'HTML', 'CSS', 'JavaScript', 'TypeScript', 'React', 'Responsive Design',
      'Accessibility', 'State Management', 'API Integration', 'Browser Debugging',
      'Frontend Performance', 'Cross-browser Testing',
    ],
    qa: [
      'Manual Testing', 'Test Case Design', 'Test Planning', 'Bug Reporting',
      'Regression Testing', 'API Testing', 'SQL', 'Postman', 'Selenium',
      'Playwright', 'Automation Testing', 'Agile', 'Test Data Design',
    ],
    systems: [
      'C++', 'Object-Oriented Programming', 'Data Structures & Algorithms',
      'Memory Management', 'Operating Systems', 'Concurrency', 'Linux',
      'Pointers', 'STL', 'Debugging', 'Performance Optimization',
    ],
    'ai-ml': [
      'Python', 'Machine Learning Fundamentals', 'Data Preprocessing', 'Pandas',
      'NumPy', 'Model Evaluation', 'Scikit-learn', 'TensorFlow', 'PyTorch',
      'Feature Engineering', 'Model Deployment',
    ],
    data: [
      'SQL', 'Advanced Excel', 'Python', 'Pandas', 'Data Cleaning', 'ETL',
      'Data Quality', 'Data Modeling', 'Database Design', 'Power BI', 'Tableau',
      'Data Visualization',
    ],
    generic: [
      'Problem Solving', 'Object-Oriented Programming', 'Data Structures & Algorithms',
      'DBMS', 'SQL', 'Debugging', 'Software Testing', 'REST API Fundamentals',
      'Git', 'Communication',
    ],
  };
  const tabs = ['tabOverview', 'tabDetails', 'tabRequirements'].map($);
  const panels = ['overviewPanel', 'detailsPanel', 'requirementsPanel'].map($);
  const text = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  const strings = value => Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim()) : [];
  const records = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];
  const answerKey = (categoryId, index) => `${categoryId}:${index}`;
  const categoryHasActiveAnswerEvaluations = categoryId => Object.keys(state.answerBusy).some(key => key.startsWith(`${categoryId}:`) && state.answerBusy[key]);

  // Untrusted resume/model data is rendered exclusively as text nodes.
  function node(tag, content = '', className = '') {
    const el = document.createElement(tag); el.textContent = text(content);
    if (className) el.className = className;
    return el;
  }
  function status(id, message = '', kind = '') {
    const el = $(id);
    el.textContent = message;
    el.className = 'status' + ({ error: ' status-error', success: ' status-success', warning: ' status-warning' }[kind] || '');
  }
  function focusSection(el) {
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function headers() { return { Authorization: `Bearer ${state.token}` }; }
  function invalidateRequests() {
    state.authId++; state.uploadId++; state.questionId++;
    authRequest?.abort(); uploadRequest?.abort(); questionRequest?.abort();
    state.fileValidationId++; fileValidationRequest?.abort();
    for (const request of answerRequests.values()) request.abort();
    answerRequests.clear();
    voiceRecorder?.cancelAll();
  }
  function leave(message) {
    draftManager.reset();
    state.leaving = true; state.authenticated = false; invalidateRequests();
    $('workspace').hidden = true; $('userGreeting').textContent = ''; $('themeToggle').hidden = true;
    try {
      localStorage.removeItem('resumeAppToken'); localStorage.removeItem('resumeAppUser');
      window.location.replace('/login.html');
    } catch {
      $('accessPanel').hidden = false; $('retryAccess').hidden = true;
      $('accessStatus').textContent = message || 'Browser storage could not be cleared. Close this page and clear browser data for this site to finish signing out.';
    }
  }
  function unauthorized(res) {
    if (res.status !== 401) return false;
    leave('Your sign-in expired. Clear browser data for this site and sign in again if storage is unavailable.');
    return true;
  }

  // Versioned server autosave: no answer text goes into localStorage.
  const draftManager = window.InterviewAnswerDrafts.create({
    delayMs: 750,
    save: async ({ resumeId, categoryId, index, answer, question, revision }) => {
      const response = await fetch(`/api/resume/${encodeURIComponent(resumeId)}/questions/${encodeURIComponent(categoryId)}/${index}/answer`, {
        method: 'PUT', headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer, question, revision }),
      });
      if (unauthorized(response)) throw new Error('Your session expired. Sign in again.');
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(text(data.error) || 'Could not save answer. Retry saving.');
      return data;
    },
    onStatus: (key, { status: saveState, error }) => {
      const el = $(`draft-status-${key}`);
      if (el) {
        el.textContent = saveState === 'saved' ? 'Saved to your interview' :
          saveState === 'saving' ? 'Saving answer…' :
            saveState === 'pending' ? 'Unsaved changes' : `Not saved: ${error}`;
        el.dataset.saveState = saveState;
      }
      const retry = $(`draft-retry-${key}`);
      if (retry) retry.hidden = saveState !== 'error';
    },
    onPersisted: (key, data) => {
      const colon = key.lastIndexOf(':');
      const categoryId = key.slice(0, colon);
      const index = Number(key.slice(colon + 1));
      const question = state.categoryQuestions[categoryId]?.questions?.[index];
      if (!question) return;
      question.answer = data.answer;
      question.answerRevision = data.revision;
      question.evaluation = data.evaluation || null;
    },
  });

  function flushVisibleDraft() {
    if (!state.selectedCategory) return;
    const index = state.questionPositions[state.selectedCategory] || 0;
    void draftManager.flush(answerKey(state.selectedCategory, index));
  }

  // A page may be closed before the debounce timer fires. Keepalive sends are
  // best-effort only; the explicit Saved indicator is authoritative.
  function savePendingOnExit() {
    for (const draft of draftManager.pending()) {
      try {
        void fetch(`/api/resume/${encodeURIComponent(draft.resumeId)}/questions/${encodeURIComponent(draft.categoryId)}/${draft.index}/answer`, {
          method: 'PUT', headers: { ...headers(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ answer: draft.answer, question: draft.question, revision: draft.revision }),
          keepalive: true,
        });
      } catch { /* Page is already unloading; next normal save gives reliable feedback. */ }
    }
  }
  async function verifyAccess() {
    if (state.leaving) return;
    const id = ++state.authId;
    authRequest?.abort(); authRequest = new AbortController();
    $('retryAccess').hidden = true; $('accessPanel').hidden = false;
    $('accessStatus').textContent = 'Verifying your sign-in...';
    try {
      state.token = localStorage.getItem('resumeAppToken') || '';
      if (!state.token) { leave(); return; }
      const res = await fetch('/api/auth/me', { headers: headers(), signal: authRequest.signal });
      if (id !== state.authId || state.leaving) return;
      if (unauthorized(res)) return;
      if (!res.ok) throw new Error('verification');
      const data = await res.json();
      if (id !== state.authId || state.leaving) return;
      if (!data.user || typeof data.user.id !== 'string') throw new Error('verification');
      localStorage.setItem('resumeAppUser', JSON.stringify(data.user));
      $('userGreeting').textContent = text(data.user.name) || text(data.user.email) || 'Signed in';
      state.authenticated = true;
      $('accessPanel').hidden = true; $('workspace').hidden = false; $('themeToggle').hidden = false;
      syncControls();
      void loadRecentSessions();
    } catch (err) {
      if (id !== state.authId || state.leaving || err.name === 'AbortError') return;
      $('accessStatus').textContent = 'We could not verify your sign-in. Check your connection and browser storage settings, then retry. You have not been signed out.';
      $('retryAccess').hidden = false;
    }
  }
  $('retryAccess').addEventListener('click', verifyAccess);
  $('logoutBtn').addEventListener('click', async () => {
    if (await draftManager.flushAll() || window.confirm('Some answer changes could not be saved. Log out anyway?')) leave();
  });

  function syncControls() {
    const targetRoleReady = Boolean($('targetRole')?.value.trim());
    const skillsReady = state.requiredSkillset.length > 0;
    $('setupFields').disabled = state.uploadBusy || !state.authenticated;
    $('submitBtn').disabled = !state.file || !state.fileVerified || state.fileChecking || !targetRoleReady || !skillsReady || state.uploadBusy || !state.authenticated;
    $('submitBtn').textContent = state.uploadBusy ? 'Analyzing resume...' : state.fileChecking ? 'Checking PDF...' : 'Analyze resume';
    $('setupForm').setAttribute('aria-busy', String(state.uploadBusy));
    $('processing').hidden = !state.uploadBusy;
    $('main').classList.toggle('is-uploading', state.uploadBusy);
    $('main').classList.toggle('has-analysis', Boolean(state.current));
    $('editSetup').disabled = state.uploadBusy;
    $('prepareQuestions').disabled = !state.current || state.uploadBusy || !state.authenticated;
    $('stepAnalysis').disabled = !state.current;
    $('stepQuestions').disabled = !state.current || !state.authenticated || state.uploadBusy;
    $('questionsStepHelp').hidden = Boolean(state.current);
    $('questionsStepHelp').textContent = state.current ? '' : 'Locked: analyze a resume first';
    if (state.current) $('stepQuestions').removeAttribute('aria-describedby');
    else $('stepQuestions').setAttribute('aria-describedby', 'questionsStepHelp');
    $('questionsStepState').textContent = state.current ? 'Choose a category' : 'Prepare from your results';
    renderCategoryInterface();
  }
  function setStep(index) {
    if (index !== 2) flushVisibleDraft();
    if (index !== 2) voiceRecorder?.stopOnNavigation();
    $('main').dataset.riStep = String(index + 1);
    ['stepResume', 'stepAnalysis', 'stepQuestions'].forEach((id, i) => {
      if (i === index) $(id).setAttribute('aria-current', 'step'); else $(id).removeAttribute('aria-current');
    });
    const inQuestions = index === 2;
    $('resumeWorkspaceSummary').hidden = inQuestions;
    $('tabs').hidden = inQuestions;
    $('questionsStatus').hidden = inQuestions;
    $('overviewPanel').hidden = inQuestions || $('tabOverview').getAttribute('aria-selected') !== 'true';
    $('detailsPanel').hidden = inQuestions || $('tabDetails').getAttribute('aria-selected') !== 'true';
    $('requirementsPanel').hidden = inQuestions || $('tabRequirements').getAttribute('aria-selected') !== 'true';
    $('questionsPanel').hidden = !inQuestions;
  }
  function selectCategory(categoryId, restoreFocus = false) {
    if (!questionCategories.some((category) => category.id === categoryId)) return;
    if (state.selectedCategory && state.selectedCategory !== categoryId) flushVisibleDraft();
    if (state.selectedCategory !== categoryId) voiceRecorder?.stopOnNavigation();
    state.selectedCategory = categoryId;
    renderCategoryInterface();
    if (restoreFocus) $(`select-category-${categoryId}`).focus();
  }
  function isAIResult(record) {
    return Boolean(record && /^(?:ollama|groq)-[a-z0-9][a-z0-9._:/-]*$/i.test(record.source || '') &&
      record.model && (record.source === `ollama-${record.model}` || record.source === `groq-${record.model}`) && record.status === 'ready' &&
      Array.isArray(record.questions) && record.questions.length === 6);
  }
  function renderEvaluation(parent, evaluation) {
    if (!evaluation || typeof evaluation !== 'object') return;
    const panel = node('section', '', 'answer-evaluation');
    const header = node('div', '', 'evaluation-heading');
    header.append(node('strong', 'AI evaluation', 'evaluation-title'));
    header.append(node('span', `${text(evaluation.score)}/10`, 'evaluation-score'));
    panel.append(header);
    panel.append(node('p', evaluation.feedback, 'evaluation-feedback'));
    for (const [title, values, className] of [
      ['What you did well', evaluation.strengths, 'evaluation-strengths'],
      ['What to improve', evaluation.improvements, 'evaluation-improvements'],
    ]) {
      const items = strings(values);
      if (!items.length) continue;
      const group = node('div', '', className);
      group.append(node('h5', title));
      const list = node('ul');
      items.forEach(value => list.append(node('li', value)));
      group.append(list); panel.append(group);
    }
    if (text(evaluation.model)) panel.append(node('p', `Evaluated by ${text(evaluation.model)}`, 'evaluation-model'));
    parent.append(panel);
  }

  function renderQuestionPractice(item, question, index, categoryId) {
    const key = answerKey(categoryId, index);
    draftManager.hydrate(key, { resumeId: state.current?.id, categoryId, index, question: question.question,
      answer: question.answer, revision: question.answerRevision });
    const fieldId = `answer-${categoryId}-${index}`;
    const busy = Boolean(state.answerBusy[key] || answerRequests.has(key));
    const answer = Object.hasOwn(state.answerDrafts, key)
      ? state.answerDrafts[key] : text(question.answer);
    const draftState = draftManager.state(key);

    item.append(node('span', `QUESTION ${String(index + 1).padStart(2, '0')}`, 'question-kicker'));
    const questionBody = node('p', question.question, 'question-body');
    questionBody.id = `question-title-${categoryId}-${index}`;
    questionBody.tabIndex = -1;
    item.append(questionBody);
    const meta = node('div', '', 'question-meta');
    if (text(question.type)) meta.append(node('span', question.type, 'badge'));
    if (text(question.basedOn)) meta.append(node('p', `Focus · ${text(question.basedOn)}`));
    item.append(meta);

    const answerPanel = node('section', '', 'answer-panel');
    const answerLabel = node('label', 'Your answer', 'answer-label');
    answerLabel.htmlFor = fieldId;
    answerPanel.append(answerLabel);
    const textarea = document.createElement('textarea');
    textarea.id = fieldId;
    textarea.name = fieldId;
    textarea.rows = 4;
    textarea.maxLength = 8000;
    textarea.placeholder = 'Type your answer here. Explain your approach, reasoning and any relevant example…';
    textarea.value = answer;
    textarea.disabled = busy || !state.authenticated;
    textarea.setAttribute('aria-describedby', `${fieldId}-hint ${fieldId}-count`);
    textarea.addEventListener('input', () => {
      state.answerDrafts[key] = textarea.value;
      draftManager.edit(key, textarea.value);
      count.textContent = `${textarea.value.length.toLocaleString()} / 8,000 characters`;
      if (textarea.value !== text(question.answer)) {
        answerPanel.querySelector('.answer-evaluation')?.remove();
        button.textContent = 'Evaluate answer';
        button.setAttribute('aria-label', 'Evaluate answer');
      }
    });
    textarea.addEventListener('blur', () => { void draftManager.flush(key); });
    answerPanel.append(textarea);
    // The script may load after the first render; attach only to the currently
    // displayed textarea, never a detached question or a stale upload.
    void voiceReady.then(voice => {
      if (!voice || !textarea.isConnected || state.leaving) return;
      const initialResumeId = state.current?.id;
      voice.attach({
        key, textarea,
        getAuthHeaders: headers,
        onUnauthorized: unauthorized,
        canStart: () => state.authenticated && !state.leaving && !state.uploadBusy && !state.answerBusy[key],
        terms: state.current?.snapshot?.requiredSkillset || [],
        onTranscript: transcript => {
          if (state.leaving || initialResumeId !== state.current?.id ||
              state.categoryQuestions[categoryId]?.questions?.[index]?.question !== question.question) return false;
          const existing = Object.hasOwn(state.answerDrafts, key) ? state.answerDrafts[key] : text(question.answer);
          const combined = [existing.trim(), transcript.trim()].filter(Boolean).join('\n\n');
          if (combined.length > 8000) return false;
          state.answerDrafts[key] = combined;
          const currentField = $(fieldId);
          if (currentField) {
            currentField.value = combined;
            currentField.dispatchEvent(new Event('input', { bubbles: true }));
          }
          return true;
        },
      });
    });

    const hint = node('p', 'Your answer is evaluated individually. You can edit it and request a new evaluation later.', 'helper');
    hint.id = `${fieldId}-hint`;
    const controls = node('div', '', 'answer-controls');
    const count = node('span', `${answer.length.toLocaleString()} / 8,000 characters`, 'answer-character-count');
    count.id = `${fieldId}-count`;
    const button = node('button', busy ? 'Evaluating with AI…' : question.evaluation ? 'Re-evaluate answer' : 'Evaluate answer', 'btn btn-primary answer-evaluate-button');
    button.type = 'button';
    button.disabled = busy || !state.authenticated;
    button.setAttribute('aria-busy', String(busy));
    button.setAttribute('aria-label', busy ? 'Evaluation in progress. Please wait.' :
      (question.evaluation ? 'Re-evaluate answer' : 'Evaluate answer'));
    if (busy) button.classList.add('is-evaluating');
    button.addEventListener('click', () => evaluateAnswer(categoryId, index));
    controls.append(count, button);
    answerPanel.append(hint, controls);
    const saveInfo = node('p', '', 'answer-save-status');
    saveInfo.id = `draft-status-${key}`;
    saveInfo.setAttribute('role', 'status');
    saveInfo.setAttribute('aria-live', 'polite');
    saveInfo.dataset.saveState = draftState?.status || 'saved';
    saveInfo.textContent = draftState?.status === 'error' ? `Not saved: ${draftState.error}` :
      draftState?.status === 'pending' ? 'Unsaved changes' :
        draftState?.status === 'saving' ? 'Saving answer…' : 'Saved to your interview';
    const retry = node('button', 'Retry save', 'btn btn-quiet answer-save-retry');
    retry.type = 'button'; retry.id = `draft-retry-${key}`; retry.hidden = draftState?.status !== 'error';
    retry.addEventListener('click', () => { void draftManager.flush(key); });
    answerPanel.append(saveInfo, retry);

    const errorText = state.answerErrors[key];
    const error = node('p', errorText || '', 'answer-error');
    error.hidden = !errorText;
    error.setAttribute('role', 'alert');
    answerPanel.append(error);
    if (busy) answerPanel.append(node('p', 'AI is reviewing your answer against the question and interview criteria. This may take a little while.', 'answer-progress'));
    renderEvaluation(answerPanel, answer === text(question.answer) ? question.evaluation : null);
    item.append(answerPanel);
  }

  // A question's position belongs to its category, not to its DOM element.
  // Rendering is deliberately single-question so that answers/evaluations are
  // not lost when users move between questions or switch categories.
  function currentQuestionIndex(categoryId, questionCount) {
    const saved = state.questionPositions[categoryId];
    return Number.isInteger(saved) && saved >= 0 && saved < questionCount ? saved : 0;
  }

  function showQuestion(categoryId, index) {
    flushVisibleDraft();
    const record = state.categoryQuestions[categoryId];
    if (!isAIResult(record) || !Number.isInteger(index) || index < 0 || index >= record.questions.length) return;
    if (state.questionPositions[categoryId] !== index) voiceRecorder?.stopOnNavigation();
    state.questionPositions[categoryId] = index;
    renderCategoryInterface();
    // Explicit navigation moves focus with the displayed question. Merely
    // receiving an evaluation result does not steal keyboard focus.
    const displayed = $(`question-title-${categoryId}-${index}`);
    if (displayed) {
      displayed.focus({ preventScroll: true });
      displayed.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }

  function questionProgressState(categoryId, question, index) {
    const key = answerKey(categoryId, index);
    const value = Object.hasOwn(state.answerDrafts, key) ? state.answerDrafts[key] : question.answer;
    if (value === text(question.answer) && question.evaluation && Number.isFinite(question.evaluation.score)) return 'evaluated';
    return text(value).trim() ? 'answered' : 'not answered';
  }

  function renderQuestionNavigation(container, categoryId, questions, index, isBottom = false) {
    container.replaceChildren();
    const count = questions.length;
    const progress = questions.filter((question, position) =>
      questionProgressState(categoryId, question, position) !== 'not answered').length;

    if (isBottom) {
      // Keep movement in one consistent place; the top area is reserved for progress and jump links.
      const previous = node('button', '←  Previous', 'question-page-button');
      previous.type = 'button';
      previous.disabled = index === 0;
      previous.setAttribute('aria-label', 'Previous question');
      previous.addEventListener('click', () => showQuestion(categoryId, index - 1));

      const position = node('span', `${index + 1} / ${count}`, 'question-page-count');
      position.setAttribute('aria-label', `Question ${index + 1} of ${count}`);

      const next = node('button', 'Next  →', 'question-page-button question-page-next');
      next.type = 'button';
      next.disabled = index === count - 1;
      next.setAttribute('aria-label', 'Next question');
      next.addEventListener('click', () => showQuestion(categoryId, index + 1));
      container.append(previous, position, next);
      return;
    }

    const overview = node('div', '', 'question-navigation-overview');
    const heading = node('div', '', 'question-navigation-heading');
    const eyebrow = node('span', 'INTERVIEW PROGRESS', 'question-navigation-eyebrow');
    const title = node('strong', `Question ${index + 1} of ${count}`, 'question-navigation-title');
    heading.append(eyebrow, title);
    const saved = node('span', `${progress} of ${count} answered`, 'question-navigation-saved');
    overview.append(heading, saved);

    const progressTrack = node('div', '', 'question-navigation-track');
    progressTrack.setAttribute('role', 'progressbar');
    progressTrack.setAttribute('aria-label', 'Current question in this set');
    progressTrack.setAttribute('aria-valuemin', '0');
    progressTrack.setAttribute('aria-valuemax', String(count));
    progressTrack.setAttribute('aria-valuenow', String(index + 1));
    const progressFill = node('div', '', 'question-navigation-track-fill');
    progressFill.style.width = `${(index + 1) / count * 100}%`;
    progressTrack.append(progressFill);

    const jumpRow = node('div', '', 'question-jump-row');
    const jumpLabel = node('span', 'Go to question', 'question-jump-label');
    const jump = node('div', '', 'question-page-numbers');
    jump.setAttribute('role', 'group');
    jump.setAttribute('aria-label', 'Jump to a question');
    questions.forEach((question, position) => {
      const status = questionProgressState(categoryId, question, position);
      const control = node('button', String(position + 1), 'question-number-button' +
        (position === index ? ' is-current' : '') +
        (status === 'evaluated' ? ' is-evaluated' : status === 'answered' ? ' is-answered' : ''));
      control.type = 'button';
      control.setAttribute('aria-label', `Question ${position + 1}, ${status}`);
      control.setAttribute('title', `Question ${position + 1} — ${status}`);
      if (position === index) control.setAttribute('aria-current', 'step');
      control.addEventListener('click', () => showQuestion(categoryId, position));
      jump.append(control);
    });
    jumpRow.append(jumpLabel, jump);
    container.append(overview, progressTrack, jumpRow);
  }

  function renderCategoryInterface() {
    const checklist = $('categoryChecklist');
    if (!checklist) return;
    const snapshot = state.current?.snapshot;
    $('questionContext').textContent = [
      snapshot?.targetRole,
      snapshot?.requiredSkillset?.length && `Required skills: ${snapshot.requiredSkillset.join(', ')}`,
    ].filter(Boolean).join(' · ') || 'Your current resume and interview context';
    checklist.replaceChildren();
    let preparedCount = 0;
    for (const [index, category] of questionCategories.entries()) {
      const record = state.categoryQuestions[category.id];
      const ready = isAIResult(record);
      if (ready) preparedCount += 1;
      const isSelected = state.selectedCategory === category.id;
      const isBusy = state.categoryBusy === category.id;
      const row = node('li', '', 'category-checklist-item' + (ready ? ' is-ready' : '') + (isSelected ? ' is-selected' : ''));
      const select = node('button', '', 'category-select');
      select.type = 'button'; select.id = `select-category-${category.id}`;
      select.setAttribute('aria-current', String(isSelected));
      select.dataset.ready = String(ready);
      const indicator = node('span', ready ? '✓' : String(index + 1), 'category-indicator');
      indicator.setAttribute('aria-hidden', 'true');
      const copy = node('span', '', 'category-copy');
      copy.append(node('span', category.label, 'category-name'));
      const evaluatedCount = ready ? record.questions.filter((question) => question.evaluation && Number.isFinite(question.evaluation.score)).length : 0;
      const readyLabel = ready ? evaluatedCount ? `${evaluatedCount}/6 evaluated` : 'Questions ready' : '';
      const rowStatus = node('span', isBusy && !ready ? 'Generating…' : readyLabel || (state.categoryInsufficient[category.id] ? 'Insufficient evidence' : state.categoryErrors[category.id] ? 'Generation failed' : 'Not started'), 'category-checklist-status' + (ready ? ' is-ready' : '') + ((state.categoryErrors[category.id] || state.categoryInsufficient[category.id]) && !ready ? ' is-error' : ''));
      copy.append(rowStatus);
      if (isBusy && ready) copy.append(node('span', 'Regenerating… Existing set available', 'category-substatus'));
      else if (state.categoryErrors[category.id] && ready) copy.append(node('span', 'Regeneration failed; existing set kept', 'category-substatus is-error'));
      select.append(indicator, copy);
      select.addEventListener('click', () => selectCategory(category.id, true));
      row.append(select);
      checklist.append(row);
    }
    const progressLabel = `${preparedCount} of ${questionCategories.length} categories prepared`;
    $('preparedCount').textContent = progressLabel;
    $('preparedProgress').setAttribute('aria-valuenow', String(preparedCount));
    $('preparedProgress').setAttribute('aria-valuetext', progressLabel);
    $('preparedProgressFill').style.width = `${preparedCount / questionCategories.length * 100}%`;

    const selected = questionCategories.find((category) => category.id === state.selectedCategory);
    const record = selected && state.categoryQuestions[selected.id];
    const selectedBusy = Boolean(selected && state.categoryBusy === selected.id);
    const anotherCategoryBusy = Boolean(state.categoryBusy && selected && state.categoryBusy !== selected.id);
    const hasQuestions = isAIResult(record);
    $('selectedCategoryTitle').textContent = selected?.label || 'Select a question category';
    $('selectedCategoryDescription').textContent = selected?.description || 'Choose a category to view its workspace.';
    const questionList = $('categoryQuestionList');
    // Navigation is created dynamically so existing index.html remains unchanged.
    let questionNavTop = $('questionNavigationTop');
    let questionNavBottom = $('questionNavigationBottom');
    if (!questionNavTop) {
      questionNavTop = node('nav', '', 'question-pagination question-pagination-top');
      questionNavTop.id = 'questionNavigationTop';
      questionNavTop.setAttribute('aria-label', 'Question navigation and quick jump');
      questionList.before(questionNavTop);
    }
    if (!questionNavBottom) {
      questionNavBottom = node('nav', '', 'question-pagination question-pagination-bottom');
      questionNavBottom.id = 'questionNavigationBottom';
      questionNavBottom.setAttribute('aria-label', 'Previous and next question');
      questionList.after(questionNavBottom);
    }
    questionList.replaceChildren();
    questionNavTop.replaceChildren();
    questionNavBottom.replaceChildren();
    questionNavTop.hidden = true;
    questionNavBottom.hidden = true;
    $('categorySource').replaceChildren();
    $('selectedCategoryStatus').replaceChildren();
    $('selectedCategoryStatus').className = 'category-workspace-status';
    $('selectedCategoryError').hidden = true;
    $('selectedCategoryError').textContent = '';
    const selectedAnswerBusy = Boolean(selected && categoryHasActiveAnswerEvaluations(selected.id));
    $('generateCategoryButton').disabled = !selected || !state.current || selectedBusy || Boolean(state.categoryBusy) || selectedAnswerBusy || state.practiceLoading || state.uploadBusy || !state.authenticated || Boolean(state.categoryInsufficient[selected?.id]);
    $('generateCategorySpinner').hidden = !selectedBusy;
    $('generateCategoryLabel').textContent = selectedBusy ? 'Generating…' : selectedAnswerBusy ? 'Evaluating answer…' : state.practiceLoading ? 'Loading saved work…' : anotherCategoryBusy ? 'Generation in progress' : state.categoryInsufficient[selected?.id] ? 'Insufficient resume evidence' : state.categoryErrors[selected?.id] ? 'Retry generation' : hasQuestions ? 'Regenerate Questions' : 'Generate 6 Questions';
    $('categoryActionDescription').textContent = selectedBusy
      ? 'Generating questions for this category only…'
      : selectedAnswerBusy ? 'An answer in this category is being evaluated. You can keep editing other answers after it completes.'
      : state.practiceLoading ? 'Restoring saved question sets, answers and evaluations…'
      : anotherCategoryBusy ? `Generating ${questionCategories.find((category) => category.id === state.categoryBusy)?.label || 'another category'} questions. You can continue reviewing this category.`
      : state.categoryInsufficient[selected?.id] ? 'This category needs documented project, skill, or experience evidence in the resume.'
        : state.categoryErrors[selected?.id] ? `No new question set was accepted. ${hasQuestions ? 'Your current questions remain available.' : 'Retry when ready.'}`
          : hasQuestions ? 'Generate a fresh set only when you choose. Your current questions remain until a replacement succeeds.'
          : 'Generate six questions for this category only. Your other category sets will stay available.';
    if (!selected) {
      $('selectedCategoryStatus').textContent = 'Choose a category to view or generate its questions.';
      return;
    }
    if (selectedBusy) {
      $('selectedCategoryStatus').classList.add('is-loading');
      const spinner = node('span', '', 'spinner'); spinner.setAttribute('aria-hidden', 'true');
      $('selectedCategoryStatus').append(spinner, node('span', hasQuestions ? 'Regenerating questions… Your current set remains available.' : 'Generating questions…'));
    } else if (anotherCategoryBusy) {
      const spinner = node('span', '', 'spinner'); spinner.setAttribute('aria-hidden', 'true');
      const busyName = questionCategories.find((category) => category.id === state.categoryBusy)?.label || 'another category';
      $('selectedCategoryStatus').classList.add(hasQuestions ? 'is-ready' : 'is-loading');
      $('selectedCategoryStatus').append(
        ...(hasQuestions ? [node('span', 'Questions ready.')] : []),
        spinner,
        node('span', `Generating questions for ${busyName}.`),
      );
    } else if (hasQuestions) {
      $('selectedCategoryStatus').classList.add('is-ready');
      $('selectedCategoryStatus').textContent = 'Questions ready';
    } else if (state.categoryInsufficient[selected.id]) {
      $('selectedCategoryStatus').classList.add('is-error');
      $('selectedCategoryStatus').textContent = 'Insufficient resume evidence';
    } else if (state.categoryErrors[selected.id]) {
      $('selectedCategoryStatus').classList.add('is-error');
      $('selectedCategoryStatus').textContent = 'Generation failed';
    } else if (state.practiceLoading) {
      $('selectedCategoryStatus').classList.add('is-loading');
      $('selectedCategoryStatus').textContent = 'Restoring saved practice data…';
    } else {
      $('selectedCategoryStatus').textContent = 'Not started';
    }
    if (state.practiceLoadError) {
      $('selectedCategoryError').textContent = state.practiceLoadError;
      $('selectedCategoryError').hidden = false;
    }
    if (state.categoryErrors[selected.id] || state.categoryInsufficient[selected.id]) {
      const retainedSetMessage = hasQuestions ? ' Your previous question set is still available.' : '';
      $('selectedCategoryError').textContent = `${state.categoryInsufficient[selected.id] || state.categoryErrors[selected.id]}${retainedSetMessage}`;
      $('selectedCategoryError').hidden = false;
    }
    if (hasQuestions) {
      source($('categorySource'), record.source);
      if (text(record.model)) {
        $('categorySource').append(node('p', `Model: ${record.model}`, 'helper'));
      }
      if (Number.isSafeInteger(record.generationNumber) && record.generationNumber > 0) {
        $('categorySource').append(node('p', `Question set ${record.generationNumber}`, 'helper'));
      }
      if (selected.id === 'technical_concepts' && Array.isArray(state.current?.snapshot?.requiredSkillset)) {
        const selectedSkills = state.current.snapshot.requiredSkillset;
        const assessed = Array.isArray(record.skillsCovered) ? record.skillsCovered :
          selectedSkills.filter((skill) => record.questions.some((question) =>
            text(question.question).toLowerCase().includes(skill.toLowerCase())));
        if (selectedSkills.length) {
          $('categorySource').append(node('p', `Required skills in this set: ${assessed.length ? assessed.join(', ') : 'none detected'}`, 'helper'));
          const remaining = selectedSkills.filter((skill) => !assessed.some((item) => item.toLowerCase() === skill.toLowerCase()));
          if (remaining.length) $('categorySource').append(node('p', `Not in this set (prioritized on regeneration): ${remaining.join(', ')}`, 'helper'));
        }
      }
      const questionIndex = currentQuestionIndex(selected.id, record.questions.length);
      const question = record.questions[questionIndex];
      const item = node('li', '', 'question-practice-item');
      item.value = questionIndex + 1;
      renderQuestionPractice(item, question, questionIndex, selected.id);
      questionList.append(item);
      renderQuestionNavigation(questionNavTop, selected.id, record.questions, questionIndex);
      renderQuestionNavigation(questionNavBottom, selected.id, record.questions, questionIndex, true);
      questionNavTop.hidden = false;
      questionNavBottom.hidden = false;
    }
  }
  async function generateCategory(categoryId) {
    if (!state.current || state.categoryBusy || state.uploadBusy || !state.authenticated || state.leaving || categoryHasActiveAnswerEvaluations(categoryId)) return;
    // A stale dictation result must never be inserted into a regenerated question.
    if (voiceRecorder?.getBusy()) {
      $('selectedCategoryError').textContent = 'Finish or discard the active voice recording/transcription before regenerating questions.';
      $('selectedCategoryError').hidden = false;
      return;
    }
    const category = questionCategories.find((item) => item.id === categoryId);
    if (!category) return;
    if (!await draftManager.flushAll(categoryId)) {
      state.categoryErrors[categoryId] = 'An answer could not be saved. Retry the save before regenerating questions.';
      renderCategoryInterface();
      return;
    }
    const existingQuestions = state.categoryQuestions[categoryId]?.questions || [];
    const hasSubmittedWork = existingQuestions.some((question) => text(question.answer).trim() || question.evaluation);
    if (hasSubmittedWork && !window.confirm('Generating a new question set will replace the answers and evaluations for this category. Continue?')) return;
    selectCategory(categoryId);
    const resumeId = state.current.id;
    const uploadId = state.uploadId;
    const requestId = ++state.questionId;
    questionRequest?.abort(); questionRequest = new AbortController();
    const isCurrent = () => requestId === state.questionId && uploadId === state.uploadId && resumeId === state.current?.id && !state.leaving;
    state.categoryBusy = categoryId; delete state.categoryErrors[categoryId];
    syncControls();
    try {
      const response = await fetch(`/api/resume/${encodeURIComponent(resumeId)}/questions/${encodeURIComponent(categoryId)}`, {
        method: 'POST', headers: { ...headers(), ...(state.categoryQuestions[categoryId] ? { 'X-Regenerate': 'true' } : {}) }, signal: questionRequest.signal,
      });
      if (!isCurrent()) return;
      if (unauthorized(response)) return;
      const data = await response.json().catch(() => ({}));
      if (!isCurrent()) return;
      if (response.status === 422 && data.errorCode === 'insufficient-evidence') {
        state.categoryInsufficient[categoryId] = data.error || 'This resume does not contain enough documented evidence for this category.';
        delete state.categoryErrors[categoryId];
        return;
      }
      if (!response.ok || data.category !== categoryId || data.status !== 'ready' || !Array.isArray(data.questions) ||
          data.questions.length !== 6 || (data.source !== `ollama-${data.model}` && data.source !== `groq-${data.model}`) || !data.model) {
        throw new Error(typeof data.error === 'string' ? data.error : 'No usable questions were returned. Please retry.');
      }
      state.categoryQuestions[categoryId] = { questions: data.questions, source: data.source, model: data.model,
        metrics: data.metrics, status: data.status, skillsCovered: data.skillsCovered, generationNumber: data.generationNumber };
      draftManager.forgetCategory(categoryId);
      // A successfully regenerated set starts at question one. Failed
      // regeneration keeps both the existing set and its current position.
      state.questionPositions[categoryId] = 0;
      for (let index = 0; index < 6; index += 1) {
        const key = answerKey(categoryId, index);
        delete state.answerDrafts[key]; delete state.answerErrors[key]; delete state.answerBusy[key];
      }
      delete state.categoryInsufficient[categoryId];
    } catch (error) {
      if (!isCurrent() || error.name === 'AbortError') return;
      state.categoryErrors[categoryId] = error.message || 'Unable to generate questions. Please retry.';
    } finally {
      if (isCurrent()) { state.categoryBusy = ''; syncControls(); }
    }
  }
  async function evaluateAnswer(categoryId, questionIndex) {
    const record = state.categoryQuestions[categoryId];
    const question = record?.questions?.[questionIndex];
    if (!state.current || !isAIResult(record) || !question || state.uploadBusy || !state.authenticated || state.leaving) return;
    const key = answerKey(categoryId, questionIndex);
    if (state.answerBusy[key] || answerRequests.has(key)) return;
    if (voiceRecorder?.getActiveKey() === key) {
      state.answerErrors[key] = 'Stop the recording and finish transcription before evaluating this answer.';
      renderCategoryInterface();
      return;
    }
    const answer = Object.hasOwn(state.answerDrafts, key) ? state.answerDrafts[key] : text(question.answer);
    if (!answer.trim()) {
      state.answerErrors[key] = 'Enter your answer before requesting an evaluation.';
      renderCategoryInterface();
      $(`answer-${categoryId}-${questionIndex}`).focus();
      return;
    }
    if (answer.length > 8000) {
      state.answerErrors[key] = 'Your answer must be 8,000 characters or fewer.';
      renderCategoryInterface();
      return;
    }

    const resumeId = state.current.id;
    const uploadId = state.uploadId;
    const controller = new AbortController();
    answerRequests.set(key, controller);
    state.answerBusy[key] = true;
    delete state.answerErrors[key];
    renderCategoryInterface();

    const isCurrent = () => uploadId === state.uploadId && resumeId === state.current?.id && !state.leaving &&
      state.categoryQuestions[categoryId]?.questions?.[questionIndex]?.question === question.question;
    try {
      if (!await draftManager.flush(key)) throw new Error('Your answer was not saved. Retry saving before evaluation.');
      const synced = draftManager.state(key);
      if (!synced || synced.value !== answer) throw new Error('The answer changed while preparing evaluation. Please try again.');
      const response = await fetch(`/api/resume/${encodeURIComponent(resumeId)}/questions/${encodeURIComponent(categoryId)}/${questionIndex}/evaluate`, {
        method: 'POST',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer, revision: synced.revision, question: question.question }),
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      if (unauthorized(response)) return;
      const data = await response.json().catch(() => ({}));
      if (!isCurrent()) return;
      if (!response.ok || data.category !== categoryId || data.questionIndex !== questionIndex ||
          !data.evaluation || !Number.isFinite(data.evaluation.score)) {
        throw new Error(typeof data.error === 'string' ? data.error : 'Unable to evaluate this answer. Please retry.');
      }
      question.answer = data.answer;
      question.answerRevision = data.revision;
      question.evaluation = data.evaluation;
      draftManager.acceptEvaluation(key, data);
      state.answerDrafts[key] = data.answer;
      delete state.answerErrors[key];
    } catch (error) {
      if (!isCurrent() || error.name === 'AbortError') return;
      state.answerErrors[key] = error.message || 'Unable to evaluate this answer. Please retry.';
    } finally {
      const ownsRequestSlot = answerRequests.get(key) === controller;
      if (ownsRequestSlot) answerRequests.delete(key);
      if (ownsRequestSlot && uploadId === state.uploadId && resumeId === state.current?.id) {
        delete state.answerBusy[key];
        if (isCurrent()) renderCategoryInterface();
      }
    }
  }

  async function loadPractice() {
    if (!state.current || state.practiceLoading || state.practiceLoadedFor === state.current.id) return;
    const resumeId = state.current.id;
    const uploadId = state.uploadId;
    state.practiceLoading = true;
    state.practiceLoadError = '';
    renderCategoryInterface();
    try {
      const response = await fetch(`/api/resume/${encodeURIComponent(resumeId)}/practice`, { headers: headers() });
      if (uploadId !== state.uploadId || resumeId !== state.current?.id || state.leaving) return;
      if (unauthorized(response)) return;
      const data = await response.json().catch(() => ({}));
      if (uploadId !== state.uploadId || resumeId !== state.current?.id || state.leaving) return;
      if (!response.ok || !data.categories || typeof data.categories !== 'object') {
        throw new Error(typeof data.error === 'string' ? data.error : 'Could not restore saved answers and evaluations.');
      }
      for (const [categoryId, categoryRecord] of Object.entries(data.categories)) {
        if (questionCategories.some((category) => category.id === categoryId) && isAIResult(categoryRecord)) {
          state.categoryQuestions[categoryId] = categoryRecord;
          for (let index = 0; index < 6; index += 1) {
            const key = answerKey(categoryId, index);
            if (typeof categoryRecord.questions[index]?.answer === 'string') state.answerDrafts[key] = categoryRecord.questions[index].answer;
          }
        }
      }
      state.practiceLoadedFor = resumeId;
    } catch (error) {
      if (uploadId === state.uploadId && resumeId === state.current?.id) {
        state.practiceLoadError = error.message || 'Could not restore saved practice data.';
      }
    } finally {
      if (uploadId === state.uploadId && resumeId === state.current?.id && !state.leaving) {
        state.practiceLoading = false;
        renderCategoryInterface();
      }
    }
  }

  function recentSessionIcon() {
    // SVG paths are static; untrusted session data is inserted with textContent.
    const icon = node('span', '', 'recent-session-icon');
    icon.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M6 3.5h8l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1ZM14 3.5V8h4M8.5 12h7M8.5 15.5h7');
    svg.append(path); icon.append(svg);
    return icon;
  }

  function recentSessionTrashIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13M10 11v5M14 11v5');
    svg.append(path);
    return svg;
  }

  let pendingDeleteSession = null;
  function openSessionDeletion(session) {
    if (!state.authenticated || state.leaving || state.uploadBusy || state.restoringSession || state.deletingSessionId) return;
    pendingDeleteSession = session;
    $('deleteSessionRole').textContent = text(session.targetRole) || 'Interview session';
    $('deleteSessionFile').textContent = text(session.fileName) || 'Resume';
    const progress = session.progress;
    $('deleteSessionProgress').textContent = progress && Number.isInteger(progress.answeredQuestions)
      ? `${progress.answeredQuestions} of ${Number.isInteger(progress.totalQuestions) ? progress.totalQuestions : 36} questions answered`
      : 'No saved answers';
    $('deleteSessionUpdated').textContent = session.updatedAt && !Number.isNaN(Date.parse(session.updatedAt))
      ? new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(session.updatedAt))
      : 'Not available';
    $('deleteSessionError').hidden = true;
    $('deleteSessionError').textContent = '';
    $('deleteSessionDialog').showModal();
    $('cancelDeleteSession').focus();
  }

  function closeSessionDeletion() {
    if (state.deletingSessionId) return;
    $('deleteSessionDialog').close();
  }

  $('cancelDeleteSession').addEventListener('click', closeSessionDeletion);
  $('deleteSessionDialog').addEventListener('cancel', event => {
    if (state.deletingSessionId) event.preventDefault();
  });
  $('deleteSessionDialog').addEventListener('close', () => { pendingDeleteSession = null; });

  $('confirmDeleteSession').addEventListener('click', async () => {
    const session = pendingDeleteSession;
    if (!session || !state.authenticated || state.leaving || state.deletingSessionId) return;
    const resumeId = text(session.resumeId);
    if (!/^[a-f0-9]{24}$/i.test(resumeId)) return;
    state.deletingSessionId = resumeId;
    $('confirmDeleteSession').disabled = true;
    $('cancelDeleteSession').disabled = true;
    $('confirmDeleteSession').textContent = 'Deleting…';
    $('deleteSessionError').hidden = true;
    try {
      const response = await fetch(`/api/resume/${encodeURIComponent(resumeId)}`, {
        method: 'DELETE', headers: headers(),
      });
      if (unauthorized(response)) return;
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.deleted !== true || result.resumeId !== resumeId) {
        throw new Error(text(result.error) || 'Could not delete this interview. Please try again.');
      }
      $('deleteSessionDialog').close();
      pendingDeleteSession = null;
      if (state.current?.id === resumeId) {
        // The deleted session may still be open in a different workflow step.
        // Reset pending saves before navigation so pagehide cannot recreate them.
        draftManager.reset();
        voiceRecorder?.cancelAll();
        invalidateRequests();
        window.location.reload();
        return;
      }
      state.recentSessions = state.recentSessions.filter(item => item.resumeId !== resumeId);
      renderRecentSessions();
      const feedback = $('sessionDeleteFeedback');
      feedback.hidden = false;
      status('sessionDeleteFeedback', `Deleted interview for ${text(session.targetRole) || 'your role'} (${text(session.fileName) || 'resume'}).`, 'success');
      // Refill the visible list if more than twelve sessions exist.
      void loadRecentSessions();
    } catch (error) {
      $('deleteSessionError').hidden = false;
      $('deleteSessionError').textContent = error.message || 'Could not delete this interview. Please try again.';
    } finally {
      state.deletingSessionId = '';
      $('confirmDeleteSession').disabled = false;
      $('cancelDeleteSession').disabled = false;
      $('confirmDeleteSession').textContent = 'Delete interview';
      renderRecentSessions();
    }
  });

  function renderRecentSessions() {
    const sessions = state.recentSessions;
    const box = $('recentSessions');
    const list = $('recentSessionsList');
    const toggle = $('showAllSessions');
    list.replaceChildren();
    box.hidden = sessions.length === 0;
    $('recentSessionsCount').textContent = `${sessions.length} recent session${sessions.length === 1 ? '' : 's'}`;
    toggle.hidden = sessions.length <= 3;
    toggle.textContent = state.sessionsExpanded ? 'Show fewer' : `View all (${sessions.length})`;
    toggle.setAttribute('aria-expanded', String(state.sessionsExpanded));

    for (const session of (state.sessionsExpanded ? sessions : sessions.slice(0, 3))) {
      if (!/^[a-f0-9]{24}$/i.test(text(session.resumeId))) continue;
      const row = node('li', '', 'recent-session-row');
      const details = node('div', '', 'recent-session-info');
      details.append(node('strong', text(session.targetRole) || 'Interview session', 'recent-session-role'));
      details.append(node('span', text(session.fileName) || 'Resume', 'recent-session-file'));
      const when = session.updatedAt && !Number.isNaN(Date.parse(session.updatedAt))
        ? new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(session.updatedAt)) : '';
      if (when) details.append(node('small', `Updated ${when}`, 'recent-session-date'));

      const progressGroup = node('div', '', 'recent-session-progress-group');
      const progress = session.progress;
      if (progress && Number.isInteger(progress.answeredQuestions) && Number.isInteger(progress.totalQuestions) && progress.totalQuestions > 0) {
        const answered = Math.max(0, Math.min(progress.totalQuestions, progress.answeredQuestions));
        const prepared = Number.isInteger(progress.preparedQuestions) ? Math.max(0, progress.preparedQuestions) : 0;
        const complete = answered >= progress.totalQuestions;
        const statusLabel = complete ? 'All answered' : prepared ? 'In progress' : 'Not started';
        const progressTop = node('div', '', 'recent-session-progress-top');
        const badge = node('span', statusLabel, 'recent-session-badge');
        if (complete) badge.dataset.status = 'complete';
        progressTop.append(badge, node('span', `${answered}/${progress.totalQuestions} answered`, 'recent-session-progress-count'));
        const bar = node('div', '', 'recent-session-progress');
        bar.setAttribute('role', 'progressbar');
        bar.setAttribute('aria-label', 'Questions answered');
        bar.setAttribute('aria-valuemin', '0');
        bar.setAttribute('aria-valuemax', String(progress.totalQuestions));
        bar.setAttribute('aria-valuenow', String(answered));
        bar.setAttribute('aria-valuetext', `${answered} of ${progress.totalQuestions} questions answered`);
        const fill = node('div', '', 'recent-session-progress-fill');
        fill.style.width = `${answered / progress.totalQuestions * 100}%`;
        bar.append(fill);
        progressGroup.append(progressTop, bar);
      } else {
        progressGroup.append(node('span', 'Saved interview', 'recent-session-badge'));
      }
      const action = node('button', 'Continue', 'btn btn-secondary recent-session-open');
      action.type = 'button';
      action.disabled = state.restoringSession || state.uploadBusy || Boolean(state.deletingSessionId);
      action.setAttribute('aria-label', `Continue ${text(session.targetRole) || 'interview'} from ${text(session.fileName) || 'resume'}`);
      action.addEventListener('click', () => { void restoreSession(session.resumeId); });
      const deleteAction = node('button', '', 'btn recent-session-delete');
      deleteAction.type = 'button';
      deleteAction.title = 'Delete interview';
      deleteAction.disabled = state.restoringSession || state.uploadBusy || Boolean(state.deletingSessionId);
      deleteAction.setAttribute('aria-label', `Delete ${text(session.targetRole) || 'interview'} from ${text(session.fileName) || 'resume'}`);
      deleteAction.append(recentSessionTrashIcon());
      deleteAction.addEventListener('click', () => openSessionDeletion(session));
      const actions = node('div', '', 'recent-session-actions');
      actions.append(action, deleteAction);
      row.append(recentSessionIcon(), details, progressGroup, actions);
      list.append(row);
    }
  }

  async function loadRecentSessions() {
    if (!state.authenticated || state.leaving || state.sessionsLoading) return;
    state.sessionsLoading = true;
    try {
      const response = await fetch('/api/resume', { headers: headers() });
      if (unauthorized(response)) return;
      if (!response.ok) throw new Error('Could not load saved interview sessions.');
      const data = await response.json();
      state.recentSessions = (Array.isArray(data.sessions) ? data.sessions : [])
        .filter(session => /^[a-f0-9]{24}$/i.test(text(session?.resumeId))).slice(0, 12);
      renderRecentSessions();
    } catch {
      // Keep previously loaded sessions available after a transient failure.
      if (!state.recentSessions.length) {
        $('recentSessions').hidden = true;
      }
    } finally {
      state.sessionsLoading = false;
    }
  }

  async function restoreSession(resumeId) {
    if (state.restoringSession || state.uploadBusy || state.leaving || !state.authenticated) return;
    if (!await draftManager.flushAll()) {
      status('sessionStatus', 'Unsaved answers could not be stored. Retry saving before switching interviews.', 'error');
      return;
    }
    state.restoringSession = true;
    status('sessionStatus', 'Restoring your saved interview…');
    document.querySelectorAll('.recent-session-open').forEach(button => { button.disabled = true; });
    try {
      const response = await fetch(`/api/resume/${encodeURIComponent(resumeId)}/session`, { headers: headers() });
      if (unauthorized(response)) return;
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.resumeId !== resumeId || !data.parsedResume) {
        throw new Error(text(data.error) || 'Could not restore this interview.');
      }
      // Switch only after the new session is successfully retrieved.
      voiceRecorder?.cancelAll();
      state.uploadId++; state.questionId++;
      questionRequest?.abort(); uploadRequest?.abort();
      for (const request of answerRequests.values()) request.abort();
      answerRequests.clear(); draftManager.reset();
      const snapshot = {
        file: { name: text(data.fileName) || 'Resume' },
        targetRole: text(data.targetRole) || 'Software Engineer (General)',
        requiredSkillset: strings(data.requiredSkillset), interviewType: 'Technical',
      };
      state.current = { id: resumeId, snapshot };
      state.categoryQuestions = Object.create(null); state.questionPositions = Object.create(null);
      state.categoryErrors = Object.create(null); state.categoryInsufficient = Object.create(null);
      state.answerDrafts = Object.create(null); state.answerBusy = Object.create(null); state.answerErrors = Object.create(null);
      state.practiceLoading = false; state.practiceLoadError = ''; state.practiceLoadedFor = '';
      state.categoryWorkflowEntered = true; state.selectedCategory = questionCategories[0].id;
      clearFile();
      applySavedSetup(snapshot);
      renderResults(data, snapshot);
      await loadPractice();
      setStep(2);
      status('sessionStatus', 'Saved interview restored.', 'success');
      focusSection($('questionsStageTitle'));
    } catch (err) {
      status('sessionStatus', err.message || 'Could not restore interview.', 'error');
    } finally {
      state.restoringSession = false;
      document.querySelectorAll('.recent-session-open').forEach(button => { button.disabled = false; });
    }
  }

  function selectTab(index, focus = false) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index)); tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
    setStep(1);
    if (focus) tabs[index].focus();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectTab(index));
    tab.addEventListener('keydown', event => {
      let next;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = tabs.length - 1;
      if (next !== undefined) { event.preventDefault(); selectTab(next, true); }
    });
  });
  function expandSetup(expand = true) {
    $('setupForm').hidden = !expand;
    $('setupPanel').classList.toggle('is-collapsed', !expand);
    $('setupSummary').hidden = expand || !state.current;
    $('editSetup').setAttribute('aria-expanded', String(expand));
    $('editSetup').textContent = expand ? 'Collapse setup' : 'Edit setup';
    if (expand) setStep(0);
  }
  $('editSetup').addEventListener('click', () => { expandSetup($('setupForm').hidden); if (!$('setupForm').hidden) focusSection($('setupTitle')); });
  $('stepResume').addEventListener('click', () => { expandSetup(); focusSection($('setupTitle')); });
  $('showAllSessions').addEventListener('click', () => {
    state.sessionsExpanded = !state.sessionsExpanded;
    renderRecentSessions();
  });
  $('stepAnalysis').addEventListener('click', () => { selectTab(0); focusSection($('resultsTitle')); });
  $('stepQuestions').addEventListener('click', () => {
    if ($('stepQuestions').disabled || !state.current) return;
    state.categoryWorkflowEntered = true;
    if (!state.selectedCategory) state.selectedCategory = questionCategories[0].id;
    syncControls(); setStep(2); loadPractice(); focusSection($('questionsStageTitle'));
  });
  $('viewDetails').addEventListener('click', () => selectTab(1, true));
  $('backToOverview').addEventListener('click', () => { selectTab(0); $('tabOverview').focus(); });
  $('prepareFromRequirements').addEventListener('click', () => $('prepareQuestions').click());
  $('prepareQuestions').addEventListener('click', () => {
    if (!state.current || state.uploadBusy || !state.authenticated || state.leaving) return;
    state.categoryWorkflowEntered = true;
    if (!state.selectedCategory) state.selectedCategory = questionCategories[0].id;
    syncControls(); setStep(2); loadPractice(); focusSection($('questionsStageTitle'));
  });
  $('generateCategoryButton').addEventListener('click', () => generateCategory(state.selectedCategory));
  $('backToAnalysis').addEventListener('click', () => { selectTab(0); focusSection($('resultsTitle')); });

  function markDraft() {
    if (state.current) $('setupHelp').textContent = 'Changes apply when you analyze again. Current results keep their submitted context.';
  }

  // Target-role and required-skill controls are enhanced from the existing
  // HTML fields. The role picker is a visible searchable listbox, not a native
  // datalist (whose popup is browser-dependent and easy to miss).
  function installInterviewFields() {
    const roleInput = $('targetRole');
    const roleField = roleInput?.closest('.field');
    if (!roleInput || !roleField) throw new Error('Target role field is missing from index.html.');

    roleInput.removeAttribute('list');
    roleInput.setAttribute('autocomplete', 'off');
    roleInput.setAttribute('placeholder', 'Choose or search for a target role');
    roleInput.setAttribute('role', 'combobox');
    roleInput.setAttribute('aria-autocomplete', 'list');
    roleInput.setAttribute('aria-haspopup', 'listbox');
    roleInput.setAttribute('aria-expanded', 'false');
    roleInput.setAttribute('aria-controls', 'targetRoleOptions');
    roleInput.value = roleInput.value.trim() || 'Software Engineer (General)';

    const roleWidget = document.createElement('div');
    roleWidget.className = 'ri-role-dropdown';
    roleInput.parentNode.insertBefore(roleWidget, roleInput);
    roleWidget.append(roleInput);

    const roleToggle = document.createElement('button');
    roleToggle.type = 'button';
    roleToggle.className = 'ri-role-toggle';
    roleToggle.textContent = '▾';
    roleToggle.setAttribute('aria-label', 'Show target role options');
    roleToggle.setAttribute('aria-controls', 'targetRoleOptions');
    roleWidget.append(roleToggle);

    const roleList = document.createElement('div');
    roleList.id = 'targetRoleOptions';
    roleList.className = 'ri-role-options';
    roleList.setAttribute('role', 'listbox');
    roleList.setAttribute('aria-label', 'Available target roles');
    roleList.hidden = true;
    roleWidget.append(roleList);

    const oldTypeInput = $('interviewType');
    const skillField = oldTypeInput?.closest('.field');
    if (!skillField) throw new Error('Interview type field is missing from index.html.');
    skillField.replaceChildren();
    skillField.classList.add('required-skillset-field');

    const label = node('label', 'Required skillset');
    label.htmlFor = 'requiredSkillSearch';
    const widget = node('div', '', 'ri-skillset-widget');
    const selected = node('div', '', 'ri-skillset-selected');
    selected.id = 'requiredSkillSelected';
    selected.setAttribute('aria-live', 'polite');
    selected.setAttribute('aria-label', 'Selected required skills');
    const search = document.createElement('input');
    search.type = 'search';
    search.id = 'requiredSkillSearch';
    search.name = 'requiredSkillSearch';
    search.autocomplete = 'off';
    search.placeholder = 'Search or add a required skill';
    search.setAttribute('aria-label', 'Search or add a required skill');
    search.setAttribute('aria-controls', 'requiredSkillSuggestions');
    search.setAttribute('aria-expanded', 'false');
    const suggestions = node('div', '', 'ri-skillset-suggestions');
    suggestions.id = 'requiredSkillSuggestions';
    suggestions.hidden = true;
    suggestions.setAttribute('role', 'listbox');
    const helper = node('p', 'Select the skills the employer expects for this role. You can add more than one or type a custom skill.', 'helper');
    helper.id = 'requiredSkillHelp';
    widget.append(selected, search, suggestions);
    skillField.append(label, widget, helper);

    const style = document.createElement('style');
    style.textContent = `
      .ri-role-dropdown { position: relative; display: flex; align-items: stretch; width: 100%; }
      .ri-role-dropdown > #targetRole { flex: 1 1 auto; min-width: 0; padding-right: 2.6rem; }
      .ri-role-toggle { position: absolute; top: 50%; right: .35rem; transform: translateY(-50%); min-width: 2rem; min-height: 2rem; border: 0; border-radius: .35rem; background: transparent; color: inherit; cursor: pointer; font-size: 1.2rem; }
      .ri-role-toggle:hover, .ri-role-toggle:focus-visible { background: var(--surface-subtle, #f1f4f7); outline: 2px solid transparent; }
      .ri-role-options { position: absolute; z-index: 1000; top: calc(100% + .3rem); left: 0; right: 0; display: grid; gap: .15rem; max-height: 16rem; overflow-y: auto; padding: .35rem; border: 1px solid var(--border-color, #d5dbe3); border-radius: .55rem; background: var(--surface, #fff); box-shadow: 0 .5rem 1.25rem rgba(0,0,0,.14); }
      .ri-role-options[hidden] { display: none; }
      .ri-role-option { width: 100%; text-align: left; border: 0; border-radius: .35rem; padding: .55rem .65rem; background: transparent; color: inherit; cursor: pointer; font: inherit; }
      .ri-role-option:hover, .ri-role-option.is-active, .ri-role-option[aria-selected="true"] { background: var(--surface-subtle, #eef2f6); }
      .ri-role-empty { margin: .3rem .45rem; color: var(--text-secondary, #667085); font-size: .875rem; }
      .ri-skillset-widget { display: grid; gap: .55rem; }
      .ri-skillset-selected { display: flex; flex-wrap: wrap; gap: .45rem; min-height: .25rem; }
      .ri-skill-chip { display: inline-flex; align-items: center; gap: .4rem; padding: .35rem .6rem; border: 1px solid var(--border-color, #d5dbe3); border-radius: 999px; background: var(--surface-subtle, #f4f6f8); font-size: .875rem; }
      .ri-skill-chip button { border: 0; background: transparent; color: inherit; cursor: pointer; font: inherit; font-weight: 700; line-height: 1; padding: .05rem .1rem; }
      .ri-skillset-suggestions { display: grid; gap: .2rem; max-height: 13rem; overflow-y: auto; padding: .35rem; border: 1px solid var(--border-color, #d5dbe3); border-radius: .55rem; background: var(--surface, #fff); }
      .ri-skillset-suggestions[hidden] { display: none; }
      .ri-skill-option { width: 100%; text-align: left; border: 0; border-radius: .35rem; padding: .5rem .6rem; background: transparent; color: inherit; cursor: pointer; font: inherit; }
      .ri-skill-option:hover, .ri-skill-option:focus-visible { background: var(--surface-subtle, #f1f4f7); outline: 2px solid transparent; }
      .ri-skillset-empty { margin: .25rem .4rem; color: var(--text-secondary, #667085); font-size: .875rem; }
    `;
    document.head.append(style);

    let visibleRoleOptions = [];
    let activeRoleIndex = -1;
    let lastRoleValue = roleInput.value.trim();
    function clearSkillsOnRoleChange() {
      const currentRole = roleInput.value.trim();
      if (currentRole === lastRoleValue) return;
      lastRoleValue = currentRole;
      if (!state.requiredSkillset.length) return;
      state.requiredSkillset = [];
      search.value = '';
      renderSelectedSkills();
      suggestions.hidden = true;
      search.setAttribute('aria-expanded', 'false');
      status('uploadStatus', 'Target role changed. Select the required skills for the new role.', 'warning');
    }

    function closeRoleOptions() {
      roleList.hidden = true;
      roleInput.setAttribute('aria-expanded', 'false');
      roleToggle.setAttribute('aria-expanded', 'false');
      activeRoleIndex = -1;
    }

    function chooseRole(value) {
      if (value === 'Other (type a custom job title)') {
        roleInput.value = '';
        clearSkillsOnRoleChange();
        $('roleHelp').textContent = 'Type the exact job title you are preparing for.';
        closeRoleOptions();
        roleInput.focus();
        markDraft();
        syncControls();
        return;
      }
      roleInput.value = value;
      clearSkillsOnRoleChange();
      $('roleHelp').textContent = 'Role selected. You can reopen the list to change it.';
      closeRoleOptions();
      renderSkillSuggestions(search.value);
      markDraft();
      syncControls();
    }

    function renderRoleOptions(query = '', showAll = false) {
      roleList.replaceChildren();
      const normalized = text(query).trim().toLowerCase();
      visibleRoleOptions = ROLE_OPTIONS.filter(role => showAll || !normalized || role.toLowerCase().includes(normalized));
      activeRoleIndex = -1;
      visibleRoleOptions.forEach((role, index) => {
        const option = node('button', role, 'ri-role-option' + (index === activeRoleIndex ? ' is-active' : ''));
        option.type = 'button';
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(role === roleInput.value));
        option.addEventListener('mousedown', event => event.preventDefault());
        option.addEventListener('click', () => chooseRole(role));
        roleList.append(option);
      });
      if (!visibleRoleOptions.length) {
        roleList.append(node('p', 'No matching roles. Choose Other to enter a custom job title.', 'ri-role-empty'));
        activeRoleIndex = -1;
      }
      roleList.hidden = false;
      roleInput.setAttribute('aria-expanded', 'true');
      roleToggle.setAttribute('aria-expanded', 'true');
    }

    function moveRoleSelection(direction) {
      if (roleList.hidden) renderRoleOptions(roleInput.value, !roleInput.value.trim());
      if (!visibleRoleOptions.length) return;
      activeRoleIndex = activeRoleIndex < 0
        ? (direction > 0 ? 0 : visibleRoleOptions.length - 1)
        : (activeRoleIndex + direction + visibleRoleOptions.length) % visibleRoleOptions.length;
      const options = roleList.querySelectorAll('.ri-role-option');
      options.forEach((option, index) => option.classList.toggle('is-active', index === activeRoleIndex));
      options[activeRoleIndex]?.scrollIntoView({ block: 'nearest' });
    }

    roleInput.addEventListener('focus', () => renderRoleOptions('', true));
    roleInput.addEventListener('click', () => {
      if (roleList.hidden) renderRoleOptions('', true);
    });
    roleInput.addEventListener('input', () => renderRoleOptions(roleInput.value));
    roleInput.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveRoleSelection(1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveRoleSelection(-1);
      } else if (event.key === 'Enter' && !roleList.hidden && activeRoleIndex >= 0) {
        event.preventDefault();
        chooseRole(visibleRoleOptions[activeRoleIndex]);
      } else if (event.key === 'Escape') {
        closeRoleOptions();
      }
    });
    roleToggle.addEventListener('click', () => {
      if (roleList.hidden) renderRoleOptions('', true);
      else closeRoleOptions();
    });

    function profileForRole(value) {
      const role = text(value).toLowerCase();
      if (/\b(qa|quality assurance|test|tester|sdet)\b/.test(role)) return 'qa';
      if (/\b(full\s*stack)\b/.test(role)) return 'fullstack';
      if (/\b(front\s*end|frontend|ui developer)\b/.test(role)) return 'frontend';
      if (/c\+\+|\b(cpp|systems?|embedded)\b/.test(role)) return 'systems';
      if (/\b(ai|ml|machine learning|data scientist)\b/.test(role)) return 'ai-ml';
      if (/\b(data analyst|data engineer|sql developer|database)\b/.test(role)) return 'data';
      if (/\b(back\s*end|backend|node(?:\.js)?)\b/.test(role)) return 'backend';
      return 'generic';
    }
    function availableSkills() {
      return SKILL_OPTIONS[profileForRole(roleInput.value)] || SKILL_OPTIONS.generic;
    }
    function renderSelectedSkills() {
      selected.replaceChildren();
      state.requiredSkillset.forEach((skill, index) => {
        const chip = node('span', '', 'ri-skill-chip');
        chip.append(node('span', skill));
        const remove = node('button', '×');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove ${skill}`);
        remove.addEventListener('click', () => {
          state.requiredSkillset.splice(index, 1);
          renderSelectedSkills();
          renderSkillSuggestions(search.value);
          markDraft();
          syncControls();
          search.focus();
        });
        chip.append(remove);
        selected.append(chip);
      });
    }
    function addSkill(value) {
      const skill = text(value).replace(/\s+/g, ' ').trim();
      if (!skill) return;
      if (skill.length > 80) {
        status('uploadStatus', 'A skill name must be 80 characters or fewer.', 'error');
        return;
      }
      if (state.requiredSkillset.some(item => item.toLowerCase() === skill.toLowerCase())) {
        search.value = '';
        renderSkillSuggestions('');
        return;
      }
      if (state.requiredSkillset.length >= 20) {
        status('uploadStatus', 'You can select up to 20 required skills.', 'warning');
        return;
      }
      state.requiredSkillset.push(skill);
      search.value = '';
      renderSelectedSkills();
      renderSkillSuggestions('');
      markDraft();
      syncControls();
    }
    function renderSkillSuggestions(query = '') {
      suggestions.replaceChildren();
      const normalized = text(query).trim().toLowerCase();
      const available = availableSkills().filter(skill =>
        !state.requiredSkillset.some(selectedSkill => selectedSkill.toLowerCase() === skill.toLowerCase()) &&
        (!normalized || skill.toLowerCase().includes(normalized))
      );
      const matches = available.slice(0, 10);
      matches.forEach(skill => {
        const option = node('button', skill, 'ri-skill-option');
        option.type = 'button';
        option.setAttribute('role', 'option');
        option.addEventListener('click', () => addSkill(skill));
        suggestions.append(option);
      });
      const exactSelected = state.requiredSkillset.some(skill => skill.toLowerCase() === normalized);
      const exactKnown = availableSkills().some(skill => skill.toLowerCase() === normalized);
      if (normalized && !exactSelected && !exactKnown) {
        const custom = node('button', `Add custom skill: ${text(query).trim()}`, 'ri-skill-option');
        custom.type = 'button';
        custom.setAttribute('role', 'option');
        custom.addEventListener('click', () => addSkill(query));
        suggestions.append(custom);
      }
      if (!matches.length && !(normalized && !exactSelected && !exactKnown)) {
        suggestions.append(node('p', normalized ? 'No matching suggestions. Type a skill and press Enter to add it.' : 'All suggested skills are selected. You can still add a custom skill.', 'ri-skillset-empty'));
      }
      suggestions.hidden = false;
      search.setAttribute('aria-expanded', 'true');
    }

    search.addEventListener('focus', () => renderSkillSuggestions(search.value));
    search.addEventListener('input', () => renderSkillSuggestions(search.value));
    search.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const query = search.value.trim();
        if (!query) return;
        const exact = availableSkills().find(skill => skill.toLowerCase() === query.toLowerCase());
        const firstMatch = availableSkills().find(skill => skill.toLowerCase().includes(query.toLowerCase()));
        addSkill(exact || firstMatch || query);
      } else if (event.key === 'Escape') {
        suggestions.hidden = true;
        search.setAttribute('aria-expanded', 'false');
      }
    });
    roleInput.addEventListener('input', () => {
      clearSkillsOnRoleChange();
      renderSkillSuggestions(search.value);
      markDraft();
      syncControls();
    });
    roleInput.addEventListener('change', () => {
      clearSkillsOnRoleChange();
      renderSkillSuggestions(search.value);
      markDraft();
      syncControls();
    });
    document.addEventListener('click', event => {
      if (!roleWidget.contains(event.target)) closeRoleOptions();
      if (!skillField.contains(event.target)) {
        suggestions.hidden = true;
        search.setAttribute('aria-expanded', 'false');
      }
    });
    renderSelectedSkills();
    $('setupHelp').textContent = 'Choose a PDF, select a target role, and add at least one required skill.';
    return function applySavedSetup(snapshot) {
      roleInput.value = text(snapshot.targetRole);
      lastRoleValue = roleInput.value.trim();
      state.requiredSkillset = strings(snapshot.requiredSkillset).slice(0, 20);
      search.value = '';
      renderSelectedSkills();
      renderSkillSuggestions('');
      suggestions.hidden = true;
      syncControls();
    };
  }

  const applySavedSetup = installInterviewFields();

  function contextLabel(snapshot) {
    const skills = Array.isArray(snapshot.requiredSkillset) ? snapshot.requiredSkillset.join(', ') : '';
    return [
      snapshot.targetRole && 'Target role: ' + snapshot.targetRole,
      skills && 'Required skills: ' + skills,
    ].filter(Boolean).join(' / ');
  }

  function renderRequiredSkillCoverage(snapshot, parsed) {
    const selected = strings(snapshot.requiredSkillset);
    const container = $('requirementCoverage');
    const gapPanel = $('requirementGaps');
    container.replaceChildren(); gapPanel.replaceChildren();
    const coverage = window.ResumeSkillCoverage.requiredSkillCoverage(selected, parsed);
    let mentions = 0;
    const notMentioned = [];
    for (const { skill, source: evidenceSource } of coverage) {
      const mentioned = evidenceSource !== 'not-mentioned';
      mentions += Number(mentioned);
      if (!mentioned) notMentioned.push(skill);
      const label = evidenceSource === 'skills' ? 'Listed skill' : evidenceSource === 'coursework' ? 'Listed coursework' : 'Not explicitly mentioned';
      const row = node('div', '', 'ri-requirement-row');
      row.append(node('strong', skill), node('span', label, mentioned ? 'ri-covered' : 'ri-uncovered'));
      container.append(row);
    }
    if (!selected.length) empty(container, 'No required skills were selected.');
    const summary = node('p', `${mentions} of ${selected.length} selected requirements are mentioned in the resume's skills or coursework.`, 'ri-coverage-summary');
    gapPanel.append(summary);
    if (notMentioned.length) {
      gapPanel.append(node('p', 'Prioritize preparation for these requirements:', 'ri-supporting'));
      const list = node('ul', '', 'pill-list');
      notMentioned.forEach(item => list.append(node('li', item)));
      gapPanel.append(list);
    } else if (selected.length) gapPanel.append(node('p', 'All selected requirements are mentioned. Practical understanding still needs to be assessed.', 'ri-supporting'));
  }

  function renderResults(data, snapshot) {
    const parsed = data.parsedResume || {};
    const analysis = data.analysis || {};
    const contact = parsed.contact || {};
    $('resultsTitle').textContent = text(contact.name) || 'Your resume analysis';
    $('resultsContext').textContent = contextLabel(snapshot);
    $('resultsFile').textContent = snapshot.file.name;
    $('questionContext').textContent = contextLabel(snapshot);
    $('setupSummary').textContent = snapshot.file.name + ' / ' + contextLabel(snapshot);
    source($('analysisSource'), analysis.source, true);
    $('analysisContent').replaceChildren();
    if (text(analysis.summary)) $('analysisContent').append(node('p', analysis.summary, 'prose'));
    else empty($('analysisContent'), 'A summary was not returned. You can still explore the extracted resume details.');
    for (const [title, values] of [['Strengths', analysis.strengths], ['Preparation focus', analysis.skillAreasToProbe]]) {
      const section = node('div', '', 'analysis-group'); section.append(node('h4', title));
      if (strings(values).length) textList(section, values); else empty(section, 'Not provided in this analysis');
      $('analysisContent').append(section);
    }
    $('keySkills').replaceChildren(); textList($('keySkills'), parsed.skills, 'pill-list');
    renderRequiredSkillCoverage(snapshot, parsed);
    $('resumeFacts').replaceChildren();
    for (const [label, count] of [['Skills detected', strings(parsed.skills).length], ['Projects detected', records(parsed.projects).length], ['Experience entries', records(parsed.experience).length], ['PDF pages', Number.isFinite(data.pageCount) ? data.pageCount : null]]) {
      if (count === null) continue;
      const item = node('div'); item.append(node('dt', label), node('dd', count)); $('resumeFacts').append(item);
    }
    $('resumeDetails').replaceChildren();
    const contactSection = detailsSection('Contact');
    const contacts = [['Name', contact.name], ['Email', contact.email], ['Phone', contact.phone]].filter(([, value]) => text(value));
    if (contacts.length) {
      const dl = node('dl', '', 'contact-list');
      contacts.forEach(([label, value]) => { const pair = node('div'); pair.append(node('dt', label), node('dd', value)); dl.append(pair); }); contactSection.append(dl);
    } else empty(contactSection);
    textList(detailsSection('Skills'), parsed.skills, 'pill-list');
    renderEntries(detailsSection('Experience', true), parsed.experience, (entry, job) => {
      entry.append(node('h4', text(job.role) || 'Role not detected'));
      const meta = [text(job.organisation), text(job.duration)].filter(Boolean).join(' / ');
      if (meta) entry.append(node('p', meta, 'small secondary'));
      if (strings(job.responsibilities).length) textList(entry, job.responsibilities);
    });
    renderEntries(detailsSection('Projects', true), parsed.projects, (entry, project) => {
      entry.append(node('h4', text(project.title) || 'Project title not detected'));
      if (text(project.duration)) entry.append(node('p', project.duration, 'small secondary'));
      if (text(project.description)) entry.append(node('p', project.description, 'prose'));
      if (strings(project.technologies).length) textList(entry, project.technologies, 'pill-list');
    });
    renderEntries(detailsSection('Education'), parsed.education, (entry, education) => {
      entry.append(node('h4', text(education.degree) || 'Degree not detected'));
      const meta = [text(education.institution), text(education.year)].filter(Boolean).join(' / ');
      if (meta) entry.append(node('p', meta, 'small secondary'));
    });
    if (strings(parsed.coursework).length) textList(detailsSection('Relevant coursework'), parsed.coursework, 'pill-list');
    textList(detailsSection('Certifications'), parsed.certifications);
    const warnings = strings(parsed.meta?.warnings);
    $('extractionNotes').hidden = !warnings.length; $('extractionNotes').open = false;
    $('extractionNotesList').replaceChildren(); warnings.forEach(warning => $('extractionNotesList').append(node('li', warning)));
    status('questionsStatus');
    $('prepareQuestions').textContent = 'Prepare interview questions';
    $('workspacePlaceholder').hidden = true; $('results').hidden = false;
    $('previousResultsNote').hidden = true; $('editSetup').hidden = false;
    $('analysisStepState').textContent = 'Analysis ready'; $('questionsStepState').textContent = 'Ready to generate';
    $('resumeStepState').textContent = 'Resume analyzed';
    expandSetup(false); syncControls(); selectTab(0); focusSection($('resultsTitle'));
  }

  function clearFile(message = '') {
    state.fileValidationId++;
    fileValidationRequest?.abort();
    state.fileVerified = false;
    state.fileChecking = false;
    state.file = null; $('fileInput').value = '';
    $('selectedFile').hidden = true; $('fileName').textContent = ''; $('fileSize').textContent = '';
    $('fileError').textContent = message;
    $('chooseFile').setAttribute('aria-invalid', String(Boolean(message)));
    $('setupHelp').textContent = 'Choose a PDF, select a target role, and add at least one required skill.';
    $('resumeStepState').textContent = state.current ? 'Previous resume analyzed' : 'Set up your interview';
    syncControls();
  }
  async function acceptFiles(files) {
    if (state.uploadBusy || !state.authenticated || state.leaving || !files.length) return;
    clearFile(); status('uploadStatus');
    if (files.length !== 1) { clearFile('Choose one resume at a time. No file was selected.'); return; }
    const file = files[0];
    if (file.type !== 'application/pdf' && !(file.name.toLowerCase().endsWith('.pdf') && !file.type)) {
      clearFile('Choose a PDF file. The previous selection has been cleared.'); return;
    }
    if (file.size > MAX_FILE_SIZE) { clearFile('This PDF exceeds 5 MB. Choose a smaller file.'); return; }
    if (file.size === 0) { clearFile('This file is empty. Choose a PDF containing resume text.'); return; }
    state.file = file;
    state.fileVerified = false;
    state.fileChecking = true;
    $('selectedFile').hidden = false; $('fileName').textContent = file.name;
    $('fileSize').textContent = file.size >= 1024 * 1024 ? (file.size / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(file.size / 1024)) + ' KB';
    $('setupHelp').textContent = 'Resume selected. Confirm the target role and required skills, then analyze.';
    $('resumeStepState').textContent = 'Resume selected';
    status('uploadStatus', 'Checking whether this PDF is a resume...');
    markDraft(); setStep(0); syncControls();
    const verificationId = ++state.fileValidationId;
    fileValidationRequest = new AbortController();
    const form = new FormData();
    form.append('resume', file);
    try {
      const response = await fetch('/api/resume/validate', {
        method: 'POST', headers: headers(), body: form, signal: fileValidationRequest.signal,
      });
      if (verificationId !== state.fileValidationId || state.leaving) return;
      if (unauthorized(response)) return;
      const result = await response.json().catch(() => ({}));
      if (verificationId !== state.fileValidationId || state.leaving) return;
      if (!response.ok || result.valid !== true) {
        const message = result.errorCode === 'not-a-resume'
          ? 'This PDF does not appear to be a resume. Upload your actual resume with skills, education, projects or experience.'
          : typeof result.error === 'string' ? result.error : 'Could not verify the PDF. Please select a readable resume.';
        clearFile(message);
        status('uploadStatus', message, 'error');
        return;
      }
      state.fileVerified = true;
      status('uploadStatus', 'Resume verified. Select the target role and required skills, then analyze.', 'success');
    } catch (error) {
      if (verificationId !== state.fileValidationId || state.leaving || error.name === 'AbortError') return;
      clearFile('Could not verify this PDF. Check your connection and choose the file again.');
      status('uploadStatus', 'Could not verify this PDF. Check your connection and choose the file again.', 'error');
    } finally {
      if (verificationId === state.fileValidationId && !state.leaving) {
        state.fileChecking = false;
        syncControls();
      }
    }
  }
  ['chooseFile', 'replaceFile'].forEach(id => $(id).addEventListener('click', () => {
    if (!state.uploadBusy) { $('fileInput').value = ''; $('fileInput').click(); }
  }));
  $('fileInput').addEventListener('change', event => acceptFiles(Array.from(event.target.files)));
  $('removeFile').addEventListener('click', () => {
    if (state.uploadBusy) return;
    clearFile(); status('uploadStatus', 'Local file selection removed. Any saved resume and its results are unchanged.');
    $('chooseFile').focus();
  });
  let dragDepth = 0;
  $('dropzone').addEventListener('dragenter', event => { event.preventDefault(); if (!state.uploadBusy) { dragDepth++; $('dropzone').classList.add('dragover'); } });
  $('dropzone').addEventListener('dragover', event => { event.preventDefault(); });
  $('dropzone').addEventListener('dragleave', event => { event.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; $('dropzone').classList.remove('dragover'); } });
  $('dropzone').addEventListener('drop', event => {
    event.preventDefault(); dragDepth = 0; $('dropzone').classList.remove('dragover');
    acceptFiles(Array.from(event.dataTransfer.files));
  });
  window.addEventListener('dragover', event => { if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault(); });
  window.addEventListener('drop', event => { if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault(); });

  function empty(parent, message = 'Not detected in this resume') { parent.append(node('p', message, 'empty-text')); }
  function textList(parent, values, className = 'text-list') {
    const items = strings(values);
    if (!items.length) { empty(parent); return; }
    const list = node('ul', '', className);
    items.forEach(value => list.append(node('li', value))); parent.append(list);
  }
  function source(parent, value, analysis = false) {
    parent.replaceChildren();
    const sourceValue = text(value);
    if (/^(?:ollama|groq)-[a-z0-9][a-z0-9._:/-]*$/i.test(sourceValue)) parent.append(node('span', analysis ? 'AI-assisted analysis' : 'AI-generated questions', 'badge badge-accent'));
    else if (sourceValue === 'heuristic-fallback') parent.append(node('span', 'Rule-based fallback', 'badge badge-warning'));
    else parent.append(node('span', 'Source not specified', 'badge'));
    if (sourceValue === 'heuristic-fallback') parent.append(node('p', 'Prepared with resume-based rules. These results are available to use.', 'helper'));
  }
  function detailsSection(title, wide = false) {
    const section = node('section', '', 'panel content-panel' + (wide ? ' details-wide' : ''));
    section.append(node('h3', title)); $('resumeDetails').append(section); return section;
  }
  function renderEntries(parent, values, render) {
    const items = records(values);
    if (!items.length) { empty(parent); return; }
    items.forEach(item => { const entry = node('article', '', 'entry'); render(entry, item); parent.append(entry); });
  }

  $('setupForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.file || !state.fileVerified || state.fileChecking || state.uploadBusy || !state.authenticated || state.leaving) return;
    const targetRole = $('targetRole').value.trim();
    if (!targetRole) {
      status('uploadStatus', 'Select a target role or type the job title you are preparing for.', 'error');
      $('targetRole').focus();
      return;
    }
    if (!state.requiredSkillset.length) {
      status('uploadStatus', 'Select at least one required skill before analyzing the resume.', 'error');
      $('requiredSkillSearch').focus();
      return;
    }
    if (!await draftManager.flushAll()) {
      status('uploadStatus', 'Previous interview answers are not saved. Retry saving before starting another interview.', 'error');
      return;
    }
    const snapshot = {
      file: state.file,
      targetRole,
      requiredSkillset: state.requiredSkillset.slice(),
      // Keep the legacy value temporarily so the current upload controller
      // and ResumeContextBuilder continue to receive the field they expect.
      interviewType: 'Technical',
    };
    voiceRecorder?.cancelAll();
    const id = ++state.uploadId;
    uploadRequest?.abort(); uploadRequest = new AbortController();
    state.questionId++; questionRequest?.abort(); state.categoryBusy = '';
    for (const request of answerRequests.values()) request.abort();
    answerRequests.clear();
    status('questionsStatus');
    state.uploadBusy = true; status('uploadStatus'); syncControls();
    $('previousResultsNote').hidden = !state.current;
    $('analysisStepState').textContent = 'Processing resume';
    setStep(1);
    const body = new FormData();
    body.append('resume', snapshot.file);
    body.append('targetRole', snapshot.targetRole);
    body.append('interviewType', snapshot.interviewType);
    body.append('requiredSkillset', JSON.stringify(snapshot.requiredSkillset));
    try {
      const res = await fetch('/api/resume/upload', { method: 'POST', headers: headers(), body, signal: uploadRequest.signal });
      if (id !== state.uploadId || state.leaving) return;
      if (unauthorized(res)) return;
      const data = await res.json().catch(() => ({}));
      if (id !== state.uploadId || state.leaving) return;
      if (!res.ok) {
        const message = res.status === 422 && data.errorCode === 'not-a-resume'
          ? 'This PDF is not recognized as a resume. Upload a resume containing your skills, education, projects or work experience.'
          : res.status === 422 && data.errorCode === 'unreadable-pdf'
            ? (typeof data.error === 'string' ? data.error : 'The PDF could not be read. Upload a text-based resume PDF.')
            : typeof data.error === 'string' ? data.error : 'Unable to process this resume. Please try again.';
        status('uploadStatus', message, 'error'); return;
      }
      if (typeof data.resumeId !== 'string' || !data.parsedResume || typeof data.parsedResume !== 'object') throw new Error('response');
      draftManager.reset();
      state.current = { id: data.resumeId, snapshot };
      state.categoryQuestions = Object.create(null); state.questionPositions = Object.create(null);
      state.categoryErrors = Object.create(null); state.categoryInsufficient = Object.create(null);
      state.answerDrafts = Object.create(null); state.answerBusy = Object.create(null); state.answerErrors = Object.create(null);
      state.practiceLoading = false; state.practiceLoadError = ''; state.practiceLoadedFor = '';
      state.categoryWorkflowEntered = false; state.selectedCategory = '';
      renderResults(data, snapshot);
      status('uploadStatus', 'Analysis ready. Your results are below.', 'success');
      void loadRecentSessions();
    } catch (err) {
      if (id !== state.uploadId || state.leaving || err.name === 'AbortError') return;
      status('uploadStatus', 'We could not complete the request. Check your connection and try again. Any previous results are still available.', 'error');
    } finally {
      if (id === state.uploadId && !state.leaving) {
        state.uploadBusy = false; syncControls();
        $('analysisStepState').textContent = state.current ? 'Analysis ready' : 'Ready to retry';
      }
    }
  });

  window.addEventListener('storage', event => {
    if (event.key === 'resumeAppToken' || event.key === null) {
      state.leaving = true; invalidateRequests(); $('workspace').hidden = true; window.location.reload();
    }
  });
  window.addEventListener('pagehide', () => { savePendingOnExit(); state.leaving = true; invalidateRequests(); $('workspace').hidden = true; });
  window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
  verifyAccess();
})();
