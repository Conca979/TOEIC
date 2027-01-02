(() => {
  'use strict';

  const LISTENING_TOTAL_SEC = 50 * 60;
  const CBT_LISTENING_TOTAL_SEC = 45 * 60;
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
    uiMode: 'study',
    cbtScreens: [],
    cbtScreenIndex: 0,
    cbtAutoAdvance: true,
    cbtHideClock: false,
    cbtShowReviewDetails: true,
    cbtAutoAdvanceTimer: null,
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
    cbtEnterBtn: document.getElementById('cbt-enter-btn'),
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
    cbtShell: document.getElementById('cbt-shell'),
    cbtBrandBtn: document.getElementById('cbt-brand-btn'),
    cbtExitStudyBtn: document.getElementById('cbt-exit-study-btn'),
    cbtStatusTitle: document.getElementById('cbt-status-title'),
    cbtVolumeBtn: document.getElementById('cbt-volume-btn'),
    cbtVolumePopover: document.getElementById('cbt-volume-popover'),
    cbtVolumeRange: document.getElementById('cbt-volume-range'),
    cbtVolumePct: document.getElementById('cbt-volume-pct'),
    cbtAudioMini: document.getElementById('cbt-audio-mini'),
    cbtAudioMiniLabel: document.getElementById('cbt-audio-mini-label'),
    cbtAudioMiniClock: document.getElementById('cbt-audio-mini-clock'),
    cbtAudioPlayBtn: document.getElementById('cbt-audio-play-btn'),
    cbtAutoadvanceWrap: document.getElementById('cbt-autoadvance-wrap'),
    cbtAutoadvanceToggle: document.getElementById('cbt-autoadvance-toggle'),
    cbtProgressPill: document.getElementById('cbt-progress-pill'),
    cbtAnsweredCount: document.getElementById('cbt-answered-count'),
    cbtTimerPill: document.getElementById('cbt-timer-pill'),
    cbtTimerDisplay: document.getElementById('cbt-timer-display'),
    cbtSubmitBtn: document.getElementById('cbt-submit-btn'),
    cbtReviewStrip: document.getElementById('cbt-review-strip'),
    cbtReviewSummary: document.getElementById('cbt-review-summary'),
    cbtReviewDetailsToggle: document.getElementById('cbt-review-details-toggle'),
    cbtOpenScoreBtn: document.getElementById('cbt-open-score-btn'),
    cbtReviewStudyBtn: document.getElementById('cbt-review-study-btn'),
    cbtLeftPane: document.getElementById('cbt-left-pane'),
    cbtLeftContent: document.getElementById('cbt-left-content'),
    cbtRightPane: document.getElementById('cbt-right-pane'),
    cbtRightContent: document.getElementById('cbt-right-content'),
    cbtBottombar: document.getElementById('cbt-bottombar'),
    cbtMarkWrap: document.getElementById('cbt-mark-wrap'),
    cbtMarkCheckbox: document.getElementById('cbt-mark-checkbox'),
    cbtListeningBar: document.getElementById('cbt-listening-bar'),
    cbtLcPlayBtn: document.getElementById('cbt-lc-play-btn'),
    cbtLcClock: document.getElementById('cbt-lc-clock'),
    cbtLcHint: document.getElementById('cbt-lc-hint'),
    cbtLcNextBtn: document.getElementById('cbt-lc-next-btn'),
    cbtLcToRcBtn: document.getElementById('cbt-lc-to-rc-btn'),
    cbtNavListBtn: document.getElementById('cbt-nav-list-btn'),
    cbtPrevBtn: document.getElementById('cbt-prev-btn'),
    cbtNextBtn: document.getElementById('cbt-next-btn'),
    cbtNavDialog: document.getElementById('cbt-nav-dialog'),
    cbtNavDialogClose: document.getElementById('cbt-nav-dialog-close'),
    cbtNavDialogBody: document.getElementById('cbt-nav-dialog-body'),
    cbtSubmitDialog: document.getElementById('cbt-submit-dialog'),
    cbtSubmitDialogX: document.getElementById('cbt-submit-dialog-x'),
    cbtSubmitDialogSub: document.getElementById('cbt-submit-dialog-sub'),
    cbtSubmitDialogBody: document.getElementById('cbt-submit-dialog-body'),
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

  function formatHMS(totalSec) {
    const clamped = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(clamped / 3600);
    const m = Math.floor((clamped % 3600) / 60);
    const s = clamped % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function defaultAttempt(forCbt = false) {
    const listeningBudget = forCbt ? CBT_LISTENING_TOTAL_SEC : LISTENING_TOTAL_SEC;
    return {
      answers: {},
      eliminated: {},
      flags: [],
      listeningSeconds: listeningBudget,
      listeningBudgetSec: listeningBudget,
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
      uiMode: state.uiMode,
      cbtScreenIndex: state.cbtScreenIndex,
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
        .replace(/(^|[\s(>])\*([^*\n]+?)\*(?=[\s.,;:!?)<]|$)/g, '$1<em>$2</em>')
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
          chunks.push(`<div class="table-scroll"><table class="passage-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`);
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

    const listeningBudget = Number.isFinite(attempt.listeningBudgetSec)
      ? attempt.listeningBudgetSec
      : LISTENING_TOTAL_SEC;
    const listeningUsed = Math.max(0, listeningBudget - attempt.listeningSeconds);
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

  function clearCbtAutoAdvance() {
    if (state.cbtAutoAdvanceTimer) {
      clearTimeout(state.cbtAutoAdvanceTimer);
      state.cbtAutoAdvanceTimer = null;
    }
  }

  function updateCbtTimerDisplay() {
    if (!state.attempt || !els.cbtTimerDisplay) return;
    const screen = getCbtScreen();
    const section = screen ? screen.section : PART_META[state.activePart].section;
    const totalRemaining =
      section === 'listening'
        ? state.attempt.listeningSeconds + state.attempt.readingSeconds
        : state.attempt.readingSeconds;

    if (state.mode === 'practice') {
      els.cbtTimerDisplay.textContent = 'Untimed';
      els.cbtTimerPill.classList.remove('is-warning');
    } else if (state.cbtHideClock && !state.attempt.submitted) {
      els.cbtTimerDisplay.textContent = '--:--:--';
      els.cbtTimerPill.classList.remove('is-warning');
    } else {
      els.cbtTimerDisplay.textContent = formatHMS(totalRemaining);
      const secRemaining = section === 'listening' ? state.attempt.listeningSeconds : state.attempt.readingSeconds;
      els.cbtTimerPill.classList.toggle('is-warning', secRemaining <= 300 && !state.attempt.submitted);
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
    updateCbtTimerDisplay();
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
          if (state.uiMode === 'cbt') {
            goToCbtScreen(findCbtFirstReadingIndex());
          } else {
            switchPart(5);
          }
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
    const show =
      Boolean(state.activeTestKey) &&
      state.uiMode !== 'cbt' &&
      PART_META[state.activePart].section === 'listening';
    els.audioBar.hidden = !show;
  }

  function updateAnsweredBadge() {
    const count = state.attempt ? Object.keys(state.attempt.answers).length : 0;
    els.answeredCount.textContent = String(count);
    els.sidebarProgress.textContent = `${count}/200`;
    if (els.cbtAnsweredCount) {
      els.cbtAnsweredCount.textContent = `${count}/200`;
    }
  }

  function renderOverview(persistPrefs = true) {
    stopTimer();
    clearCbtAutoAdvance();
    els.audioEl.pause();
    state.activeTestKey = null;
    document.body.classList.remove('is-cbt-mode', 'is-cbt-review');
    if (els.cbtShell) els.cbtShell.hidden = true;
    if (els.cbtVolumePopover) els.cbtVolumePopover.hidden = true;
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

        const cbtLabel = attempt && attempt.submitted
          ? 'Review (CBT)'
          : answered > 0
            ? 'Resume CBT'
            : 'Start CBT Exam';

        const studyLabel = attempt && attempt.submitted
          ? 'Study Review'
          : 'Study View';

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
              <button type="button" class="btn btn-primary btn-sm" data-open-cbt="${escapeHtml(meta.id)}">${cbtLabel}</button>
              <button type="button" class="btn btn-outline btn-sm" data-open-test="${escapeHtml(meta.id)}">${studyLabel}</button>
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

  /* ========================================================================
     Official IIG Vietnam TOEIC L&R CBT Mode Engine
     ======================================================================== */

  function buildCbtScreens(testData) {
    const screens = [];
    for (const q of testData.listening.part1) {
      screens.push({
        section: 'listening',
        part: 1,
        numbers: [q.number],
        trackKey: `q${q.number}`,
        item: q,
      });
    }
    for (const q of testData.listening.part2) {
      screens.push({
        section: 'listening',
        part: 2,
        numbers: [q.number],
        trackKey: `q${q.number}`,
        item: q,
      });
    }
    for (const g of testData.listening.part3) {
      screens.push({
        section: 'listening',
        part: 3,
        numbers: g.questions.map((q) => q.number),
        trackKey: g.group_id,
        group: g,
      });
    }
    for (const g of testData.listening.part4) {
      screens.push({
        section: 'listening',
        part: 4,
        numbers: g.questions.map((q) => q.number),
        trackKey: g.group_id,
        group: g,
      });
    }
    for (const q of testData.reading.part5) {
      screens.push({
        section: 'reading',
        part: 5,
        numbers: [q.number],
        item: q,
      });
    }
    for (const g of testData.reading.part6) {
      screens.push({
        section: 'reading',
        part: 6,
        numbers: g.questions.map((q) => q.number),
        group: g,
      });
    }
    for (const g of testData.reading.part7) {
      screens.push({
        section: 'reading',
        part: 7,
        numbers: g.questions.map((q) => q.number),
        group: g,
      });
    }
    return screens;
  }

  function getCbtScreen() {
    if (!state.cbtScreens.length) return null;
    const idx = Math.max(0, Math.min(state.cbtScreens.length - 1, state.cbtScreenIndex));
    return state.cbtScreens[idx] || null;
  }

  function findCbtFirstReadingIndex() {
    const idx = state.cbtScreens.findIndex((s) => s.section === 'reading');
    return idx >= 0 ? idx : 0;
  }

  function findCbtScreenIndexByPart(partNum) {
    const idx = state.cbtScreens.findIndex((s) => s.part === partNum);
    return idx >= 0 ? idx : 0;
  }

  function findCbtScreenIndexByQuestion(qNum) {
    const idx = state.cbtScreens.findIndex((s) => s.numbers.includes(qNum));
    return idx >= 0 ? idx : 0;
  }

  function formatCbtPassageContent(raw, isPart6 = false) {
    const lines = String(raw || '').split('\n');
    const chunks = [];
    let i = 0;

    const inlineFormat = (text) => {
      let s = escapeHtml(text)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[\s(>])\*([^*\n]+?)\*(?=[\s.,;:!?)<]|$)/g, '$1<em>$2</em>');
      if (isPart6) {
        s = s.replace(/(?:-{2,})?\[(\d{3})\](?:-{2,})?/g, '<strong class="cbt-blank-marker">---[$1]---</strong>');
      } else {
        s = s.replace(/(?:—|-+)?\s*\[([1-4])\]\s*(?:—|-+)?/g, ' &mdash;[$1]&mdash; ');
      }
      return s;
    };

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
          chunks.push(`<div class="table-scroll"><table class="passage-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`);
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

  function formatCbtPart7Instruction(group) {
    const raw = String(group.directions || '').trim();
    const match = raw.match(/refer to the following\s+(.+?)\.?$/i);
    if (match) {
      return `Read the following ${match[1]} then answer the questions.`;
    }
    return raw || 'Read the following passage then answer the questions.';
  }

  function renderCbtOptionList(qObj, bareLabels = false) {
    const num = qObj.number;
    const chosen = state.attempt.answers[String(num)];
    const showGrades = state.attempt.submitted || state.reviewMode;
    const disabled = state.attempt.submitted;

    return `
      <div class="cbt-radio-list" role="radiogroup" aria-label="Question ${num} options">
        ${Object.entries(qObj.options)
          .map(([key, text]) => {
            const isSelected = chosen === key;
            const classes = ['cbt-radio-card'];
            if (isSelected) classes.push('is-selected');
            if (showGrades) {
              if (key === qObj.answer) classes.push('is-correct');
              else if (isSelected && chosen !== qObj.answer) classes.push('is-wrong');
            }
            const cleanText = String(text || '').replace(/^\([A-D]\)\s*/, '').trim();
            const labelText = bareLabels
              ? `(${key})`
              : isMissing(text)
                ? `(${key}) [missing in source PDF]`
                : `(${key}) ${escapeHtml(cleanText)}`;

            return `
              <label class="${classes.join(' ')}">
                <input
                  type="radio"
                  name="cbt-q-${num}"
                  value="${key}"
                  data-cbt-q="${num}"
                  data-cbt-opt="${key}"
                  ${isSelected ? 'checked' : ''}
                  ${disabled ? 'disabled' : ''}
                >
                <span class="cbt-radio-text">${labelText}</span>
              </label>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderCbtReviewExplanation(qObj) {
    if (!(state.attempt.submitted && state.cbtShowReviewDetails)) return '';
    return `
      <div class="cbt-review-box">
        <strong>Answer: (${escapeHtml(qObj.answer)})</strong> &mdash; ${escapeHtml(qObj.explanation || 'No explanation available.')}
      </div>
    `;
  }

  function syncCbtAudioUi() {
    if (!els.cbtShell) return;
    const cur = els.audioEl.currentTime || 0;
    const dur = els.audioEl.duration || 0;
    const clockText = `${formatSec(cur)} / ${formatSec(dur)}`;
    const isPlaying = !els.audioEl.paused;
    const testData = state.activeTestKey ? state.testCache.get(state.activeTestKey) : null;
    const multi = isMultiTrack(testData);

    if (els.cbtAudioMiniClock) els.cbtAudioMiniClock.textContent = clockText;
    if (els.cbtLcClock) els.cbtLcClock.textContent = clockText;

    const btnText = isPlaying ? 'Pause Audio' : 'Play Listening Audio';
    if (els.cbtAudioPlayBtn) els.cbtAudioPlayBtn.textContent = isPlaying ? 'Pause' : 'Play Audio';
    if (els.cbtLcPlayBtn) els.cbtLcPlayBtn.textContent = btnText;

    if (els.cbtAudioMiniLabel) {
      if (multi && testData.audio_tracks[state.audioTrackIndex]) {
        els.cbtAudioMiniLabel.textContent = testData.audio_tracks[state.audioTrackIndex].label;
      } else {
        els.cbtAudioMiniLabel.textContent = 'Full Test MP3';
      }
    }
    if (els.cbtAutoadvanceWrap) {
      els.cbtAutoadvanceWrap.hidden = !multi;
    }
  }

  function renderCbtScreen(resetScroll = false) {
    if (state.uiMode !== 'cbt' || !state.activeTestKey || !state.attempt) return;
    const testData = state.testCache.get(state.activeTestKey);
    const screen = getCbtScreen();
    if (!testData || !screen) return;

    document.body.classList.add('is-cbt-mode');
    document.body.classList.toggle('is-cbt-review', Boolean(state.attempt.submitted));
    els.cbtShell.hidden = false;

    // Topbar title: exact IIG format "Listening: Questions 68 - 70 of 200" or "Reading: Questions 101 of 200"
    const sectionLabel = screen.section === 'listening' ? 'Listening' : 'Reading';
    const firstNum = screen.numbers[0];
    const lastNum = screen.numbers[screen.numbers.length - 1];
    const rangeLabel = firstNum === lastNum ? `${firstNum}` : `${firstNum} - ${lastNum}`;
    els.cbtStatusTitle.textContent = `${sectionLabel}: Questions ${rangeLabel} of 200`;

    // Review strip when submitted
    if (state.attempt.submitted && state.attempt.scoreReport) {
      const sr = state.attempt.scoreReport;
      els.cbtReviewStrip.hidden = false;
      els.cbtReviewSummary.innerHTML = `<strong>Score: ${sr.totalScaled}/990</strong> (Listening ${sr.listeningScaled} · Reading ${sr.readingScaled}) &mdash; Review Mode`;
      els.cbtReviewDetailsToggle.checked = state.cbtShowReviewDetails;
    } else {
      els.cbtReviewStrip.hidden = true;
    }

    // Build Left & Right pane HTML matching all 14 official IIG screenshots
    let leftHtml = '';
    let rightHtml = '<h2 class="cbt-pane-heading">Question</h2>';

    if (screen.part === 1) {
      const q = screen.item;
      const imgHtml = isMissing(q.image)
        ? `<div class="missing-box">Photograph ${escapeHtml(q.image)} &mdash; official answer key preserved.</div>`
        : `<div class="cbt-media-stage"><img class="cbt-part1-photo" src="${escapeHtml(resolveImagePath(state.activeTestKey, q.image))}" alt="Part 1 Question ${q.number}"></div>`;
      const scriptReview =
        state.attempt.submitted && state.cbtShowReviewDetails
          ? `<div class="cbt-script-review"><h3>Listening Script &mdash; Question ${q.number}</h3><div class="script-lines">${formatScriptText(q.script || q.transcript || '')}</div></div>`
          : '';
      leftHtml = `
        <h2 class="cbt-pane-heading">Select the one statement that best describes what you see in the picture.</h2>
        ${imgHtml}
        ${scriptReview}
      `;
      rightHtml += `
        <div class="cbt-q-block">
          <p class="cbt-q-stem">${q.number}. Question ${q.number}</p>
          ${renderCbtOptionList(q, true)}
          ${renderCbtReviewExplanation(q)}
        </div>
      `;
    } else if (screen.part === 2) {
      const q = screen.item;
      const scriptReview =
        state.attempt.submitted && state.cbtShowReviewDetails
          ? `<div class="cbt-script-review"><h3>Listening Script &mdash; Question ${q.number}</h3><div class="script-lines">${formatScriptText(q.script || q.transcript || '')}</div></div>`
          : '';
      leftHtml = `
        <h2 class="cbt-pane-heading">Select the best response to the question.</h2>
        ${scriptReview}
      `;
      rightHtml += `
        <div class="cbt-q-block">
          <p class="cbt-q-stem">${q.number}. Question ${q.number}</p>
          ${renderCbtOptionList(q, true)}
          ${renderCbtReviewExplanation(q)}
        </div>
      `;
    } else if (screen.part === 3 || screen.part === 4) {
      const g = screen.group;
      const graphicHtml = g.image
        ? isMissing(g.image)
          ? `<div class="missing-box">Graphic ${escapeHtml(g.image)} &mdash; official answers preserved.</div>`
          : `<div class="cbt-media-stage"><img class="cbt-graphic-img" src="${escapeHtml(resolveImagePath(state.activeTestKey, g.image))}" alt="Listening ${escapeHtml(g.group_id)} graphic"></div>`
        : '';
      const scriptReview =
        state.attempt.submitted && state.cbtShowReviewDetails
          ? `<div class="cbt-script-review"><h3>Listening Script &mdash; Questions ${firstNum}-${lastNum}</h3><div class="script-lines">${formatScriptText(g.script || g.transcript || '')}</div></div>`
          : '';
      leftHtml = `
        <h2 class="cbt-pane-heading">Select the best response to each question.</h2>
        ${graphicHtml}
        ${scriptReview}
      `;
      rightHtml += g.questions
        .map(
          (q) => `
            <div class="cbt-q-block">
              <p class="cbt-q-stem">${q.number}. ${escapeHtml(q.question)}</p>
              ${renderCbtOptionList(q, false)}
              ${renderCbtReviewExplanation(q)}
            </div>
          `
        )
        .join('');
    } else if (screen.part === 5) {
      const q = screen.item;
      const stem = escapeHtml(String(q.question || '').replace(/_{3,}/g, '-------'));
      leftHtml = `<h2 class="cbt-pane-heading">Select the best answer to complete the sentence.</h2>`;
      rightHtml += `
        <div class="cbt-q-block">
          <p class="cbt-q-stem">${q.number}. ${stem}</p>
          ${renderCbtOptionList(q, false)}
          ${renderCbtReviewExplanation(q)}
        </div>
      `;
    } else if (screen.part === 6) {
      const g = screen.group;
      const passageHtml = isMissing(g.passage)
        ? `<div class="missing-box">${escapeHtml(g.passage)}</div>`
        : `<div class="cbt-doc-box"><div class="cbt-doc-body">${formatCbtPassageContent(g.passage, true)}</div></div>`;
      leftHtml = `
        <h2 class="cbt-pane-heading">Select the best answer to complete the text.</h2>
        ${passageHtml}
      `;
      rightHtml += g.questions
        .map(
          (q) => `
            <div class="cbt-q-block">
              <p class="cbt-q-stem">${q.number}. Question ${q.number}</p>
              ${renderCbtOptionList(q, false)}
              ${renderCbtReviewExplanation(q)}
            </div>
          `
        )
        .join('');
    } else if (screen.part === 7) {
      const g = screen.group;
      const docsHtml = g.passages
        .map((p) => {
          const titleHtml = p.title ? `<h3 class="cbt-doc-title">${escapeHtml(p.title)}</h3>` : '';
          return `
            <div class="cbt-doc-box">
              ${titleHtml}
              <div class="cbt-doc-body">${formatCbtPassageContent(p.content, false)}</div>
            </div>
          `;
        })
        .join('');
      leftHtml = `
        <h2 class="cbt-pane-heading">${escapeHtml(formatCbtPart7Instruction(g))}</h2>
        ${docsHtml}
      `;
      rightHtml += g.questions
        .map(
          (q) => `
            <div class="cbt-q-block">
              <p class="cbt-q-stem">${q.number}. ${escapeHtml(q.question)}</p>
              ${renderCbtOptionList(q, false)}
              ${renderCbtReviewExplanation(q)}
            </div>
          `
        )
        .join('');
    }

    const leftScroll = resetScroll ? 0 : els.cbtLeftPane.scrollTop;
    const rightScroll = resetScroll ? 0 : els.cbtRightPane.scrollTop;
    els.cbtLeftContent.innerHTML = leftHtml;
    els.cbtRightContent.innerHTML = rightHtml;
    els.cbtLeftPane.scrollTop = leftScroll;
    els.cbtRightPane.scrollTop = rightScroll;

    // Bottom bar behavior: exact official IIG rules
    const flaggedSet = new Set(state.attempt.flags || []);
    const allMarked = screen.numbers.every((n) => flaggedSet.has(n));
    els.cbtMarkCheckbox.checked = allMarked;
    els.cbtMarkCheckbox.disabled = state.attempt.submitted;

    const isOfficialActiveListening =
      screen.section === 'listening' && state.mode === 'official' && !state.attempt.submitted;
    const multi = isMultiTrack(testData);
    const firstReadingIdx = findCbtFirstReadingIndex();
    const isLastListening = screen.section === 'listening' && state.cbtScreenIndex === firstReadingIdx - 1;

    els.cbtBottombar.classList.toggle('is-listening-pure', isOfficialActiveListening);

    if (isOfficialActiveListening) {
      els.cbtMarkWrap.hidden = true;
      els.cbtListeningBar.hidden = false;
      els.cbtNavListBtn.hidden = true;
      els.cbtPrevBtn.hidden = true;
      els.cbtNextBtn.hidden = true;
      els.cbtLcNextBtn.hidden = isLastListening || (multi && state.cbtAutoAdvance);
      els.cbtLcToRcBtn.hidden = false;
      els.cbtLcToRcBtn.textContent = isLastListening ? 'Start Reading (75:00) \u203A' : 'Skip to Reading \u203A';
      els.cbtLcHint.textContent = multi
        ? state.cbtAutoAdvance
          ? 'Auto-advances after each track (no Back)'
          : 'Auto-advance paused — click Next Question'
        : 'Continuous MP3 — click Next Question as audio moves on';
    } else {
      els.cbtMarkWrap.hidden = screen.section === 'listening' && !state.attempt.submitted;
      els.cbtListeningBar.hidden = screen.section !== 'listening';
      els.cbtLcHint.textContent = screen.section === 'listening' ? 'Audio controls unlocked in Practice/Review' : '';
      els.cbtLcNextBtn.hidden = true;
      els.cbtLcToRcBtn.hidden = true;
      els.cbtNavListBtn.hidden = false;
      els.cbtPrevBtn.hidden = false;
      els.cbtNextBtn.hidden = false;

      const minIdx =
        state.mode === 'official' && !state.attempt.submitted && screen.section === 'reading'
          ? firstReadingIdx
          : 0;
      els.cbtPrevBtn.disabled = state.cbtScreenIndex <= minIdx;
      els.cbtNextBtn.disabled = state.cbtScreenIndex >= state.cbtScreens.length - 1;
    }

    updateAnsweredBadge();
    updateCbtTimerDisplay();
    syncCbtAudioUi();
  }

  function goToCbtScreen(idx, { autoplay = false } = {}) {
    if (!state.cbtScreens.length) return;
    clearCbtAutoAdvance();
    const clamped = Math.max(0, Math.min(state.cbtScreens.length - 1, idx));
    const prevScreen = getCbtScreen();
    state.cbtScreenIndex = clamped;
    const screen = getCbtScreen();
    if (!screen) return;

    state.activePart = screen.part;
    if (prevScreen && prevScreen.section === 'listening' && screen.section === 'reading') {
      els.audioEl.pause();
    }

    const testData = state.testCache.get(state.activeTestKey);
    if (screen.section === 'listening' && isMultiTrack(testData) && screen.trackKey) {
      const trackIdx = testData.audio_tracks.findIndex((t) => t.key === screen.trackKey);
      if (trackIdx >= 0 && (trackIdx !== state.audioTrackIndex || autoplay)) {
        loadAudioTrack(trackIdx, autoplay, true);
      }
    }

    savePreferences();
    updateAudioBarVisibility();
    renderCbtScreen(true);
  }

  function buildCbtSectionGridHtml({ onlyUnanswered = false } = {}) {
    const testData = state.testCache.get(state.activeTestKey);
    if (!testData || !state.attempt) return '';

    const all = collectAllQuestions(testData);
    const flaggedSet = new Set(state.attempt.flags || []);
    const currentScreen = getCbtScreen();
    const currentNums = new Set(currentScreen ? currentScreen.numbers : []);
    const showGrades = Boolean(state.attempt.submitted);
    const lockListening =
      state.mode === 'official' && !state.attempt.submitted && currentScreen?.section === 'reading';

    const sections = [];
    if (!lockListening || onlyUnanswered) {
      const listeningParts = [1, 2, 3, 4];
      const hasListeningItems = !onlyUnanswered || all.some((q) => q.part <= 4 && !state.attempt.answers[String(q.number)]);
      if (hasListeningItems && (!lockListening || (!onlyUnanswered && state.attempt.submitted))) {
        sections.push({ title: 'Listening', parts: listeningParts, locked: lockListening });
      } else if (onlyUnanswered && !lockListening && hasListeningItems) {
        sections.push({ title: 'Listening', parts: listeningParts, locked: false });
      }
    }
    sections.push({ title: 'Reading', parts: [5, 6, 7], locked: false });

    const htmlParts = [];
    for (const sec of sections) {
      const partBlocks = [];
      for (const pNum of sec.parts) {
        const qs = all.filter((q) => {
          if (q.part !== pNum) return false;
          if (onlyUnanswered) return !state.attempt.answers[String(q.number)];
          return true;
        });
        if (qs.length === 0) continue;

        const tiles = qs
          .map((q) => {
            const chosen = state.attempt.answers[String(q.number)];
            const isMarked = flaggedSet.has(q.number);
            const classes = ['cbt-q-tile'];
            if (showGrades && chosen) {
              classes.push(chosen === q.answer ? 'is-correct' : 'is-wrong');
            } else if (isMarked) {
              classes.push('is-marked');
            } else if (chosen) {
              classes.push('is-answered');
            }
            if (currentNums.has(q.number)) classes.push('is-current');
            return `<button type="button" class="${classes.join(' ')}" data-cbt-jump-q="${q.number}" ${sec.locked ? 'disabled' : ''}>${q.number}</button>`;
          })
          .join('');

        partBlocks.push(`
          <div class="cbt-timeline-part">
            <span class="cbt-timeline-dot" aria-hidden="true"></span>
            <h2 class="cbt-timeline-heading">Part ${pNum}</h2>
            <div class="cbt-tile-grid">${tiles}</div>
          </div>
        `);
      }

      if (partBlocks.length > 0) {
        htmlParts.push(`
          <div class="cbt-section-block">
            <div class="cbt-section-banner">${sec.title}</div>
            <div class="cbt-timeline-list">${partBlocks.join('')}</div>
          </div>
        `);
      }
    }

    return htmlParts.join('');
  }

  function openCbtNavDialog() {
    if (!state.activeTestKey) return;
    els.cbtNavDialogBody.innerHTML = buildCbtSectionGridHtml({ onlyUnanswered: false });
    els.cbtNavDialog.showModal();
  }

  function openCbtSubmitDialog() {
    if (!state.activeTestKey || !state.attempt) return;
    if (state.attempt.submitted && state.attempt.scoreReport) {
      openScoreReport(state.attempt.scoreReport);
      return;
    }

    const testData = state.testCache.get(state.activeTestKey);
    const all = collectAllQuestions(testData);
    const unansweredCount = all.filter((q) => !state.attempt.answers[String(q.number)]).length;

    if (unansweredCount > 0) {
      els.cbtSubmitDialogSub.textContent = 'You have unanswered questions. Submit anyway?';
      els.cbtSubmitDialogBody.innerHTML = buildCbtSectionGridHtml({ onlyUnanswered: true });
    } else {
      els.cbtSubmitDialogSub.textContent = 'All 200 questions answered. Submit your test now?';
      els.cbtSubmitDialogBody.innerHTML =
        '<p class="muted-text" style="text-align:center;margin:0.5rem 0;">Your Listening, Reading, and Total scaled score (10–990) will appear immediately.</p>';
    }
    els.cbtSubmitDialog.showModal();
  }

  function setUiMode(nextMode, targetPartOrScreen = null) {
    state.uiMode = nextMode === 'cbt' ? 'cbt' : 'study';
    clearCbtAutoAdvance();
    if (els.cbtVolumePopover) els.cbtVolumePopover.hidden = true;

    if (state.uiMode === 'cbt' && state.activeTestKey) {
      if (typeof targetPartOrScreen === 'number') {
        state.cbtScreenIndex = Math.max(0, Math.min(state.cbtScreens.length - 1, targetPartOrScreen));
      } else {
        const cur = getCbtScreen();
        if (!cur || cur.part !== state.activePart) {
          state.cbtScreenIndex = findCbtScreenIndexByPart(state.activePart);
        }
      }
      const screen = getCbtScreen();
      if (screen) state.activePart = screen.part;
      savePreferences();
      updateAudioBarVisibility();
      renderCbtScreen(true);
    } else {
      document.body.classList.remove('is-cbt-mode', 'is-cbt-review');
      if (els.cbtShell) els.cbtShell.hidden = true;
      savePreferences();
      if (state.activeTestKey) {
        updateAudioBarVisibility();
        updateTimerDisplay();
        renderPalette();
        renderActivePart();
      }
    }
  }

  async function openTest(testKey, part = 1, uiMode = null, cbtIndex = null) {
    const resolvedKey = normalizeTestKey(testKey);
    const meta = getTestMeta(resolvedKey);
    if (!meta) {
      renderOverview();
      return;
    }
    try {
      const targetUiMode = uiMode || state.uiMode || 'study';
      const testData = await loadTestData(resolvedKey);
      state.activeTestKey = resolvedKey;
      state.cbtScreens = buildCbtScreens(testData);
      state.activePart = part;
      state.uiMode = targetUiMode;
      state.attempt = readJsonStorage(STORAGE.attempt(meta), defaultAttempt(targetUiMode === 'cbt'));
      if (
        !state.attempt.submitted &&
        Object.keys(state.attempt.answers || {}).length === 0
      ) {
        if (targetUiMode === 'cbt' && state.attempt.listeningSeconds === LISTENING_TOTAL_SEC) {
          state.attempt.listeningSeconds = CBT_LISTENING_TOTAL_SEC;
          state.attempt.listeningBudgetSec = CBT_LISTENING_TOTAL_SEC;
        } else if (targetUiMode !== 'cbt' && state.attempt.listeningSeconds === CBT_LISTENING_TOTAL_SEC) {
          state.attempt.listeningSeconds = LISTENING_TOTAL_SEC;
          state.attempt.listeningBudgetSec = LISTENING_TOTAL_SEC;
        }
      }
      state.attempt.eliminated = state.attempt.eliminated || {};
      state.audioTrackIndex = Number.isFinite(state.attempt.audioTrackIndex) ? state.attempt.audioTrackIndex : 0;
      state.scripts = readJsonStorage(STORAGE.scripts(meta), {});
      state.reviewMode = Boolean(state.attempt.submitted);
      state.timerPaused = false;
      state.openScripts.clear();
      state.openExplanations.clear();

      if (typeof cbtIndex === 'number' && cbtIndex >= 0 && cbtIndex < state.cbtScreens.length) {
        state.cbtScreenIndex = cbtIndex;
      } else {
        state.cbtScreenIndex = findCbtScreenIndexByPart(part);
      }
      const screen = getCbtScreen();
      if (targetUiMode === 'cbt' && screen) {
        state.activePart = screen.part;
      }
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

      if (state.uiMode === 'cbt') {
        document.body.classList.add('is-cbt-mode');
        els.cbtShell.hidden = false;
        renderCbtScreen(true);
      } else {
        document.body.classList.remove('is-cbt-mode', 'is-cbt-review');
        els.cbtShell.hidden = true;
        renderActivePart();
      }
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
    if (state.uiMode === 'cbt') {
      renderCbtScreen(false);
    } else {
      renderActivePart();
    }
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
    if (els.cbtEnterBtn) {
      els.cbtEnterBtn.addEventListener('click', () => setUiMode('cbt'));
    }
    els.mobilePaletteBtn.addEventListener('click', () => els.paletteDialog.showModal());
    els.paletteCloseBtn.addEventListener('click', () => els.paletteDialog.close());

    els.submitBtn.addEventListener('click', () => submitCurrentTest(false));
    els.sidebarSubmitBtn.addEventListener('click', () => submitCurrentTest(false));
    els.scoreCloseBtn.addEventListener('click', () => els.scoreDialog.close());
    els.reviewModeBtn.addEventListener('click', () => {
      state.reviewMode = true;
      els.scoreDialog.close();
      if (state.uiMode === 'cbt') renderCbtScreen(false);
      else renderActivePart();
    });
    els.scoreOverviewBtn.addEventListener('click', () => {
      els.scoreDialog.close();
      renderOverview();
    });

    // Official IIG CBT Mode Event Handlers
    els.cbtBrandBtn.addEventListener('click', renderOverview);
    els.cbtExitStudyBtn.addEventListener('click', () => setUiMode('study'));
    els.cbtReviewStudyBtn.addEventListener('click', () => setUiMode('study'));
    els.cbtOpenScoreBtn.addEventListener('click', () => openScoreReport(state.attempt?.scoreReport));
    els.cbtReviewDetailsToggle.addEventListener('change', (e) => {
      state.cbtShowReviewDetails = Boolean(e.target.checked);
      renderCbtScreen(false);
    });

    els.cbtVolumeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = els.cbtVolumePopover.hidden;
      els.cbtVolumePopover.hidden = !willOpen;
      els.cbtVolumeBtn.setAttribute('aria-expanded', String(willOpen));
      if (willOpen) syncCbtAudioUi();
    });

    document.addEventListener('click', (e) => {
      if (
        els.cbtVolumePopover &&
        !els.cbtVolumePopover.hidden &&
        !els.cbtVolumePopover.contains(e.target) &&
        !els.cbtVolumeBtn.contains(e.target)
      ) {
        els.cbtVolumePopover.hidden = true;
        els.cbtVolumeBtn.setAttribute('aria-expanded', 'false');
      }
    });

    els.cbtVolumeRange.addEventListener('input', (e) => {
      const pct = Number(e.target.value);
      els.audioEl.volume = Math.max(0, Math.min(1, pct / 100));
      els.cbtVolumePct.textContent = `${pct}%`;
    });

    const toggleCbtAudioPlay = () => {
      const testData = state.activeTestKey ? state.testCache.get(state.activeTestKey) : null;
      const screen = getCbtScreen();
      if (screen && screen.section === 'listening' && isMultiTrack(testData) && screen.trackKey) {
        const trackIdx = testData.audio_tracks.findIndex((t) => t.key === screen.trackKey);
        if (trackIdx >= 0 && trackIdx !== state.audioTrackIndex) {
          loadAudioTrack(trackIdx, true, true);
          return;
        }
      }
      if (els.audioEl.paused) {
        els.audioEl.play().catch(() => {});
      } else {
        els.audioEl.pause();
      }
    };

    els.cbtAudioPlayBtn.addEventListener('click', toggleCbtAudioPlay);
    els.cbtLcPlayBtn.addEventListener('click', toggleCbtAudioPlay);

    els.cbtAutoadvanceToggle.addEventListener('change', (e) => {
      state.cbtAutoAdvance = Boolean(e.target.checked);
      renderCbtScreen(false);
    });

    els.cbtTimerPill.addEventListener('click', () => {
      if (state.mode === 'official' && !state.attempt?.submitted) {
        state.cbtHideClock = !state.cbtHideClock;
        updateCbtTimerDisplay();
      }
    });

    els.cbtProgressPill.addEventListener('click', () => {
      const screen = getCbtScreen();
      const locked = screen?.section === 'listening' && state.mode === 'official' && !state.attempt?.submitted;
      if (!locked) openCbtNavDialog();
    });

    els.cbtSubmitBtn.addEventListener('click', openCbtSubmitDialog);
    els.cbtNavListBtn.addEventListener('click', openCbtNavDialog);
    els.cbtNavDialogClose.addEventListener('click', () => els.cbtNavDialog.close());
    els.cbtSubmitDialogX.addEventListener('click', () => els.cbtSubmitDialog.close());

    els.cbtSubmitDialog.addEventListener('close', () => {
      const choice = els.cbtSubmitDialog.returnValue;
      els.cbtSubmitDialog.returnValue = '';
      if (choice === 'confirm') {
        submitCurrentTest(false);
      }
    });

    const handleCbtTileJump = (dialog) => (e) => {
      const tile = e.target.closest('[data-cbt-jump-q]');
      if (!tile || tile.disabled) return;
      const qNum = Number(tile.dataset.cbtJumpQ);
      if (dialog.open) dialog.close();
      goToCbtScreen(findCbtScreenIndexByQuestion(qNum));
    };
    els.cbtNavDialogBody.addEventListener('click', handleCbtTileJump(els.cbtNavDialog));
    els.cbtSubmitDialogBody.addEventListener('click', handleCbtTileJump(els.cbtSubmitDialog));

    els.cbtPrevBtn.addEventListener('click', () => {
      if (!els.cbtPrevBtn.disabled) goToCbtScreen(state.cbtScreenIndex - 1);
    });

    els.cbtNextBtn.addEventListener('click', () => {
      if (!els.cbtNextBtn.disabled) goToCbtScreen(state.cbtScreenIndex + 1);
    });

    els.cbtLcNextBtn.addEventListener('click', () => {
      goToCbtScreen(state.cbtScreenIndex + 1, { autoplay: !els.audioEl.paused });
    });

    els.cbtLcToRcBtn.addEventListener('click', () => {
      els.audioEl.pause();
      goToCbtScreen(findCbtFirstReadingIndex());
    });

    els.cbtMarkCheckbox.addEventListener('change', (e) => {
      const screen = getCbtScreen();
      if (!screen || !state.attempt || state.attempt.submitted) return;
      const flags = new Set(state.attempt.flags || []);
      for (const n of screen.numbers) {
        if (e.target.checked) flags.add(n);
        else flags.delete(n);
      }
      state.attempt.flags = Array.from(flags).sort((a, b) => a - b);
      saveAttempt();
      renderPalette();
    });

    els.cbtRightContent.addEventListener('change', (e) => {
      const radio = e.target.closest('input[type="radio"][data-cbt-q]');
      if (!radio || !state.attempt || state.attempt.submitted) return;
      const qNum = String(radio.dataset.cbtQ);
      const opt = radio.dataset.cbtOpt;
      state.attempt.answers[qNum] = opt;
      if (state.attempt.eliminated && Array.isArray(state.attempt.eliminated[qNum])) {
        state.attempt.eliminated[qNum] = state.attempt.eliminated[qNum].filter((x) => x !== opt);
        if (state.attempt.eliminated[qNum].length === 0) delete state.attempt.eliminated[qNum];
      }
      saveAttempt();
      updateAnsweredBadge();
      renderPalette();
      for (const card of radio.closest('.cbt-radio-list').querySelectorAll('.cbt-radio-card')) {
        const inp = card.querySelector('input[type="radio"]');
        card.classList.toggle('is-selected', Boolean(inp && inp.checked));
      }
    });

    document.addEventListener('keydown', (e) => {
      if (state.uiMode !== 'cbt' || !state.activeTestKey) return;
      if (els.cbtNavDialog.open || els.cbtSubmitDialog.open || els.scoreDialog.open) return;
      if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
      if (e.key === 'ArrowLeft' && !els.cbtPrevBtn.hidden && !els.cbtPrevBtn.disabled) {
        e.preventDefault();
        goToCbtScreen(state.cbtScreenIndex - 1);
      } else if (e.key === 'ArrowRight' && !els.cbtNextBtn.hidden && !els.cbtNextBtn.disabled) {
        e.preventDefault();
        goToCbtScreen(state.cbtScreenIndex + 1);
      }
    });

    els.resetBtn.addEventListener('click', () => els.resetDialog.showModal());
    els.resetDialog.addEventListener('close', () => {
      const choice = els.resetDialog.returnValue;
      els.resetDialog.returnValue = '';
      if (choice === 'confirm' && state.activeTestKey) {
        state.attempt = defaultAttempt(state.uiMode === 'cbt');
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
      const openCbtBtn = e.target.closest('[data-open-cbt]');
      if (openCbtBtn) {
        openTest(openCbtBtn.dataset.openCbt, 1, 'cbt');
        return;
      }
      const openBtn = e.target.closest('[data-open-test]');
      if (openBtn) {
        openTest(openBtn.dataset.openTest, 1, 'study');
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
      syncCbtAudioUi();
    });

    els.audioEl.addEventListener('pause', () => {
      els.audioPlayBtn.textContent = 'Play';
      updateAudioPlayButtons();
      syncCbtAudioUi();
      if (state.attemptDirtyLocal) {
        saveAttempt('debounced');
      }
    });

    els.audioEl.addEventListener('ended', () => {
      const testData = state.activeTestKey ? state.testCache.get(state.activeTestKey) : null;
      if (state.uiMode === 'cbt' && isMultiTrack(testData)) {
        const screen = getCbtScreen();
        if (screen && screen.section === 'listening' && state.cbtAutoAdvance) {
          const firstReadingIdx = findCbtFirstReadingIndex();
          clearCbtAutoAdvance();
          state.cbtAutoAdvanceTimer = setTimeout(() => {
            if (state.uiMode !== 'cbt' || !state.activeTestKey) return;
            if (state.cbtScreenIndex + 1 < firstReadingIdx) {
              goToCbtScreen(state.cbtScreenIndex + 1, { autoplay: true });
            } else {
              goToCbtScreen(firstReadingIdx, { autoplay: false });
            }
          }, 1200);
          return;
        }
      }
      if (isMultiTrack(testData) && state.audioTrackIndex + 1 < testData.audio_tracks.length) {
        loadAudioTrack(state.audioTrackIndex + 1, true, true);
      }
    });

    els.audioEl.addEventListener('loadedmetadata', () => {
      if (state.attempt && state.attempt.audioTime > 0 && state.attempt.audioTime < els.audioEl.duration) {
        els.audioEl.currentTime = state.attempt.audioTime;
      }
      els.audioTime.textContent = `${formatSec(els.audioEl.currentTime)} / ${formatSec(els.audioEl.duration || 0)}`;
      syncCbtAudioUi();
    });

    els.audioEl.addEventListener('timeupdate', () => {
      const cur = els.audioEl.currentTime || 0;
      const dur = els.audioEl.duration || 0;
      els.audioTime.textContent = `${formatSec(cur)} / ${formatSec(dur)}`;
      if (dur > 0) {
        els.audioSeek.value = String((cur / dur) * 100);
      }
      if (state.uiMode === 'cbt') {
        const clockText = `${formatSec(cur)} / ${formatSec(dur)}`;
        if (els.cbtLcClock) els.cbtLcClock.textContent = clockText;
        if (els.cbtAudioMiniClock) els.cbtAudioMiniClock.textContent = clockText;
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
      state.uiMode = prefs.uiMode === 'cbt' ? 'cbt' : 'study';
      state.showScript = Boolean(prefs.showScript);
      state.blindListening = Boolean(prefs.blindListening);
      els.modeSelect.value = state.mode;
      els.scriptToggle.checked = state.showScript;
      els.blindToggle.checked = state.blindListening;
      const savedKey = normalizeTestKey(prefs.activeTestKey || prefs.activeTestId);
      if (savedKey) {
        const savedCbtIdx = Number.isFinite(prefs.cbtScreenIndex) ? prefs.cbtScreenIndex : null;
        await openTest(savedKey, prefs.activePart || 1, state.uiMode, savedCbtIdx);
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
      if (state.uiMode === 'cbt') renderCbtScreen(false);
      else renderActivePart();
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
