import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyAcKZt7E0UWqODFRXKipvRw3Tj0jpr3IJg',
  authDomain: 'toeic-d2cba.firebaseapp.com',
  projectId: 'toeic-d2cba',
  storageBucket: 'toeic-d2cba.firebasestorage.app',
  messagingSenderId: '968431899754',
  appId: '1:968431899754:web:68855b31610c221c1ca613',
};

const SYNC_META_KEY = '_toeic_sync_meta';
const VALID_KEY_RE = /^toeic_[A-Za-z0-9_-]+$/;
const DEBOUNCE_MS = 2000;

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

let currentUser = null;
let pendingHydrationNotify = false;
let debounceTimer = null;
let flushInFlight = null;
let snapshotProvider = null;
const hydratedListeners = [];

const pendingWrites = new Map(); // key -> { value: string, updatedAt: number }
const pendingDeletes = new Set(); // key

const ui = {
  controls: document.getElementById('auth-controls'),
  signinBtn: document.getElementById('auth-signin-btn'),
  userGroup: document.getElementById('auth-user-group'),
  userName: document.getElementById('auth-user-name'),
  statusBadge: document.getElementById('auth-sync-status'),
  signoutBtn: document.getElementById('auth-signout-btn'),
  liveRegion: document.getElementById('auth-live-status'),
};

function readSyncMeta() {
  try {
    const raw = localStorage.getItem(SYNC_META_KEY);
    if (!raw) return { lastUid: null, timestamps: {} };
    const parsed = JSON.parse(raw);
    return {
      lastUid: parsed.lastUid || null,
      timestamps: parsed.timestamps && typeof parsed.timestamps === 'object' ? parsed.timestamps : {},
    };
  } catch {
    return { lastUid: null, timestamps: {} };
  }
}

function writeSyncMeta(meta) {
  try {
    localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage quota errors
  }
}

function setLocalTimestamp(key, ts) {
  const meta = readSyncMeta();
  meta.timestamps[key] = ts;
  writeSyncMeta(meta);
}

function deleteLocalTimestamp(key) {
  const meta = readSyncMeta();
  delete meta.timestamps[key];
  writeSyncMeta(meta);
}

function inferTimestamp(key, rawValue, meta) {
  const recorded = meta.timestamps[key];
  if (typeof recorded === 'number' && Number.isFinite(recorded) && recorded > 0) {
    return recorded;
  }
  try {
    const parsed = JSON.parse(rawValue);
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.updatedAt === 'string') {
        const ms = Date.parse(parsed.updatedAt);
        if (Number.isFinite(ms)) return ms;
      }
      if (Array.isArray(parsed)) {
        let maxMs = 0;
        for (const item of parsed) {
          const ms = item && typeof item.submittedAt === 'string' ? Date.parse(item.submittedAt) : 0;
          if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
        }
        if (maxMs > 0) return maxMs;
      }
    }
  } catch {
    // Fallback below
  }
  return 1;
}

function mergeHistoryStrings(localRaw, remoteRaw) {
  try {
    const localArr = JSON.parse(localRaw);
    const remoteArr = JSON.parse(remoteRaw);
    if (!Array.isArray(localArr) || !Array.isArray(remoteArr)) return null;
    const seen = new Map();
    for (const item of [...remoteArr, ...localArr]) {
      if (!item || typeof item !== 'object') continue;
      const dedupeKey = `${item.testKey || item.testId || ''}|${item.submittedAt || ''}`;
      if (!seen.has(dedupeKey)) {
        seen.set(dedupeKey, item);
      }
    }
    const merged = Array.from(seen.values())
      .sort((a, b) => (Date.parse(b.submittedAt || '') || 0) - (Date.parse(a.submittedAt || '') || 0))
      .slice(0, 100);
    return JSON.stringify(merged);
  } catch {
    return null;
  }
}

function setStatus(text, stateClass = '', announce = false) {
  if (ui.statusBadge) {
    ui.statusBadge.textContent = text;
    ui.statusBadge.className = `sync-status${stateClass ? ` ${stateClass}` : ''}`;
  }
  if (announce && ui.liveRegion) {
    ui.liveRegion.textContent = '';
    requestAnimationFrame(() => {
      if (ui.liveRegion) ui.liveRegion.textContent = text;
    });
  }
}

function renderAuthUI(user) {
  if (!ui.controls) return;
  ui.controls.hidden = false;
  if (user) {
    if (ui.signinBtn) ui.signinBtn.hidden = true;
    if (ui.userGroup) ui.userGroup.hidden = false;
    if (ui.userName) {
      ui.userName.textContent = user.displayName || user.email || 'Account';
      ui.userName.title = user.email || '';
    }
  } else {
    if (ui.signinBtn) ui.signinBtn.hidden = false;
    if (ui.userGroup) ui.userGroup.hidden = true;
    setStatus('', '');
  }
}

