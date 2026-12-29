(() => {
  'use strict';

  const LISTENING_TOTAL_SEC = 50 * 60;
  const READING_TOTAL_SEC = 75 * 60;

  // Standard ETS-style TOEIC raw-to-scaled conversion tables (0..100 correct -> 5..495 in 5-pt steps)
  const LISTENING_SCALE = [
    5, 5, 5, 5, 5, 5, 5, 10, 15, 20,
    25, 30, 35, 40, 45, 50, 55, 60, 65, 70,
    75, 80, 85, 90, 95, 100, 105, 110, 115, 120,
    125, 135, 140, 145, 150, 155, 165, 170, 175, 180,
    185, 195, 200, 205, 210, 215, 225, 230, 235, 240,
    245, 255, 260, 265, 270, 275, 285, 290, 295, 300,
    305, 315, 320, 325, 330, 335, 345, 350, 355, 360,
    365, 375, 380, 385, 390, 395, 405, 410, 415, 420,
    425, 435, 440, 445, 450, 455, 465, 470, 475, 480,
    485, 490, 490, 495, 495, 495, 495, 495, 495, 495,
    495
  ];

  const READING_SCALE = [
    5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
    10, 15, 20, 25, 30, 35, 40, 45, 50, 55,
    60, 65, 70, 75, 80, 85, 90, 95, 100, 105,
    110, 115, 120, 125, 130, 135, 140, 145, 150, 155,
    160, 165, 170, 175, 180, 185, 190, 195, 205, 210,
    215, 220, 225, 230, 235, 240, 245, 255, 260, 265,
    270, 275, 280, 285, 295, 300, 305, 310, 315, 320,
    325, 335, 340, 345, 350, 355, 360, 370, 375, 380,
    385, 390, 395, 405, 410, 415, 420, 425, 435, 440,
    445, 455, 460, 465, 475, 480, 490, 495, 495, 495,
    495
  ];

  const PART_META = {
    1: { title: 'Part 1: Photographs', subtitle: 'Listen to four statements and choose the one that best describes the picture (Q1-6).', section: 'listening', range: [1, 6] },
    2: { title: 'Part 2: Question-Response', subtitle: 'Listen to a question or statement and choose the best response (Q7-31).', section: 'listening', range: [7, 31] },
    3: { title: 'Part 3: Conversations', subtitle: 'Listen to conversations and answer three questions per conversation (Q32-70).', section: 'listening', range: [32, 70] },
    4: { title: 'Part 4: Talks', subtitle: 'Listen to short talks and answer three questions per talk (Q71-100).', section: 'listening', range: [71, 100] },
    5: { title: 'Part 5: Incomplete Sentences', subtitle: 'Select the best word or phrase to complete each sentence (Q101-130).', section: 'reading', range: [101, 130] },
    6: { title: 'Part 6: Text Completion', subtitle: 'Read each passage and choose the best word, phrase, or sentence for each blank (Q131-146).', section: 'reading', range: [131, 146] },
    7: { title: 'Part 7: Reading Comprehension', subtitle: 'Read single, double, and triple passages and answer the questions (Q147-200).', section: 'reading', range: [147, 200] },
  };

  const STORAGE = {
    active: 'toeic_active_test',
    history: 'toeic_history',
    attempt: (meta) =>
      meta.book === 'hackers-3'
        ? `toeic_attempt_test_${String(meta.test_id).padStart(2, '0')}`
        : `toeic_attempt_${meta.book}_test_${String(meta.test_id).padStart(2, '0')}`,
    scripts: (meta) =>
      meta.book === 'hackers-3'
        ? `toeic_scripts_test_${String(meta.test_id).padStart(2, '0')}`
        : `toeic_scripts_${meta.book}_test_${String(meta.test_id).padStart(2, '0')}`,
  };

  const state = {
    books: [],
    index: [],
    testCache: new Map(),
    activeBook: 'all',
    activeTestKey: null,
    activePart: 1,
    mode: 'official',
    showScript: false,
    blindListening: false,
    filter: 'all',
    reviewMode: false,
    timerPaused: false,
    timerInterval: null,
    openScripts: new Set(),
    openExplanations: new Set(),
    attempt: null,
    scripts: {},
    audioTrackIndex: 0,
    lastAudioSave: 0,
    attemptDirtyLocal: false,
  };

  const els = {
    homeBtn: document.getElementById('home-btn'),
    testSelect: document.getElementById('test-select'),
    testControls: document.getElementById('test-controls'),
    modeSelect: document.getElementById('mode-select'),
    timerPill: document.querySelector('.timer-pill'),
    timerSection: document.getElementById('timer-section'),
    timerDisplay: document.getElementById('timer-display'),
    timerToggleBtn: document.getElementById('timer-toggle-btn'),
    scriptToggle: document.getElementById('script-toggle'),
    blindToggle: document.getElementById('blind-toggle'),
    paletteOpenBtn: document.getElementById('palette-open-btn'),
    mobilePaletteBtn: document.getElementById('mobile-palette-btn'),
    answeredCount: document.getElementById('answered-count'),
    submitBtn: document.getElementById('submit-btn'),
    sidebarSubmitBtn: document.getElementById('sidebar-submit-btn'),
    resetBtn: document.getElementById('reset-btn'),
    partNav: document.getElementById('part-nav'),
    partPills: Array.from(document.querySelectorAll('.pill-btn')),
    filterSelect: document.getElementById('filter-select'),
    overviewView: document.getElementById('overview-view'),
    bookTabs: document.getElementById('book-tabs'),
    testGrid: document.getElementById('test-grid'),
    historyContainer: document.getElementById('history-container'),
    clearHistoryBtn: document.getElementById('clear-history-btn'),
    exportBtn: document.getElementById('export-btn'),
    importInput: document.getElementById('import-input'),
    testView: document.getElementById('test-view'),
    missingBanner: document.getElementById('missing-banner'),
    reviewBanner: document.getElementById('review-banner'),
    partTitle: document.getElementById('part-title'),
    partSubtitle: document.getElementById('part-subtitle'),
    questionsContainer: document.getElementById('questions-container'),
    prevPartBtn: document.getElementById('prev-part-btn'),
    nextPartBtn: document.getElementById('next-part-btn'),
    prevPartFooterBtn: document.getElementById('prev-part-footer-btn'),
    nextPartFooterBtn: document.getElementById('next-part-footer-btn'),
    sidebarProgress: document.getElementById('sidebar-progress'),
    desktopPalette: document.getElementById('desktop-palette'),
    modalPalette: document.getElementById('modal-palette'),
    paletteDialog: document.getElementById('palette-dialog'),
    paletteCloseBtn: document.getElementById('palette-close-btn'),
    scoreDialog: document.getElementById('score-dialog'),
    scoreCloseBtn: document.getElementById('score-close-btn'),
    scoreBody: document.getElementById('score-body'),
    reviewModeBtn: document.getElementById('review-mode-btn'),
    scoreOverviewBtn: document.getElementById('score-overview-btn'),
    resetDialog: document.getElementById('reset-dialog'),
    audioBar: document.getElementById('audio-bar'),
    audioEl: document.getElementById('test-audio'),
    audioLabel: document.getElementById('audio-label'),
    audioTime: document.getElementById('audio-time'),
    audioPrevBtn: document.getElementById('audio-prev-btn'),
    audioPlayBtn: document.getElementById('audio-play-btn'),
    audioFwdBtn: document.getElementById('audio-fwd-btn'),
    audioBackBtn: document.getElementById('audio-back-btn'),
    audioNextBtn: document.getElementById('audio-next-btn'),
    audioSeek: document.getElementById('audio-seek'),
    audioRate: document.getElementById('audio-rate'),
  };

  function setupProgressiveFallbacks() {
    const header = document.querySelector('.site-header');
    if (header) {
      const updateHeaderHeight = () => {
        document.documentElement.style.setProperty('--header-height', `${Math.ceil(header.getBoundingClientRect().height)}px`);
      };
      updateHeaderHeight();
      if ('ResizeObserver' in window) {
        new ResizeObserver(updateHeaderHeight).observe(header);
      } else {
        window.addEventListener('resize', updateHeaderHeight);
      }
    }

    if (!('switch' in HTMLInputElement.prototype)) {
      document.documentElement.classList.add('no-native-switch');
      for (const sw of document.querySelectorAll('input[type="checkbox"][switch]')) {
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', String(sw.checked));
      }
    }

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => {
          pressedOutside = outside(e, dialog);
        });
        dialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && outside(e, dialog)) dialog.close();
        });
      }
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function isMissing(val) {
    return typeof val === 'string' && val.trim().startsWith('[missing');
  }

  function formatSec(totalSec) {
    const clamped = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(clamped / 3600);
    const m = Math.floor((clamped % 3600) / 60);
    const s = clamped % 60;
    if (h > 0) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function readJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJsonStorage(key, value, syncMode = 'debounced') {
    const serialized = JSON.stringify(value);
    try {
      localStorage.setItem(key, serialized);
    } catch {
      // Ignore quota errors gracefully
    }
    if (syncMode !== 'local' && window.toeicSync) {
      window.toeicSync.pushKey(key, serialized, { immediate: syncMode === 'immediate' });
    }
  }

  function defaultAttempt() {
    return {
      answers: {},
      eliminated: {},
      flags: [],
      listeningSeconds: LISTENING_TOTAL_SEC,
      readingSeconds: READING_TOTAL_SEC,
      audioTrackIndex: 0,
      audioTime: 0,
      submitted: false,
      scoreReport: null,
      updatedAt: null,
    };
  }

  function getTestMeta(testKey) {
    return state.index.find((m) => m.id === testKey) || null;
  }

  function normalizeTestKey(val) {
    if (!val && val !== 0) return null;
    const str = String(val);
    if (getTestMeta(str)) return str;
    if (/^\d+$/.test(str)) {
      const legacyKey = `hackers-3-test-${str.padStart(2, '0')}`;
      if (getTestMeta(legacyKey)) return legacyKey;
    }
    return null;
  }

  function getBookTitle(bookId) {
    const found = state.books.find((b) => b.id === bookId);
    if (found) return found.title;
    if (bookId === 'ets-2027') return 'ETS TOEIC 2027';
    if (bookId === 'ets-2026') return 'ETS TOEIC 2026';
    if (bookId === 'hackers-2') return 'Hackers TOEIC 2';
    return 'Hackers TOEIC 3';
  }

  function getShortBookLabel(bookId) {
    if (bookId === 'ets-2027') return 'ETS 2027';
    if (bookId === 'ets-2026') return 'ETS 2026';
    if (bookId === 'hackers-2') return 'Hackers 2';
    if (bookId === 'hackers-3') return 'Hackers 3';
    return getBookTitle(bookId);
  }

  function isMultiTrack(testData) {
    return Boolean(testData && Array.isArray(testData.audio_tracks) && testData.audio_tracks.length > 0);
  }

  function savePreferences() {
    writeJsonStorage(STORAGE.active, {
      activeBook: state.activeBook,
      activeTestKey: state.activeTestKey,
      activePart: state.activePart,
      mode: state.mode,
      showScript: state.showScript,
      blindListening: state.blindListening,
    });
  }

  function saveAttempt(syncMode = 'debounced') {
    if (!state.activeTestKey || !state.attempt) return;
    const meta = getTestMeta(state.activeTestKey);
    if (!meta) return;
    state.attempt.updatedAt = new Date().toISOString();
    state.attemptDirtyLocal = syncMode === 'local';
    writeJsonStorage(STORAGE.attempt(meta), state.attempt, syncMode);
  }

  function saveScripts() {
    if (!state.activeTestKey) return;
    const meta = getTestMeta(state.activeTestKey);
    if (!meta) return;
    writeJsonStorage(STORAGE.scripts(meta), state.scripts);
  }

  function getTestDir(testKey) {
    const meta = getTestMeta(testKey);
    if (meta && meta.base_dir) return meta.base_dir;
    return `extracted/test-${String(testKey).padStart(2, '0')}`;
  }

  function resolveImagePath(testKey, relPath) {
    return `${getTestDir(testKey)}/${relPath}`;
  }

  function shouldUseRemoteAudio() {
    const mode = new URLSearchParams(window.location.search).get('audio');
    if (mode === 'remote') return true;
    if (mode === 'local') return false;
    const host = window.location.hostname;
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]' && host !== '';
  }

  function getAudioReleaseBase(meta) {
    if (meta && meta.audio_release_base) return meta.audio_release_base.replace(/\/+$/, '');
    const book = meta ? state.books.find((b) => b.id === meta.book) : null;
    if (book && book.audio_release_base) return book.audio_release_base.replace(/\/+$/, '');
    return null;
  }

  function resolveAudioUrl(rawPath, meta) {
    if (!rawPath) return '';
    if (/^https?:\/\//i.test(rawPath)) return rawPath;
    if (!shouldUseRemoteAudio()) return encodeURI(rawPath);

    const releaseBase = getAudioReleaseBase(meta);
    if (!releaseBase) return encodeURI(rawPath);

    const useSingleAsset = Boolean(
      meta && meta.audio_asset && (!meta.audio_tracks_count || rawPath === meta.audio_file)
    );
    const assetName = useSingleAsset ? meta.audio_asset : rawPath.split('/').pop();
    return `${releaseBase}/${encodeURIComponent(assetName)}`;
  }

  function formatPassageContent(raw) {
    const lines = String(raw || '').split('\n');
    const chunks = [];
    let i = 0;

    const inlineFormat = (text) =>
      escapeHtml(text)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\[(\d{3})\]/g, '<mark class="blank-token">[$1]</mark>');

    while (i < lines.length) {
      const line = lines[i].trimEnd();
      if (line.trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].includes('---')) {
        const tableLines = [];
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          tableLines.push(lines[i].trim());
          i += 1;
        }
        const rows = tableLines
          .filter((l, idx) => !(idx === 1 && /^[\s|:-]+$/.test(l)))
          .map((l) =>
            l
              .replace(/^\|/, '')
              .replace(/\|$/, '')
              .split('|')
              .map((cell) => cell.trim())
          );
        if (rows.length > 0) {
          const head = rows[0].map((c) => `<th>${inlineFormat(c)}</th>`).join('');
          const body = rows
            .slice(1)
            .map((r) => `<tr>${r.map((c) => `<td>${inlineFormat(c)}</td>`).join('')}</tr>`)
            .join('');
          chunks.push(`<table class="passage-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
        }
        continue;
      }

      if (line.trim() === '') {
        i += 1;
        continue;
      }

      const paraLines = [];
      while (i < lines.length && lines[i].trim() !== '' && !lines[i].trim().startsWith('|')) {
        paraLines.push(inlineFormat(lines[i]));
        i += 1;
      }
      chunks.push(`<p>${paraLines.join('<br>')}</p>`);
    }

    return chunks.join('');
  }

  function collectAllQuestions(testData) {
    const items = [];
    for (const q of testData.listening.part1) {
      items.push({ part: 1, number: q.number, answer: q.answer, options: q.options, question: `Question ${q.number}` });
    }
    for (const q of testData.listening.part2) {
      items.push({ part: 2, number: q.number, answer: q.answer, options: q.options, question: `Question ${q.number}` });
    }
    for (const g of testData.listening.part3) {
      for (const q of g.questions) {
        items.push({ part: 3, number: q.number, answer: q.answer, options: q.options, question: q.question });
      }
    }
    for (const g of testData.listening.part4) {
      for (const q of g.questions) {
        items.push({ part: 4, number: q.number, answer: q.answer, options: q.options, question: q.question });
      }
    }
    for (const q of testData.reading.part5) {
      items.push({ part: 5, number: q.number, answer: q.answer, options: q.options, question: q.question });
    }
    for (const g of testData.reading.part6) {
      for (const q of g.questions) {
        items.push({ part: 6, number: q.number, answer: q.answer, options: q.options, question: q.question });
      }
    }
    for (const g of testData.reading.part7) {
      for (const q of g.questions) {
        items.push({ part: 7, number: q.number, answer: q.answer, options: q.options, question: q.question });
      }
    }
    return items;
  }

  function computeScoreReport(testData, attempt, meta) {
    const all = collectAllQuestions(testData);
    const partTotals = { 1: 6, 2: 25, 3: 39, 4: 30, 5: 30, 6: 16, 7: 54 };
    const partCorrect = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
    let listeningRaw = 0;
    let readingRaw = 0;
    let answered = 0;

    for (const item of all) {
      const chosen = attempt.answers[String(item.number)];
      if (chosen) answered += 1;
      if (chosen && chosen === item.answer) {
        partCorrect[item.part] += 1;
        if (item.part <= 4) listeningRaw += 1;
        else readingRaw += 1;
      }
    }

    const listeningScaled = LISTENING_SCALE[listeningRaw] ?? 5;
    const readingScaled = READING_SCALE[readingRaw] ?? 5;
    const totalScaled = listeningScaled + readingScaled;

    const listeningUsed = Math.max(0, LISTENING_TOTAL_SEC - attempt.listeningSeconds);
    const readingUsed = Math.max(0, READING_TOTAL_SEC - attempt.readingSeconds);

    return {
      testKey: meta.id,
      book: meta.book,
      bookTitle: getBookTitle(meta.book),
      testId: testData.test_id,
      title: testData.title,
      mode: state.mode,
      answered,
      listeningRaw,
      readingRaw,
      listeningScaled,
      readingScaled,
      totalScaled,
      partBreakdown: Object.keys(partTotals).map((p) => ({
        part: Number(p),
        correct: partCorrect[p],
        total: partTotals[p],
      })),
      elapsedSec: listeningUsed + readingUsed,
      submittedAt: new Date().toISOString(),
    };
  }

  async function loadTestData(testKey) {
    if (state.testCache.has(testKey)) return state.testCache.get(testKey);
    const res = await fetch(`${getTestDir(testKey)}/test.json`);
    if (!res.ok) throw new Error(`Failed to load ${testKey}`);
    const data = await res.json();
    state.testCache.set(testKey, data);
    return data;
  }

  function stopTimer() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  function updateTimerDisplay() {
    if (!state.attempt) return;
    const section = PART_META[state.activePart].section;
    const sec = section === 'listening' ? state.attempt.listeningSeconds : state.attempt.readingSeconds;

    els.timerSection.textContent = section === 'listening' ? 'Listening' : 'Reading';
    if (state.mode === 'practice') {
      els.timerDisplay.textContent = 'Untimed';
      els.timerToggleBtn.hidden = true;
      els.timerPill.classList.remove('is-warning');
    } else {
      els.timerDisplay.textContent = formatSec(sec);
      els.timerToggleBtn.hidden = state.attempt.submitted;
      els.timerToggleBtn.textContent = state.timerPaused ? 'Resume' : 'Pause';
      els.timerPill.classList.toggle('is-warning', sec <= 300 && !state.attempt.submitted);
    }
  }

  function startTimer() {
    stopTimer();
    updateTimerDisplay();
    if (!state.activeTestKey || !state.attempt || state.attempt.submitted || state.mode !== 'official') {
      return;
    }

    state.timerInterval = setInterval(() => {
      if (state.timerPaused || !state.attempt || state.attempt.submitted || state.mode !== 'official') return;

      const section = PART_META[state.activePart].section;
      if (section === 'listening') {
        if (state.attempt.listeningSeconds > 0) {
          state.attempt.listeningSeconds -= 1;
          saveAttempt('local');
          updateTimerDisplay();
        }
        if (state.attempt.listeningSeconds <= 0) {
          els.audioEl.pause();
          switchPart(5);
        }
      } else {
        if (state.attempt.readingSeconds > 0) {
          state.attempt.readingSeconds -= 1;
          saveAttempt('local');
          updateTimerDisplay();
        }
        if (state.attempt.readingSeconds <= 0) {
          submitCurrentTest(true);
        }
      }
    }, 1000);
  }

  function updateAudioPlayButtons() {
    const testData = state.activeTestKey ? state.testCache.get(state.activeTestKey) : null;
    if (!isMultiTrack(testData)) return;
    const activeTrack = testData.audio_tracks[state.audioTrackIndex];
    const activeKey = activeTrack ? activeTrack.key : null;
    const isPlaying = !els.audioEl.paused;
    for (const btn of els.questionsContainer.querySelectorAll('[data-play-track]')) {
      const isActive = btn.dataset.playTrack === activeKey;
      btn.classList.toggle('is-playing', isActive && isPlaying);
      btn.setAttribute('aria-pressed', String(isActive && isPlaying));
      btn.textContent = isActive && isPlaying ? 'Pause Audio' : 'Play Audio';
    }
  }

  function loadAudioTrack(idx, autoplay = false, resetTime = true) {
    const testData = state.activeTestKey ? state.testCache.get(state.activeTestKey) : null;
    if (!isMultiTrack(testData)) return;
    const meta = getTestMeta(state.activeTestKey);
    const tracks = testData.audio_tracks;
    const clamped = Math.max(0, Math.min(tracks.length - 1, idx));
    const track = tracks[clamped];

    state.audioTrackIndex = clamped;
    if (state.attempt) {
      state.attempt.audioTrackIndex = clamped;
      if (resetTime) state.attempt.audioTime = 0;
      saveAttempt();
    }

    const src = resolveAudioUrl(track.src, meta);
    if (els.audioEl.getAttribute('src') !== src) {
      els.audioEl.setAttribute('src', src);
      els.audioEl.load();
    } else if (resetTime) {
      els.audioEl.currentTime = 0;
    }

    els.audioLabel.textContent = `Test ${String(testData.test_id).padStart(2, '0')} · ${track.label} (${clamped + 1}/${tracks.length})`;
    els.audioPrevBtn.hidden = false;
    els.audioNextBtn.hidden = false;
    els.audioPrevBtn.disabled = clamped <= 0;
    els.audioNextBtn.disabled = clamped >= tracks.length - 1;
    els.audioPlayBtn.textContent = els.audioEl.paused ? 'Play' : 'Pause';
    updateAudioPlayButtons();

    if (autoplay) {
      els.audioEl.play().catch(() => {});
    }
  }

  function syncAudioForTest(testData, meta) {
    if (isMultiTrack(testData)) {
      const savedIdx = Number.isFinite(state.attempt?.audioTrackIndex) ? state.attempt.audioTrackIndex : 0;
      loadAudioTrack(savedIdx, false, false);
    } else {
      els.audioPrevBtn.hidden = true;
      els.audioNextBtn.hidden = true;
      const src = resolveAudioUrl(testData.audio_file, meta);
      if (els.audioEl.getAttribute('src') !== src) {
        els.audioEl.setAttribute('src', src);
        els.audioEl.load();
      }
      els.audioLabel.textContent = `${getShortBookLabel(meta.book)} · Test ${String(testData.test_id).padStart(2, '0')} Audio`;
      els.audioPlayBtn.textContent = els.audioEl.paused ? 'Play' : 'Pause';
    }
    updateAudioBarVisibility();
  }

  function updateAudioBarVisibility() {
    const show = Boolean(state.activeTestKey) && PART_META[state.activePart].section === 'listening';
    els.audioBar.hidden = !show;
  }

  function updateAnsweredBadge() {
    const count = state.attempt ? Object.keys(state.attempt.answers).length : 0;
    els.answeredCount.textContent = String(count);
    els.sidebarProgress.textContent = `${count}/200`;
  }

  function renderOverview(persistPrefs = true) {
    stopTimer();
    els.audioEl.pause();
    state.activeTestKey = null;
    if (persistPrefs) savePreferences();

    els.testSelect.value = 'overview';
    els.testControls.hidden = true;
    els.partNav.hidden = true;
    els.audioBar.hidden = true;
    els.testView.hidden = true;
    els.overviewView.hidden = false;

    if (els.bookTabs) {
      for (const btn of els.bookTabs.querySelectorAll('[data-book]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.book === state.activeBook));
      }
    }

    const history = readJsonStorage(STORAGE.history, []);
    const visibleTests = state.index.filter(
      (meta) => state.activeBook === 'all' || meta.book === state.activeBook
    );

    els.testGrid.innerHTML = visibleTests
      .map((meta) => {
        const attempt = readJsonStorage(STORAGE.attempt(meta), null);
        const answered = attempt ? Object.keys(attempt.answers || {}).length : 0;
        const testHist = history.filter((h) => {
          const hKey = h.testKey || `hackers-3-test-${String(h.testId).padStart(2, '0')}`;
          return hKey === meta.id;
        });
        const best = testHist.length ? Math.max(...testHist.map((h) => h.totalScaled)) : null;
        const last = testHist.length ? testHist[0].totalScaled : null;

        const notesList = Array.isArray(meta.missing_notes) ? meta.missing_notes : [];
        const notesText = notesList.join(' ');
        const hasNotes = notesList.length > 0;
        const isSimulated = hasNotes && /simulated/i.test(notesText);
        const isAiKey = hasNotes && /gemini|ai[- ]?verified|no official key/i.test(notesText);
        const statusBadge = !meta.complete
          ? '<span class="badge badge-warn">Partial PDF</span>'
          : isSimulated
            ? '<span class="badge badge-accent">Complete (Simulated)</span>'
            : isAiKey
              ? '<span class="badge badge-accent">Complete (AI Key)</span>'
              : '<span class="badge badge-success">Complete</span>';

        const bookBadgeClass =
          meta.book === 'ets-2027'
            ? 'badge book-badge is-ets27'
            : meta.book === 'ets-2026'
              ? 'badge book-badge is-ets'
              : meta.book === 'hackers-2'
                ? 'badge book-badge is-h2'
                : 'badge book-badge';
        const bookBadge = `<span class="${bookBadgeClass}">${escapeHtml(getBookTitle(meta.book))}</span>`;

        const missingHtml = !hasNotes
          ? ''
          : isSimulated
            ? `<div class="muted-text" style="font-size:0.78rem;">Includes simulated Q1-2, Q65-70, Q71-82 generated from script.md.</div>`
            : `<div class="muted-text" style="font-size:0.78rem;">${escapeHtml(notesText)}</div>`;

        const primaryLabel = attempt && attempt.submitted
          ? 'Review Test'
          : answered > 0
            ? 'Resume Test'
            : 'Start Test';

        const audioMeta = meta.audio_tracks_count
          ? `${meta.audio_tracks_count} tracks`
          : `${meta.image_count} imgs`;

        return `
          <article class="test-card">
            <div class="test-card-head">
              <div>
                ${bookBadge}
                <h2 style="margin-top:0.35rem;">Test ${String(meta.test_id).padStart(2, '0')}</h2>
              </div>
              ${statusBadge}
            </div>
            <div class="test-card-meta">
              <div><span class="muted-text">Progress</span><strong>${answered} / 200</strong></div>
              <div><span class="muted-text">Best Score</span><strong>${best !== null ? `${best} / 990` : '--'}</strong></div>
              <div><span class="muted-text">Last Score</span><strong>${last !== null ? `${last} / 990` : '--'}</strong></div>
              <div><span class="muted-text">${meta.audio_tracks_count ? 'Audio' : 'Images'}</span><strong>${audioMeta}</strong></div>
            </div>
            ${missingHtml}
            <div class="test-card-actions">
              <button type="button" class="btn btn-primary btn-sm" data-open-test="${escapeHtml(meta.id)}">${primaryLabel}</button>
              ${answered > 0 ? `<button type="button" class="btn btn-outline btn-sm" data-clear-test="${escapeHtml(meta.id)}">Reset</button>` : ''}
            </div>
          </article>
        `;
      })
      .join('');

    if (history.length === 0) {
      els.historyContainer.innerHTML = '<p class="muted-text">No submitted tests yet. Open any test and click Submit &amp; Score to record a score.</p>';
    } else {
      const rows = history
        .slice(0, 30)
        .map((h) => {
          const dt = new Date(h.submittedAt).toLocaleString();
          const bookLabel = getShortBookLabel(h.book || 'hackers-3');
          return `
            <tr>
              <td>${escapeHtml(bookLabel)} &middot; Test ${String(h.testId).padStart(2, '0')}</td>
              <td>${h.mode === 'official' ? 'Official Timed' : 'Practice'}</td>
              <td>${h.listeningScaled} (${h.listeningRaw}/100)</td>
              <td>${h.readingScaled} (${h.readingRaw}/100)</td>
              <td><strong>${h.totalScaled} / 990</strong></td>
              <td>${formatSec(h.elapsedSec)}</td>
              <td>${escapeHtml(dt)}</td>
            </tr>
          `;
        })
        .join('');
      els.historyContainer.innerHTML = `
        <table class="data-table">
          <thead>
            <tr>
              <th>Test</th>
              <th>Mode</th>
              <th>Listening</th>
              <th>Reading</th>
              <th>Total</th>
              <th>Time</th>
              <th>Submitted</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    }
  }

  function renderPalette() {
    if (!state.activeTestKey) return;
    const testData = state.testCache.get(state.activeTestKey);
    if (!testData) return;

    const all = collectAllQuestions(testData);
    const flaggedSet = new Set(state.attempt.flags || []);
    const showGrades = state.reviewMode || state.attempt.submitted;

    const partsHtml = Object.entries(PART_META)
      .map(([pKey, meta]) => {
        const pNum = Number(pKey);
        const cells = all
          .filter((q) => q.part === pNum)
          .map((q) => {
            const chosen = state.attempt.answers[String(q.number)];
            const classes = ['palette-cell'];
            if (showGrades && chosen) {
              classes.push(chosen === q.answer ? 'is-correct' : 'is-wrong');
            } else if (chosen) {
              classes.push('is-answered');
            }
            if (flaggedSet.has(q.number)) classes.push('is-flagged');
            return `<button type="button" class="${classes.join(' ')}" data-jump-part="${pNum}" data-jump-q="${q.number}">${q.number}</button>`;
          })
          .join('');

        return `
          <div>
            <h3 class="palette-part-title">Part ${pNum} (${meta.range[0]}-${meta.range[1]})</h3>
            <div class="palette-grid">${cells}</div>
          </div>
        `;
      })
      .join('');

    els.desktopPalette.innerHTML = partsHtml;
    els.modalPalette.innerHTML = partsHtml;
  }

  function shouldShowQuestion(qObj) {
    const num = qObj.number;
    const chosen = state.attempt.answers[String(num)];
    const flagged = (state.attempt.flags || []).includes(num);

    if (state.filter === 'unanswered') return !chosen;
    if (state.filter === 'flagged') return flagged;
    if (state.filter === 'incorrect') return Boolean(chosen && chosen !== qObj.answer);
    return true;
  }

  function renderOptionButtons(qObj, hideText = false) {
    const num = qObj.number;
    const chosen = state.attempt.answers[String(num)];
    const elimList = (state.attempt.eliminated && state.attempt.eliminated[String(num)]) || [];
    const showGrades = state.reviewMode || state.attempt.submitted;
    const disabled = state.attempt.submitted;

    return Object.entries(qObj.options)
      .map(([key, text]) => {
        const isElim = elimList.includes(key);
        const classes = ['option-btn'];
        if (chosen === key) classes.push('is-selected');
        if (isElim) classes.push('is-eliminated');
        if (showGrades) {
          if (key === qObj.answer) classes.push('is-correct');
          else if (chosen === key && chosen !== qObj.answer) classes.push('is-wrong');
        }
        const label = hideText ? `(${key})` : isMissing(text) ? `(${key}) [missing in source PDF]` : escapeHtml(text);
        return `
          <div class="option-row">
            <button type="button" class="${classes.join(' ')}" data-q="${num}" data-opt="${key}" title="Left-click to select, right-click to cross out" ${disabled ? 'disabled' : ''}>
              <span class="option-key">${key}</span>
              <span class="option-label">${label}</span>
            </button>
            <button type="button" class="strike-btn ${isElim ? 'is-active' : ''}" data-strike-q="${num}" data-strike-opt="${key}" aria-label="Cross out option ${key}" aria-pressed="${isElim}" title="${isElim ? 'Restore option' : 'Cross out option'}" ${disabled ? 'disabled' : ''}>&times;</button>
          </div>
        `;
      })
      .join('');
  }

  function formatScriptText(rawScript) {
    const lines = String(rawScript || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      return '<p class="muted-text" style="margin:0;">No script available.</p>';
    }
    return lines
      .map((line) => {
        const speakerMatch = line.match(/^((?:Man|Woman|Speaker)(?:\s*\d+)?(?:\s*\([^)]+\))?:)\s*(.*)$/);
        if (speakerMatch) {
          return `<p class="script-line"><strong>${escapeHtml(speakerMatch[1])}</strong> ${escapeHtml(speakerMatch[2])}</p>`;
        }
        const optMatch = line.match(/^(\([A-D]\))\s*(.*)$/);
        if (optMatch) {
          return `<p class="script-line"><strong>${escapeHtml(optMatch[1])}</strong> ${escapeHtml(optMatch[2])}</p>`;
        }
        return `<p class="script-line">${escapeHtml(line)}</p>`;
      })
      .join('');
  }

  function renderScriptPanel(scriptKey, title, rawScript) {
    const isOpen = state.showScript || state.openScripts.has(scriptKey);
    if (!isOpen) return '';

    return `
      <div class="script-panel">
        <div class="script-panel-head">
          <h3>Script &mdash; ${escapeHtml(title)}</h3>
        </div>
        <div class="script-lines">${formatScriptText(rawScript)}</div>
      </div>
    `;
  }

  function renderExplanationBlock(qObj) {
    const qNum = qObj.number;
    const isOpen = state.openExplanations.has(qNum);
    const simBadge = qObj.simulated ? '<span class="badge badge-warn">Simulated from script</span>' : '';
    const panelHtml = isOpen
      ? `
        <div class="explanation-panel" id="explain-${qNum}">
          <div class="explanation-head">
            <span class="badge badge-accent">Answer: ${escapeHtml(qObj.answer)}</span>
            ${simBadge}
          </div>
          <p class="explanation-text">${escapeHtml(qObj.explanation || 'No explanation available.')}</p>
        </div>
      `
      : '';

    return `
      <div class="q-footer">
        <button type="button" class="btn btn-outline btn-xs explain-toggle-btn" data-toggle-explain="${qNum}" aria-expanded="${isOpen}">
          ${isOpen ? 'Hide Explanation' : 'Show Explanation'}
        </button>
        ${!isOpen ? simBadge : ''}
      </div>
      ${panelHtml}
    `;
  }

  function renderTrackButton(trackKey, testData) {
    if (!trackKey || !isMultiTrack(testData)) return '';
    const activeTrack = testData.audio_tracks[state.audioTrackIndex];
    const isActive = activeTrack && activeTrack.key === trackKey;
    const isPlaying = isActive && !els.audioEl.paused;
    return `<button type="button" class="btn btn-outline btn-xs audio-track-btn${isPlaying ? ' is-playing' : ''}" data-play-track="${escapeHtml(trackKey)}" aria-pressed="${isPlaying}">${isPlaying ? 'Pause Audio' : 'Play Audio'}</button>`;
  }

  function renderQuestionHeader(qNum, promptHtml, scriptKey = null, trackKey = null, testData = null) {
    const isFlagged = (state.attempt.flags || []).includes(qNum);
    const trackBtn = renderTrackButton(trackKey, testData);
    const scriptBtn = scriptKey
      ? `<button type="button" class="btn btn-outline btn-xs" data-toggle-script="${escapeHtml(scriptKey)}">${state.showScript || state.openScripts.has(scriptKey) ? 'Hide Script' : 'Show Script'}</button>`
      : '';
    return `
      <div class="q-head">
        <p class="q-prompt"><span class="q-num">${qNum}.</span> ${promptHtml}</p>
        <div class="q-actions">
          ${trackBtn}
          ${scriptBtn}
          <button type="button" class="flag-btn ${isFlagged ? 'is-flagged' : ''}" data-flag="${qNum}">
            ${isFlagged ? 'Flagged' : 'Flag'}
          </button>
        </div>
      </div>
    `;
  }

  function renderActivePart() {
    const testData = state.testCache.get(state.activeTestKey);
    if (!testData) return;

    const meta = PART_META[state.activePart];
    els.partTitle.textContent = meta.title;
    els.partSubtitle.textContent = meta.subtitle;

    for (const pill of els.partPills) {
      const pNum = Number(pill.dataset.part);
      pill.classList.toggle('is-active', pNum === state.activePart);
    }

    const disablePrev = state.activePart === 1;
    const disableNext = state.activePart === 7;
    els.prevPartBtn.disabled = disablePrev;
    els.prevPartFooterBtn.disabled = disablePrev;
    els.nextPartBtn.disabled = disableNext;
    els.nextPartFooterBtn.disabled = disableNext;

    const noteText = Array.isArray(testData.missing_notes) ? testData.missing_notes.join(' ') : '';
    const isAiKeyNote = /gemini|ai[- ]?verified|no official key/i.test(noteText);
    if (noteText && (isAiKeyNote || state.activePart <= 4)) {
      els.missingBanner.hidden = false;
      const label = isAiKeyNote ? 'Answer Key Notice:' : 'Source PDF Notice:';
      els.missingBanner.innerHTML = `<strong>${label}</strong> ${escapeHtml(noteText)}`;
    } else {
      els.missingBanner.hidden = true;
    }

    if (state.attempt.submitted && state.attempt.scoreReport) {
      const sr = state.attempt.scoreReport;
      els.reviewBanner.hidden = false;
      els.reviewBanner.innerHTML = `
        <span><strong>Review Mode:</strong> Score ${sr.totalScaled}/990 (Listening ${sr.listeningScaled}, Reading ${sr.readingScaled})</span>
        <button type="button" class="btn btn-outline btn-sm" id="open-score-banner-btn">View Score Report</button>
      `;
    } else {
      els.reviewBanner.hidden = true;
    }

    const incorrectOpt = els.filterSelect.querySelector('option[value="incorrect"]');
    incorrectOpt.disabled = !(state.attempt.submitted || state.reviewMode);
    if (incorrectOpt.disabled && state.filter === 'incorrect') {
      state.filter = 'all';
      els.filterSelect.value = 'all';
    }

    let html = '';

    if (state.activePart === 1) {
      const cards = testData.listening.part1
        .filter(shouldShowQuestion)
        .map((q) => {
          const key = `q${q.number}`;
          const imgHtml = isMissing(q.image)
            ? `<div class="missing-box">Photograph ${escapeHtml(q.image)} — official answer key preserved. Select an option to grade.</div>`
            : `<img class="part1-image" src="${escapeHtml(resolveImagePath(state.activeTestKey, q.image))}" alt="Part 1 Question ${q.number}">`;

          const scriptHtml = renderScriptPanel(key, `Question ${q.number}`, q.script || q.transcript || '');

          return `
            <article class="question-card" id="question-${q.number}">
              ${renderQuestionHeader(q.number, 'Listen to the four statements for this photograph.', key, key, testData)}
              ${imgHtml}
              <div class="options-list">${renderOptionButtons(q, false)}</div>
              ${scriptHtml}
              ${renderExplanationBlock(q)}
            </article>
          `;
        });
      html = cards.join('');
    } else if (state.activePart === 2) {
      const cards = testData.listening.part2
        .filter(shouldShowQuestion)
        .map((q) => {
          const key = `q${q.number}`;
          const scriptHtml = renderScriptPanel(key, `Question ${q.number}`, q.script || q.transcript || '');
          return `
            <article class="question-card" id="question-${q.number}">
              ${renderQuestionHeader(q.number, 'Listen to the question or statement and select the best response.', key, key, testData)}
              <div class="options-list">${renderOptionButtons(q, false)}</div>
              ${scriptHtml}
              ${renderExplanationBlock(q)}
            </article>
          `;
        });
      html = cards.join('');
    } else if (state.activePart === 3 || state.activePart === 4) {
      const groups = state.activePart === 3 ? testData.listening.part3 : testData.listening.part4;
      const cards = groups
        .filter((g) => g.questions.some(shouldShowQuestion))
        .map((g) => {
          const scriptKey = g.group_id;
          const groupScriptVisible = state.showScript || state.openScripts.has(scriptKey);
          const hideText = state.blindListening && !groupScriptVisible;
          const visibleQs = g.questions.filter(shouldShowQuestion);

          let leftPane = '';
          if (g.image) {
            leftPane = isMissing(g.image)
              ? `<div class="passage-pane"><div class="missing-box">Graphic ${escapeHtml(g.image)} — official answers preserved.</div></div>`
              : `<div class="passage-pane"><div class="graphic-frame"><img src="${escapeHtml(resolveImagePath(state.activeTestKey, g.image))}" alt="Listening ${escapeHtml(g.group_id)} graphic"></div></div>`;
          }

          const qHtml = visibleQs
            .map((q) => {
              const prompt = hideText
                ? '<span class="muted-text">[Blind mode active — enable Listening Script or Show Script to view prompt]</span>'
                : isMissing(q.question)
                  ? `<span class="muted-text">${escapeHtml(q.question)}</span>`
                  : escapeHtml(q.question);
              return `
                <div class="q-item" id="question-${q.number}">
                  ${renderQuestionHeader(q.number, prompt, null)}
                  <div class="options-list">${renderOptionButtons(q, hideText)}</div>
                  ${renderExplanationBlock(q)}
                </div>
              `;
            })
            .join('');

          const scriptHtml = renderScriptPanel(
            scriptKey,
            `Questions ${g.group_id.replace('q', '')}`,
            g.script || g.transcript || ''
          );

          const groupTrackBtn = renderTrackButton(g.group_id, testData);

          return `
            <article class="group-card">
              <div class="group-directions">
                <span>Questions ${escapeHtml(g.group_id.replace('q', ''))} ${g.simulated ? '<span class="badge badge-warn">Simulated from script</span>' : ''}</span>
                <div class="q-actions">
                  ${groupTrackBtn}
                  <button type="button" class="btn btn-outline btn-xs" data-toggle-script="${escapeHtml(scriptKey)}">
                    ${groupScriptVisible ? 'Hide Script' : 'Show Script'}
                  </button>
                </div>
              </div>
              <div class="split-pane ${leftPane ? 'has-left' : ''}">
                ${leftPane}
                <div class="questions-pane">${qHtml}</div>
              </div>
              ${scriptHtml}
            </article>
          `;
        });
      html = cards.join('');
    } else if (state.activePart === 5) {
      const cards = testData.reading.part5
        .filter(shouldShowQuestion)
        .map((q) => `
          <article class="question-card" id="question-${q.number}">
            ${renderQuestionHeader(q.number, escapeHtml(q.question))}
            <div class="options-list">${renderOptionButtons(q, false)}</div>
            ${renderExplanationBlock(q)}
          </article>
        `);
      html = cards.join('');
    } else if (state.activePart === 6) {
      const cards = testData.reading.part6
        .filter((g) => g.questions.some(shouldShowQuestion))
        .map((g) => {
          const paneKey = `${state.activeTestKey}-p6-${g.questions[0]?.number ?? ''}`;
          const passageHtml = isMissing(g.passage)
            ? `<div class="missing-box">${escapeHtml(g.passage)}</div>`
            : `<div class="passage-box"><div class="passage-body">${formatPassageContent(g.passage)}</div></div>`;
          const qsHtml = g.questions
            .filter(shouldShowQuestion)
            .map((q) => `
              <div class="q-item" id="question-${q.number}">
                ${renderQuestionHeader(q.number, `Blank ${escapeHtml(q.question)}`)}
                <div class="options-list">${renderOptionButtons(q, false)}</div>
                ${renderExplanationBlock(q)}
              </div>
            `)
            .join('');
          return `
            <article class="group-card">
              <div class="group-directions"><span>${escapeHtml(g.directions)}</span></div>
              <div class="split-pane has-left">
                <div class="passage-pane is-scrollable" data-passage-key="${escapeHtml(paneKey)}">${passageHtml}</div>
                <div class="questions-pane">${qsHtml}</div>
              </div>
            </article>
          `;
        });
      html = cards.join('');
    } else if (state.activePart === 7) {
      const cards = testData.reading.part7
        .filter((g) => g.questions.some(shouldShowQuestion))
        .map((g) => {
          const paneKey = `${state.activeTestKey}-p7-${g.questions[0]?.number ?? ''}`;
          const passagesHtml = g.passages
            .map((p) => `
              <div class="passage-box">
                <div class="passage-box-header">
                  <h3 class="passage-title">${escapeHtml(p.title || p.type)}</h3>
                  <span class="badge">${escapeHtml(p.type)}</span>
                </div>
                <div class="passage-body">${formatPassageContent(p.content)}</div>
              </div>
            `)
            .join('');
          const qsHtml = g.questions
            .filter(shouldShowQuestion)
            .map((q) => `
              <div class="q-item" id="question-${q.number}">
                ${renderQuestionHeader(q.number, escapeHtml(q.question))}
                <div class="options-list">${renderOptionButtons(q, false)}</div>
                ${renderExplanationBlock(q)}
              </div>
            `)
            .join('');
          return `
            <article class="group-card">
              <div class="group-directions"><span>${escapeHtml(g.directions)}</span></div>
              <div class="split-pane has-left">
                <div class="passage-pane is-scrollable" data-passage-key="${escapeHtml(paneKey)}">${passagesHtml}</div>
                <div class="questions-pane">${qsHtml}</div>
              </div>
            </article>
          `;
        });
      html = cards.join('');
    }

    if (!html) {
      html = `<div class="question-card"><p class="muted-text" style="margin:0;">No questions in Part ${state.activePart} match the current filter (${escapeHtml(state.filter)}).</p></div>`;
    }

    const savedPaneScroll = new Map();
    for (const pane of els.questionsContainer.querySelectorAll('.passage-pane.is-scrollable[data-passage-key]')) {
      if (pane.scrollTop > 0) {
        savedPaneScroll.set(pane.dataset.passageKey, pane.scrollTop);
      }
    }

    let focusSelector = null;
    const activeEl = document.activeElement;
    if (activeEl && els.questionsContainer.contains(activeEl)) {
      if (activeEl.dataset.opt && activeEl.dataset.q) {
        focusSelector = `[data-q="${CSS.escape(activeEl.dataset.q)}"][data-opt="${CSS.escape(activeEl.dataset.opt)}"]`;
      } else if (activeEl.dataset.strikeOpt && activeEl.dataset.strikeQ) {
        focusSelector = `[data-strike-q="${CSS.escape(activeEl.dataset.strikeQ)}"][data-strike-opt="${CSS.escape(activeEl.dataset.strikeOpt)}"]`;
      } else if (activeEl.dataset.flag) {
        focusSelector = `[data-flag="${CSS.escape(activeEl.dataset.flag)}"]`;
      } else if (activeEl.dataset.toggleExplain) {
        focusSelector = `[data-toggle-explain="${CSS.escape(activeEl.dataset.toggleExplain)}"]`;
      } else if (activeEl.dataset.toggleScript) {
        focusSelector = `[data-toggle-script="${CSS.escape(activeEl.dataset.toggleScript)}"]`;
      }
    }

    els.questionsContainer.innerHTML = html;

    if (savedPaneScroll.size > 0) {
      for (const pane of els.questionsContainer.querySelectorAll('.passage-pane.is-scrollable[data-passage-key]')) {
        const top = savedPaneScroll.get(pane.dataset.passageKey);
        if (top !== undefined) pane.scrollTop = top;
      }
    }

    if (focusSelector) {
      const nextFocus = els.questionsContainer.querySelector(focusSelector);
      if (nextFocus) nextFocus.focus({ preventScroll: true });
    }

    const bannerBtn = document.getElementById('open-score-banner-btn');
    if (bannerBtn) {
      bannerBtn.addEventListener('click', () => openScoreReport(state.attempt.scoreReport));
    }
  }

  async function openTest(testKey, part = 1) {
    const resolvedKey = normalizeTestKey(testKey);
    const meta = getTestMeta(resolvedKey);
    if (!meta) {
      renderOverview();
      return;
    }
    try {
      const testData = await loadTestData(resolvedKey);
      state.activeTestKey = resolvedKey;
      state.activePart = part;
      state.attempt = readJsonStorage(STORAGE.attempt(meta), defaultAttempt());
      if (
        state.attempt.listeningSeconds === 45 * 60 &&
        !state.attempt.submitted &&
        Object.keys(state.attempt.answers || {}).length === 0
      ) {
        state.attempt.listeningSeconds = LISTENING_TOTAL_SEC;
      }
      state.attempt.eliminated = state.attempt.eliminated || {};
      state.audioTrackIndex = Number.isFinite(state.attempt.audioTrackIndex) ? state.attempt.audioTrackIndex : 0;
      state.scripts = readJsonStorage(STORAGE.scripts(meta), {});
      state.reviewMode = Boolean(state.attempt.submitted);
      state.timerPaused = false;
      state.openScripts.clear();
      state.openExplanations.clear();
      savePreferences();

      els.testSelect.value = resolvedKey;
      els.modeSelect.value = state.mode;
      els.scriptToggle.checked = state.showScript;
      els.blindToggle.checked = state.blindListening;

      els.overviewView.hidden = true;
      els.testView.hidden = false;
      els.testControls.hidden = false;
      els.partNav.hidden = false;

      syncAudioForTest(testData, meta);
      updateAnsweredBadge();
      renderPalette();
      renderActivePart();
      startTimer();
    } catch (err) {
      alert(`Could not load ${meta.title || resolvedKey}: ${err.message}`);
    }
  }

  function switchPart(partNum, scrollQuestion = null) {
    if (!state.activeTestKey || partNum < 1 || partNum > 7) return;
    state.activePart = partNum;
    savePreferences();
    updateAudioBarVisibility();
    updateTimerDisplay();
    renderActivePart();

    if (scrollQuestion) {
      const target = document.getElementById(`question-${scrollQuestion}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openScoreReport(report) {
    if (!report) return;
    const partRows = report.partBreakdown
      .map((row) => {
        const pct = Math.round((row.correct / row.total) * 100);
        return `
          <tr>
            <td>Part ${row.part}</td>
            <td>${row.correct} / ${row.total}</td>
            <td>${pct}%</td>
          </tr>
        `;
      })
      .join('');

    els.scoreBody.innerHTML = `
      <div class="score-summary-grid">
        <div class="score-tile is-total">
          <div class="score-tile-label">Total Score</div>
          <div class="score-tile-value">${report.totalScaled} <span style="font-size:0.9rem;font-weight:500;">/ 990</span></div>
          <div class="score-tile-sub">Answered ${report.answered} / 200</div>
        </div>
        <div class="score-tile">
          <div class="score-tile-label">Listening</div>
          <div class="score-tile-value">${report.listeningScaled} <span style="font-size:0.9rem;font-weight:500;">/ 495</span></div>
          <div class="score-tile-sub">${report.listeningRaw} / 100 correct</div>
        </div>
        <div class="score-tile">
          <div class="score-tile-label">Reading</div>
          <div class="score-tile-value">${report.readingScaled} <span style="font-size:0.9rem;font-weight:500;">/ 495</span></div>
          <div class="score-tile-sub">${report.readingRaw} / 100 correct</div>
        </div>
      </div>
      <p class="muted-text" style="margin:0 0 0.75rem;font-size:0.85rem;">
        Mode: ${report.mode === 'official' ? 'Official Timed' : 'Practice'} | Time recorded: ${formatSec(report.elapsedSec)}
      </p>
      <table class="data-table">
        <thead>
          <tr><th>Section Part</th><th>Correct</th><th>Accuracy</th></tr>
        </thead>
        <tbody>${partRows}</tbody>
      </table>
    `;
    els.scoreDialog.showModal();
  }

  function submitCurrentTest(autoSubmitted = false) {
    if (!state.activeTestKey || !state.attempt) return;
    const testData = state.testCache.get(state.activeTestKey);
    const meta = getTestMeta(state.activeTestKey);
    if (!testData || !meta) return;

    stopTimer();
    els.audioEl.pause();
    const report = computeScoreReport(testData, state.attempt, meta);
    state.attempt.submitted = true;
    state.attempt.scoreReport = report;
    state.reviewMode = true;
    saveAttempt('immediate');

    const history = readJsonStorage(STORAGE.history, []);
    history.unshift({ ...report, autoSubmitted });
    writeJsonStorage(STORAGE.history, history.slice(0, 100), 'immediate');

    updateTimerDisplay();
    renderPalette();
    renderActivePart();
    openScoreReport(report);
  }

  function bindEvents() {
    els.homeBtn.addEventListener('click', renderOverview);

    if (els.bookTabs) {
      els.bookTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-book]');
        if (!btn) return;
        state.activeBook = btn.dataset.book;
        savePreferences();
        renderOverview();
      });
    }

    els.testSelect.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === 'overview') renderOverview();
      else openTest(val, 1);
    });

    els.modeSelect.addEventListener('change', (e) => {
      state.mode = e.target.value;
      savePreferences();
      startTimer();
    });

    els.timerToggleBtn.addEventListener('click', () => {
      state.timerPaused = !state.timerPaused;
      if (state.timerPaused && state.attemptDirtyLocal) {
        saveAttempt('debounced');
      }
      updateTimerDisplay();
    });

    els.scriptToggle.addEventListener('change', (e) => {
      state.showScript = Boolean(e.target.checked);
      if (e.target.hasAttribute('role')) {
        e.target.setAttribute('aria-checked', String(state.showScript));
      }
      savePreferences();
      renderActivePart();
    });

    els.blindToggle.addEventListener('change', (e) => {
      state.blindListening = Boolean(e.target.checked);
      savePreferences();
      renderActivePart();
    });

    els.filterSelect.addEventListener('change', (e) => {
      state.filter = e.target.value;
      renderActivePart();
    });

    for (const pill of els.partPills) {
      pill.addEventListener('click', () => switchPart(Number(pill.dataset.part)));
    }

    const goPrev = () => switchPart(state.activePart - 1);
    const goNext = () => switchPart(state.activePart + 1);
    els.prevPartBtn.addEventListener('click', goPrev);
    els.prevPartFooterBtn.addEventListener('click', goPrev);
    els.nextPartBtn.addEventListener('click', goNext);
    els.nextPartFooterBtn.addEventListener('click', goNext);

    function toggleEliminated(qNum, opt) {
      if (!state.attempt || state.attempt.submitted) return;
      state.attempt.eliminated = state.attempt.eliminated || {};
      const list = state.attempt.eliminated[qNum] || [];
      if (list.includes(opt)) {
        state.attempt.eliminated[qNum] = list.filter((x) => x !== opt);
        if (state.attempt.eliminated[qNum].length === 0) {
          delete state.attempt.eliminated[qNum];
        }
      } else {
        state.attempt.eliminated[qNum] = [...list, opt];
        if (state.attempt.answers[qNum] === opt) {
          delete state.attempt.answers[qNum];
          updateAnsweredBadge();
          renderPalette();
        }
      }
      saveAttempt();
      renderActivePart();
    }

    els.questionsContainer.addEventListener('click', (e) => {
      const strikeBtn = e.target.closest('[data-strike-opt]');
      if (strikeBtn && !state.attempt.submitted) {
        toggleEliminated(String(strikeBtn.dataset.strikeQ), strikeBtn.dataset.strikeOpt);
        return;
      }

      const optBtn = e.target.closest('[data-opt]');
      if (optBtn && !state.attempt.submitted) {
        const qNum = String(optBtn.dataset.q);
        const opt = optBtn.dataset.opt;
        if (state.attempt.answers[qNum] === opt) {
          delete state.attempt.answers[qNum];
        } else {
          state.attempt.answers[qNum] = opt;
          if (state.attempt.eliminated && Array.isArray(state.attempt.eliminated[qNum])) {
            state.attempt.eliminated[qNum] = state.attempt.eliminated[qNum].filter((x) => x !== opt);
            if (state.attempt.eliminated[qNum].length === 0) {
              delete state.attempt.eliminated[qNum];
            }
          }
        }
        saveAttempt();
        updateAnsweredBadge();
        renderPalette();
        renderActivePart();
        return;
      }

      const flagBtn = e.target.closest('[data-flag]');
      if (flagBtn) {
        const qNum = Number(flagBtn.dataset.flag);
        const flags = new Set(state.attempt.flags || []);
        if (flags.has(qNum)) flags.delete(qNum);
        else flags.add(qNum);
        state.attempt.flags = Array.from(flags).sort((a, b) => a - b);
        saveAttempt();
        renderPalette();
        renderActivePart();
        return;
      }

      const playTrackBtn = e.target.closest('[data-play-track]');
      if (playTrackBtn) {
        const testData = state.activeTestKey ? state.testCache.get(state.activeTestKey) : null;
        const meta = getTestMeta(state.activeTestKey);
        if (isMultiTrack(testData)) {
          const trackKey = playTrackBtn.dataset.playTrack;
          const idx = testData.audio_tracks.findIndex((t) => t.key === trackKey);
          if (idx >= 0) {
            const track = testData.audio_tracks[idx];
            if (state.audioTrackIndex === idx && els.audioEl.getAttribute('src') === resolveAudioUrl(track.src, meta)) {
              if (els.audioEl.paused) els.audioEl.play().catch(() => {});
              else els.audioEl.pause();
            } else {
              loadAudioTrack(idx, true, true);
            }
          }
        }
        return;
      }

      const scriptBtn = e.target.closest('[data-toggle-script]');
      if (scriptBtn) {
        const key = scriptBtn.dataset.toggleScript;
        if (state.openScripts.has(key)) state.openScripts.delete(key);
        else state.openScripts.add(key);
        renderActivePart();
        return;
      }

      const explainBtn = e.target.closest('[data-toggle-explain]');
      if (explainBtn) {
        const qNum = Number(explainBtn.dataset.toggleExplain);
        if (state.openExplanations.has(qNum)) state.openExplanations.delete(qNum);
        else state.openExplanations.add(qNum);
        renderActivePart();
      }
    });

    els.questionsContainer.addEventListener('contextmenu', (e) => {
      const optBtn = e.target.closest('[data-opt]');
      if (!optBtn || state.attempt.submitted) return;
      e.preventDefault();
      toggleEliminated(String(optBtn.dataset.q), optBtn.dataset.opt);
    });

    const handlePaletteJump = (e) => {
      const cell = e.target.closest('[data-jump-part]');
      if (!cell) return;
      const part = Number(cell.dataset.jumpPart);
      const qNum = Number(cell.dataset.jumpQ);
      if (els.paletteDialog.open) els.paletteDialog.close();
      switchPart(part, qNum);
    };
    els.desktopPalette.addEventListener('click', handlePaletteJump);
    els.modalPalette.addEventListener('click', handlePaletteJump);

    els.paletteOpenBtn.addEventListener('click', () => els.paletteDialog.showModal());
    els.mobilePaletteBtn.addEventListener('click', () => els.paletteDialog.showModal());
    els.paletteCloseBtn.addEventListener('click', () => els.paletteDialog.close());

    els.submitBtn.addEventListener('click', () => submitCurrentTest(false));
    els.sidebarSubmitBtn.addEventListener('click', () => submitCurrentTest(false));
    els.scoreCloseBtn.addEventListener('click', () => els.scoreDialog.close());
    els.reviewModeBtn.addEventListener('click', () => {
      state.reviewMode = true;
      els.scoreDialog.close();
      renderActivePart();
    });
    els.scoreOverviewBtn.addEventListener('click', () => {
      els.scoreDialog.close();
      renderOverview();
    });

    els.resetBtn.addEventListener('click', () => els.resetDialog.showModal());
    els.resetDialog.addEventListener('close', () => {
      const choice = els.resetDialog.returnValue;
      els.resetDialog.returnValue = '';
      if (choice === 'confirm' && state.activeTestKey) {
        state.attempt = defaultAttempt();
        state.audioTrackIndex = 0;
        state.reviewMode = false;
        state.openExplanations.clear();
        saveAttempt('immediate');
        els.audioEl.pause();
        els.audioEl.currentTime = 0;
        const testData = state.testCache.get(state.activeTestKey);
        const meta = getTestMeta(state.activeTestKey);
        if (testData && meta) syncAudioForTest(testData, meta);
        updateAnsweredBadge();
        renderPalette();
        renderActivePart();
        startTimer();
      }
    });

    els.testGrid.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-open-test]');
      if (openBtn) {
        openTest(openBtn.dataset.openTest, 1);
        return;
      }
      const clearBtn = e.target.closest('[data-clear-test]');
      if (clearBtn) {
        const meta = getTestMeta(clearBtn.dataset.clearTest);
        if (meta) {
          const key = STORAGE.attempt(meta);
          localStorage.removeItem(key);
          if (window.toeicSync) window.toeicSync.deleteKey(key);
        }
        renderOverview();
      }
    });

    els.clearHistoryBtn.addEventListener('click', () => {
      localStorage.removeItem(STORAGE.history);
      if (window.toeicSync) window.toeicSync.deleteKey(STORAGE.history);
      renderOverview();
    });

    els.exportBtn.addEventListener('click', () => {
      const payload = { exportedAt: new Date().toISOString(), data: {} };
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith('toeic_')) {
          payload.data[k] = localStorage.getItem(k);
        }
      }
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `toeic-progress-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    els.importInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (parsed && typeof parsed.data === 'object') {
          for (const [k, v] of Object.entries(parsed.data)) {
            if (k.startsWith('toeic_') && typeof v === 'string') {
              localStorage.setItem(k, v);
              if (window.toeicSync) window.toeicSync.pushKey(k, v, { immediate: true });
            }
          }
          renderOverview();
        }
      } catch {
        alert('Invalid progress backup JSON file.');
      } finally {
        els.importInput.value = '';
      }
    });

    // Audio controls
    els.audioPrevBtn.addEventListener('click', () => {
      loadAudioTrack(state.audioTrackIndex - 1, !els.audioEl.paused, true);
    });

    els.audioNextBtn.addEventListener('click', () => {
      loadAudioTrack(state.audioTrackIndex + 1, !els.audioEl.paused, true);
    });

    els.audioPlayBtn.addEventListener('click', () => {
      if (els.audioEl.paused) {
        els.audioEl.play().catch(() => {});
      } else {
        els.audioEl.pause();
      }
    });

    els.audioBackBtn.addEventListener('click', () => {
      els.audioEl.currentTime = Math.max(0, els.audioEl.currentTime - 5);
    });

    els.audioFwdBtn.addEventListener('click', () => {
      const dur = Number.isFinite(els.audioEl.duration) ? els.audioEl.duration : els.audioEl.currentTime + 5;
      els.audioEl.currentTime = Math.min(dur, els.audioEl.currentTime + 5);
    });

    els.audioRate.addEventListener('change', (e) => {
      els.audioEl.playbackRate = Number(e.target.value);
    });

    els.audioSeek.addEventListener('input', (e) => {
      const dur = els.audioEl.duration;
      if (Number.isFinite(dur) && dur > 0) {
        els.audioEl.currentTime = (Number(e.target.value) / 100) * dur;
      }
    });

    els.audioEl.addEventListener('play', () => {
      els.audioPlayBtn.textContent = 'Pause';
      updateAudioPlayButtons();
    });

    els.audioEl.addEventListener('pause', () => {
      els.audioPlayBtn.textContent = 'Play';
      updateAudioPlayButtons();
      if (state.attemptDirtyLocal) {
        saveAttempt('debounced');
      }
    });

    els.audioEl.addEventListener('ended', () => {
      const testData = state.activeTestKey ? state.testCache.get(state.activeTestKey) : null;
      if (isMultiTrack(testData) && state.audioTrackIndex + 1 < testData.audio_tracks.length) {
        loadAudioTrack(state.audioTrackIndex + 1, true, true);
      }
    });

    els.audioEl.addEventListener('loadedmetadata', () => {
      if (state.attempt && state.attempt.audioTime > 0 && state.attempt.audioTime < els.audioEl.duration) {
        els.audioEl.currentTime = state.attempt.audioTime;
      }
      els.audioTime.textContent = `${formatSec(els.audioEl.currentTime)} / ${formatSec(els.audioEl.duration || 0)}`;
    });

    els.audioEl.addEventListener('timeupdate', () => {
      const cur = els.audioEl.currentTime || 0;
      const dur = els.audioEl.duration || 0;
      els.audioTime.textContent = `${formatSec(cur)} / ${formatSec(dur)}`;
      if (dur > 0) {
        els.audioSeek.value = String((cur / dur) * 100);
      }
      const now = Date.now();
      if (state.attempt && now - state.lastAudioSave > 1500) {
        state.lastAudioSave = now;
        state.attempt.audioTime = cur;
        saveAttempt('local');
      }
    });
  }

  async function init() {
    setupProgressiveFallbacks();
    bindEvents();

    const res = await fetch('extracted/index.json');
    const catalog = await res.json();
    state.books = catalog.books || [
      { id: 'hackers-3', title: 'Hackers TOEIC 3' },
      { id: 'hackers-2', title: 'Hackers TOEIC 2' },
      { id: 'ets-2026', title: 'ETS TOEIC 2026' },
      { id: 'ets-2027', title: 'ETS TOEIC 2027' },
    ];
    state.index = (catalog.tests || []).map((t) => ({
      ...t,
      book: t.book || 'hackers-3',
      id: t.id || `hackers-3-test-${String(t.test_id).padStart(2, '0')}`,
      base_dir: t.base_dir || `extracted/test-${String(t.test_id).padStart(2, '0')}`,
    }));

    if (els.bookTabs) {
      const tabItems = [{ id: 'all', label: `All Books (${state.index.length})` }];
      for (const book of state.books) {
        const count = state.index.filter((t) => t.book === book.id).length;
        if (count > 0) tabItems.push({ id: book.id, label: `${book.title} (${count})` });
      }
      els.bookTabs.innerHTML = tabItems
        .map(
          (item) =>
            `<button type="button" class="book-tab-btn" data-book="${escapeHtml(item.id)}" aria-pressed="${state.activeBook === item.id}">${escapeHtml(item.label)}</button>`
        )
        .join('');
    }

    for (const book of state.books) {
      const bookTests = state.index.filter((t) => t.book === book.id);
      if (bookTests.length === 0) continue;
      const group = document.createElement('optgroup');
      group.label = book.title;
      for (const t of bookTests) {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = `Test ${String(t.test_id).padStart(2, '0')}${t.complete ? '' : ' (Partial)'}`;
        group.appendChild(opt);
      }
      els.testSelect.appendChild(group);
    }

    const prefs = readJsonStorage(STORAGE.active, null);
    if (prefs) {
      state.activeBook = prefs.activeBook || 'all';
      state.mode = prefs.mode || 'official';
      state.showScript = Boolean(prefs.showScript);
      state.blindListening = Boolean(prefs.blindListening);
      els.modeSelect.value = state.mode;
      els.scriptToggle.checked = state.showScript;
      els.blindToggle.checked = state.blindListening;
      const savedKey = normalizeTestKey(prefs.activeTestKey || prefs.activeTestId);
      if (savedKey) {
        await openTest(savedKey, prefs.activePart || 1);
        catalogReady = true;
        attachCloudSync();
        return;
      }
    }

    renderOverview(false);
    catalogReady = true;
    attachCloudSync();
  }

  function refreshFromStorage() {
    if (state.activeTestKey) {
      const meta = getTestMeta(state.activeTestKey);
      if (!meta) return;
      state.attempt = readJsonStorage(STORAGE.attempt(meta), defaultAttempt());
      state.attempt.eliminated = state.attempt.eliminated || {};
      state.audioTrackIndex = Number.isFinite(state.attempt.audioTrackIndex) ? state.attempt.audioTrackIndex : 0;
      state.scripts = readJsonStorage(STORAGE.scripts(meta), {});
      state.reviewMode = Boolean(state.attempt.submitted);
      state.attemptDirtyLocal = false;
      updateAnsweredBadge();
      updateTimerDisplay();
      renderPalette();
      renderActivePart();
      return;
    }
    const prefs = readJsonStorage(STORAGE.active, null);
    if (prefs && prefs.activeBook) {
      state.activeBook = prefs.activeBook;
    }
    renderOverview(false);
  }

  let catalogReady = false;
  let syncAttached = false;
  function attachCloudSync() {
    if (!catalogReady || syncAttached || !window.toeicSync) return;
    syncAttached = true;
    window.toeicSync.onHydrated(() => {
      refreshFromStorage();
    });
    window.toeicSync.registerFlushSnapshot(() => {
      if (!state.attemptDirtyLocal || !state.activeTestKey || !state.attempt) return null;
      const meta = getTestMeta(state.activeTestKey);
      if (!meta) return null;
      state.attemptDirtyLocal = false;
      return {
        key: STORAGE.attempt(meta),
        value: JSON.stringify(state.attempt),
      };
    });
  }

  window.addEventListener('toeic:sync-ready', attachCloudSync);

  init();
})();