function notifyHydrated() {
  if (hydratedListeners.length === 0) {
    pendingHydrationNotify = true;
    return;
  }
  pendingHydrationNotify = false;
  for (const fn of hydratedListeners) {
    try {
      fn();
    } catch (err) {
      console.error('Hydration listener failed:', err);
    }
  }
}

function listLocalToeicEntries() {
  const entries = new Map();
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i);
    if (k && VALID_KEY_RE.test(k)) {
      const v = localStorage.getItem(k);
      if (typeof v === 'string') entries.set(k, v);
    }
  }
  return entries;
}

function clearLocalToeicEntries() {
  const toRemove = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i);
    if (k && VALID_KEY_RE.test(k)) toRemove.push(k);
  }
  for (const k of toRemove) {
    localStorage.removeItem(k);
  }
}

async function pullAndMerge(user) {
  setStatus('Syncing...', 'is-pending');
  const meta = readSyncMeta();
  const switchedAccount = Boolean(meta.lastUid && meta.lastUid !== user.uid);

  try {
    const colRef = collection(db, 'users', user.uid, 'progress');
    const snap = await getDocs(colRef);

    if (switchedAccount) {
      clearLocalToeicEntries();
      meta.timestamps = {};
    }

    const remoteMap = new Map();
    snap.forEach((docSnap) => {
      const key = docSnap.id;
      const data = docSnap.data();
      if (VALID_KEY_RE.test(key) && data && typeof data.value === 'string') {
        const updatedAt = typeof data.updatedAt === 'number' ? data.updatedAt : 0;
        remoteMap.set(key, { value: data.value, updatedAt });
      }
    });

    const localMap = listLocalToeicEntries();
    const allKeys = new Set([...remoteMap.keys(), ...localMap.keys()]);
    let changedLocal = switchedAccount;

    for (const key of allKeys) {
      const localRaw = localMap.get(key);
      const remote = remoteMap.get(key);

      if (remote && localRaw === undefined) {
        localStorage.setItem(key, remote.value);
        meta.timestamps[key] = remote.updatedAt || Date.now();
        changedLocal = true;
      } else if (!remote && localRaw !== undefined) {
        const ts = inferTimestamp(key, localRaw, meta);
        meta.timestamps[key] = ts;
        pendingWrites.set(key, { value: localRaw, updatedAt: ts });
      } else if (remote && localRaw !== undefined) {
        if (key === 'toeic_history') {
          const merged = mergeHistoryStrings(localRaw, remote.value);
          if (merged) {
            const ts = Math.max(inferTimestamp(key, localRaw, meta), remote.updatedAt || 0, Date.now());
            if (merged !== localRaw) {
              localStorage.setItem(key, merged);
              changedLocal = true;
            }
            meta.timestamps[key] = ts;
            if (merged !== remote.value) {
              pendingWrites.set(key, { value: merged, updatedAt: ts });
            }
            continue;
          }
        }

        const localTs = inferTimestamp(key, localRaw, meta);
        const remoteTs = remote.updatedAt || 0;
        if (remoteTs > localTs) {
          if (remote.value !== localRaw) {
            localStorage.setItem(key, remote.value);
            changedLocal = true;
          }
          meta.timestamps[key] = remoteTs;
        } else if (localTs > remoteTs && localRaw !== remote.value) {
          meta.timestamps[key] = localTs;
          pendingWrites.set(key, { value: localRaw, updatedAt: localTs });
        }
      }
    }

    meta.lastUid = user.uid;
    writeSyncMeta(meta);

    if (changedLocal) {
      notifyHydrated();
    }

    if (pendingWrites.size > 0 || pendingDeletes.size > 0) {
      await flush();
    } else {
      setStatus('Synced', 'is-synced', true);
    }
  } catch (err) {
    console.error('Firestore pull failed:', err);
    setStatus(navigator.onLine ? 'Sync error' : 'Offline', 'is-error', true);
  }
}

async function flush() {
  if (!currentUser) return;

  if (typeof snapshotProvider === 'function') {
    const snap = snapshotProvider();
    if (snap && snap.key && typeof snap.value === 'string' && VALID_KEY_RE.test(snap.key)) {
      const ts = Date.now();
      setLocalTimestamp(snap.key, ts);
      pendingDeletes.delete(snap.key);
      pendingWrites.set(snap.key, { value: snap.value, updatedAt: ts });
    }
  }

  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  if (pendingWrites.size === 0 && pendingDeletes.size === 0) return;

  if (flushInFlight) {
    await flushInFlight;
    if (pendingWrites.size === 0 && pendingDeletes.size === 0) return;
  }

  const uid = currentUser.uid;
  const writes = Array.from(pendingWrites.entries());
  const deletes = Array.from(pendingDeletes.values());
  pendingWrites.clear();
  pendingDeletes.clear();

  setStatus('Saving...', 'is-pending');

  const work = (async () => {
    const failedWrites = [];
    const failedDeletes = [];

    await Promise.all([
      ...writes.map(async ([key, payload]) => {
        try {
          await setDoc(doc(db, 'users', uid, 'progress', key), payload);
        } catch (err) {
          console.error(`Failed to sync key "${key}":`, err);
          failedWrites.push([key, payload]);
        }
      }),
      ...deletes.map(async (key) => {
        try {
          await deleteDoc(doc(db, 'users', uid, 'progress', key));
        } catch (err) {
          console.error(`Failed to delete key "${key}":`, err);
          failedDeletes.push(key);
        }
      }),
    ]);

    for (const [key, payload] of failedWrites) {
      if (!pendingWrites.has(key) && !pendingDeletes.has(key)) {
        pendingWrites.set(key, payload);
      }
    }
    for (const key of failedDeletes) {
      if (!pendingWrites.has(key)) {
        pendingDeletes.add(key);
      }
    }

    if (failedWrites.length > 0 || failedDeletes.length > 0) {
      setStatus(navigator.onLine ? 'Sync error' : 'Offline', 'is-error', true);
    } else if (pendingWrites.size === 0 && pendingDeletes.size === 0) {
      setStatus('Synced', 'is-synced');
    }
  })();

  flushInFlight = work;
  try {
    await work;
  } finally {
    if (flushInFlight === work) flushInFlight = null;
  }
}

function pushKey(key, rawString, { immediate = false } = {}) {
  if (!VALID_KEY_RE.test(key) || typeof rawString !== 'string') return;
  const ts = Date.now();
  setLocalTimestamp(key, ts);

  if (!currentUser) return;

  pendingDeletes.delete(key);
  pendingWrites.set(key, { value: rawString, updatedAt: ts });

  if (immediate) {
    flush();
    return;
  }

  setStatus('Unsaved...', 'is-pending');
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    flush();
  }, DEBOUNCE_MS);
}

function deleteKey(key) {
  if (!VALID_KEY_RE.test(key)) return;
  deleteLocalTimestamp(key);

  if (!currentUser) return;

  pendingWrites.delete(key);
  pendingDeletes.add(key);
  flush();
}

async function handleSignIn() {
  if (ui.signinBtn) ui.signinBtn.disabled = true;
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (err && err.code === 'auth/popup-blocked') {
      await signInWithRedirect(auth, provider);
      return;
    }
    if (err && (err.code === 'auth/popup-closed-by-user' || err.code === 'auth/cancelled-popup-request')) {
      return;
    }
    console.error('Google sign-in failed:', err);
    if (err && err.code === 'auth/operation-not-allowed') {
      alert('Google sign-in is not enabled yet. Enable Google under Firebase Console > Authentication > Sign-in method.');
    } else if (err && err.code === 'auth/unauthorized-domain') {
      alert(`This domain (${window.location.hostname}) is not authorized in Firebase Auth Settings.`);
    } else {
      alert(`Sign-in failed: ${err && err.message ? err.message : 'Unknown error'}`);
    }
  } finally {
    if (ui.signinBtn) ui.signinBtn.disabled = false;
  }
}

async function handleSignOut() {
  if (ui.signoutBtn) ui.signoutBtn.disabled = true;
  try {
    await flush();
    await signOut(auth);
    if (ui.liveRegion) ui.liveRegion.textContent = 'Signed out';
  } catch (err) {
    console.error('Sign-out failed:', err);
    alert(`Sign-out failed: ${err && err.message ? err.message : 'Unknown error'}`);
  } finally {
    if (ui.signoutBtn) ui.signoutBtn.disabled = false;
  }
}

if (ui.signinBtn) ui.signinBtn.addEventListener('click', handleSignIn);
if (ui.signoutBtn) ui.signoutBtn.addEventListener('click', handleSignOut);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flush();
  }
});

window.addEventListener('pagehide', () => {
  flush();
});

window.addEventListener('online', () => {
  if (currentUser && (pendingWrites.size > 0 || pendingDeletes.size > 0)) {
    flush();
  }
});

getRedirectResult(auth).catch((err) => {
  if (err) console.error('Redirect sign-in error:', err);
});

onAuthStateChanged(auth, (user) => {
  currentUser = user;
  renderAuthUI(user);
  if (user) {
    pullAndMerge(user);
  } else {
    pendingWrites.clear();
    pendingDeletes.clear();
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }
});

window.toeicSync = {
  pushKey,
  deleteKey,
  flush,
  onHydrated(fn) {
    if (typeof fn !== 'function') return;
    hydratedListeners.push(fn);
    if (pendingHydrationNotify && currentUser) {
      notifyHydrated();
    }
  },
  registerFlushSnapshot(fn) {
    snapshotProvider = typeof fn === 'function' ? fn : null;
  },
};

window.dispatchEvent(new CustomEvent('toeic:sync-ready'));
