// x-bulk-blocker: bulk block script for X (Twitter)
// Usage: paste into the browser console on https://x.com/home, then paste or
// load your username list in the panel that appears.

(() => {
  // Configurable settings
  const DELAY_MIN = 2000;          // Min delay between blocks (ms)
  const DELAY_MAX = 5000;          // Max delay between blocks (ms)
  const LOAD_TIMEOUT = 12000;      // Max wait for a profile to load (ms)
  const UI_TIMEOUT = 5000;         // Max wait for menus / dialogs (ms)
  const VERIFY_TIMEOUT = 8000;     // Max wait for X's answer to the block request (ms)
  const SETTLE_MS = 3000;          // Fallback check: wait this long before trusting the page's "Blocked" state
  const MAX_CONSECUTIVE_FAILS = 3; // Pause after this many failures in a row
  const BACKOFF_MS = 10 * 60 * 1000; // Pause length when failures pile up (ms)
  const BATCH_SIZE = 100;          // After this many new blocks, take a longer break
  const BATCH_PAUSE_MS = 15 * 60 * 1000; // Length of that break (ms)
  const RATE_LIMIT_PAUSE_MS = 15 * 60 * 1000; // Wait when X answers "rate limit exceeded", then retry the same user (ms)
  const MAX_RATE_LIMIT_RETRIES = 3; // Stop the run if X still rate-limits after this many waits in a row
  const STORAGE_KEY = 'x-bulk-blocker:progress';

  // Words X shows in your interface language. Defaults are English; add your
  // language's words if X is set to another language.
  const BLOCK_WORDS = ['Block'];              // menu item "Block @name" and the dialog's confirm button
  const UNBLOCK_WORDS = ['Unblock', 'Blocked']; // header button / menu item once someone is blocked
  const MORE_WORDS = ['More'];                // aria-label of the profile's "..." button

  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  const RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'settings', 'i', 'search', 'compose', 'login', 'logout', 'tos', 'privacy']);

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const randomDelay = () => Math.random() * (DELAY_MAX - DELAY_MIN) + DELAY_MIN;

  // Turn raw text into a clean, deduplicated list of handles.
  // Accepts one per line, or separated by spaces/commas; "@name"; and x.com / twitter.com profile URLs.
  // Lines starting with # are comments.
  function parseUsernames(text) {
    const valid = [];
    const invalid = [];
    const seen = new Set();
    const tokens = text
      .split(/\r?\n/)
      .filter(line => !line.trim().startsWith('#'))
      .join(' ')
      .split(/[\s,;]+/)
      .filter(Boolean);

    for (const raw of tokens) {
      let name = raw;
      const url = raw.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^/?#]+)/i);
      if (url) name = url[1];
      name = name.replace(/^@/, '');
      if (!HANDLE_RE.test(name) || RESERVED.has(name.toLowerCase())) {
        invalid.push(raw);
        continue;
      }
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      valid.push(name);
    }
    return { valid, invalid };
  }

  // Poll until check() returns something truthy; resolve with it, or null after timeout.
  async function waitFor(check, timeout) {
    const end = Date.now() + timeout;
    while (true) {
      const found = check();
      if (found) return found;
      if (Date.now() >= end) return null;
      await sleep(150);
    }
  }

  // Client-side navigation through X's history-based router.
  function navigateTo(path) {
    if (window.location.pathname === path) return;
    history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  }

  function pressEscape() {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  }

  // X no longer puts data-testid on profile pages, so elements are found by
  // aria-label and menu text. Those are in the interface language: see BLOCK_WORDS.
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const label = el => (el.getAttribute('aria-label') || el.textContent || '').trim();

  // Buttons of the profile header and top bar (everything in <main> outside posts and menus).
  function headerButtons() {
    const main = document.querySelector('main') || document.body;
    return [...main.querySelectorAll('button,[role="button"]')]
      .filter(b => !b.closest('article') && !b.closest('[role="menu"]'));
  }

  // The Follow / Following / Unblock button: the header button whose aria-label names @username.
  function profileButton(username) {
    // Anchored at the end, so a short handle never matches a longer one that starts with it.
    const re = new RegExp(`@${escapeRe(username)}$`, 'i');
    return headerButtons().find(b => re.test((b.getAttribute('aria-label') || '').trim()));
  }

  function isBlockedButton(btn) {
    if (!btn) return false;
    if ((btn.dataset.testid || '').endsWith('-unblock')) return true;
    const re = new RegExp(`^(${UNBLOCK_WORDS.map(escapeRe).join('|')})\\b`, 'i');
    return re.test(label(btn)) || re.test(btn.textContent.trim());
  }

  function menuItems() {
    return [...document.querySelectorAll('[role="menu"] [role="menuitem"]')];
  }

  // Menu item "<word> @username", matched exactly, so a Mute or Report item never counts as Block
  // (even when the handle itself contains the word).
  function findMenuItem(words, username, testid) {
    const re = new RegExp(`^(${words.map(escapeRe).join('|')})\\s*@${escapeRe(username)}$`, 'i');
    return menuItems().find(m => m.dataset.testid === testid || re.test(m.textContent.trim()));
  }

  // The header "More" (...) menu button: try each candidate until one opens a menu about @username.
  async function openProfileMenu(username) {
    const handle = '@' + username.toLowerCase();
    const candidates = headerButtons().filter(b =>
      b.dataset.testid === 'userActions' ||
      b.getAttribute('aria-haspopup') === 'menu' ||
      MORE_WORDS.some(w => (b.getAttribute('aria-label') || '').toLowerCase() === w.toLowerCase()));
    for (const btn of candidates) {
      btn.click();
      const opened = await waitFor(() => menuItems().some(m => m.textContent.toLowerCase().includes(handle)), UI_TIMEOUT);
      if (opened) return true;
      pressEscape();
      await sleep(300);
    }
    return false;
  }

  // The confirm button in the "Block @username?" dialog.
  function findConfirmButton() {
    const byTestid = document.querySelector('[data-testid="confirmationSheetConfirm"]');
    if (byTestid) return byTestid;
    const re = new RegExp(`^(${BLOCK_WORDS.map(escapeRe).join('|')})$`, 'i');
    const dialogs = document.querySelectorAll('[role="alertdialog"], [role="dialog"]');
    for (const d of dialogs) {
      const btn = [...d.querySelectorAll('button,[role="button"]')].find(b => re.test(b.textContent.trim()));
      if (btn) return btn;
    }
    return null;
  }

  // Record X's responses to block requests (REST blocks/create or a GraphQL *Block* mutation),
  // by wrapping fetch and XMLHttpRequest. Read-only: requests are passed through unchanged.
  const BLOCK_API_RE = /\/blocks\/create(\.json)?\b|\/graphql\/[^/]+\/(?!\w*Unblock)\w*Block\w*/i;
  const blockResponses = typeof window === 'undefined' ? []
    : window.__xbbBlockResponses || (window.__xbbBlockResponses = []);
  function installNetworkHook() {
    if (window.__xbbHooked) return;
    window.__xbbHooked = true;
    const record = (url, status, body) => blockResponses.push({ url, status, body: String(body || ''), at: Date.now() });

    const origFetch = window.fetch;
    window.fetch = async function (input, init) {
      const res = await origFetch.apply(this, arguments);
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (BLOCK_API_RE.test(url)) res.clone().text().then(body => record(url, res.status, body), () => record(url, res.status, ''));
      return res;
    };

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__xbbUrl = String(url);
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      if (BLOCK_API_RE.test(this.__xbbUrl || '')) {
        this.addEventListener('loadend', () => {
          let body = '';
          try { body = this.responseType === '' || this.responseType === 'text' ? this.responseText : JSON.stringify(this.response); } catch { }
          record(this.__xbbUrl, this.status, body);
        });
      }
      return origSend.apply(this, arguments);
    };
  }

  function parseJson(text) {
    try { return JSON.parse(text); } catch { return null; }
  }

  // A recorded response counts for @username unless it names a different user.
  function responseIsFor(response, username) {
    const json = parseJson(response.body);
    const name = json && (json.screen_name || (json.user && json.user.screen_name));
    return !name || name.toLowerCase() === username.toLowerCase();
  }

  // The profile header of @username is on screen: its /username/photo link plus a "..." menu button.
  function profileLoaded(username) {
    const main = document.querySelector('main');
    if (!main) return false;
    const photo = `/${username}/photo`.toLowerCase();
    const hasHeader = [...main.querySelectorAll('a[href]')]
      .some(a => (a.getAttribute('href') || '').toLowerCase() === photo && !a.closest('article'));
    const hasMenu = headerButtons().some(b =>
      b.dataset.testid === 'userActions' || b.getAttribute('aria-haspopup') === 'menu');
    return hasHeader && hasMenu;
  }

  function findToast() {
    return document.querySelector('[data-testid="toast"], [role="alert"]');
  }

  // Returns 'blocked' | 'already' | 'unverified'; throws on failure.
  async function blockUser(username) {
    blockResponses.length = 0; // only this user's response matters; keeps memory flat on long runs
    navigateTo(`/${username}`);

    // Profile is ready when its header (the /username/photo link) and its "..." menu button are there.
    // The Follow/Unblock button is not used for this: some profiles (e.g. accounts that blocked you) have none.
    const ready = await waitFor(() => profileLoaded(username), LOAD_TIMEOUT);
    if (!ready) throw new Error('Profile did not load (missing, suspended, or slow network)');
    if (isBlockedButton(profileButton(username))) return 'already';

    if (!(await openProfileMenu(username))) throw new Error('Profile menu (...) not found');

    const blockItem = findMenuItem(BLOCK_WORDS, username, 'block');
    if (!blockItem) {
      const unblockItem = findMenuItem(UNBLOCK_WORDS, username, 'unblock');
      pressEscape();
      if (unblockItem) return 'already';
      throw new Error('Block menu item not found (check BLOCK_WORDS for your X language)');
    }
    blockItem.click();

    const confirmBtn = await waitFor(findConfirmButton, UI_TIMEOUT);
    if (!confirmBtn) {
      pressEscape();
      throw new Error('Confirm button not found');
    }
    const clickedAt = Date.now();
    confirmBtn.click();

    // Verify with X's own answer to the block request. The "Blocked" button alone is not
    // proof: X flips it optimistically, before its server accepts (or rejects) the block.
    // X answers POST api.x.com/1.1/blocks/create.json with the blocked user's JSON (screen_name included).
    const response = await waitFor(() => blockResponses.find(r => r.at >= clickedAt && responseIsFor(r, username)), VERIFY_TIMEOUT);
    if (response) {
      const json = parseJson(response.body);
      const codes = ((json && json.errors) || []).map(e => e && e.code);
      const ok = response.status >= 200 && response.status < 300 && codes.length === 0;
      if (!ok) {
        const error = new Error(`X refused the block (HTTP ${response.status}): ${response.body.replace(/\s+/g, ' ').slice(0, 200)}`);
        if (response.status === 429 || codes.includes(88)) error.kind = 'rate-limit';
        // 326: account temporarily locked, 64: account suspended, 32/215: not logged in.
        else if (codes.some(c => [326, 64, 32, 215].includes(c))) error.kind = 'stop';
        throw error;
      }
      return 'blocked';
    }

    // No block request seen (X may have changed how it sends it): fall back to the page.
    // Wait for the UI to settle, since an optimistic "Blocked" can revert or be followed by an error toast.
    await sleep(SETTLE_MS);
    const btn = profileButton(username);
    const shownBlocked = isBlockedButton(btn);
    const toast = findToast();
    if (toast && !shownBlocked) throw new Error(`X reported: "${toast.textContent.trim()}"`);
    if (btn && !shownBlocked) throw new Error('Block did not stick (profile is not shown as blocked)');
    return 'unverified';
  }

  // Progress = the set of usernames already handled (blocked / already blocked / unverified).
  // Failed users are never recorded, so a re-run always retries them.
  function loadDone() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      return new Set(Array.isArray(saved && saved.done) ? saved.done : []);
    } catch { return new Set(); }
  }
  function saveDone(done) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ done: [...done], savedAt: Date.now() }));
  }

  // Overlay panel with a textarea and file picker. Resolves with the text, or null on cancel.
  function askForList() {
    return new Promise(resolve => {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;font:14px system-ui,sans-serif';
      wrap.innerHTML = `
        <div style="background:#fff;color:#0f1419;padding:20px;border-radius:12px;width:min(480px,90vw);display:flex;flex-direction:column;gap:10px">
          <strong style="font-size:16px">x-bulk-blocker</strong>
          <label for="xbb-text">Usernames: one per line, or separated by spaces or commas. "@name" and profile links work; lines starting with # are ignored.</label>
          <textarea id="xbb-text" rows="12" style="font:13px monospace;padding:8px;border:1px solid #cfd9de;border-radius:8px;resize:vertical"></textarea>
          <label>Or load a .txt file: <input id="xbb-file" type="file" accept=".txt,.csv,text/plain"></label>
          <div style="display:flex;gap:8px;justify-content:flex-end">
            <button id="xbb-cancel" type="button" style="padding:8px 16px;border-radius:999px;border:1px solid #cfd9de;background:#fff;cursor:pointer">Cancel</button>
            <button id="xbb-start" type="button" style="padding:8px 16px;border-radius:999px;border:0;background:#f4212e;color:#fff;font-weight:600;cursor:pointer">Start blocking</button>
          </div>
        </div>`;
      document.body.appendChild(wrap);
      const textarea = wrap.querySelector('#xbb-text');
      textarea.focus();
      wrap.querySelector('#xbb-file').addEventListener('change', async e => {
        const file = e.target.files[0];
        if (file) textarea.value = await file.text();
      });
      const done = value => { wrap.remove(); resolve(value); };
      wrap.querySelector('#xbb-cancel').addEventListener('click', () => done(null));
      wrap.querySelector('#xbb-start').addEventListener('click', () => done(textarea.value));
    });
  }

  async function main() {
    installNetworkHook();
    const text = await askForList();
    if (text === null) return console.log('Cancelled.');

    const { valid: usernames, invalid } = parseUsernames(text);
    if (invalid.length) console.warn(`Skipping ${invalid.length} invalid entr${invalid.length === 1 ? 'y' : 'ies'}:`, invalid);
    if (usernames.length === 0) return console.log('No valid usernames provided.');

    let done = loadDone();
    let queue = usernames;
    const handled = usernames.filter(u => done.has(u.toLowerCase()));
    if (handled.length) {
      if (confirm(`${handled.length} of these ${usernames.length} users were already handled in an earlier run.\nOK: skip them. Cancel: process the whole list again.`)) {
        queue = usernames.filter(u => !done.has(u.toLowerCase()));
      } else {
        done = new Set();
        saveDone(done);
      }
    }
    if (queue.length === 0) return console.log('Nothing left to do: every user in this list was already handled.');

    console.log(`Blocking ${queue.length} of ${usernames.length} users. Delay ${DELAY_MIN / 1000}-${DELAY_MAX / 1000}s, break every ${BATCH_SIZE} blocks.`);

    const stats = { blocked: [], already: [], unverified: [], failed: [] };
    const control = { stopped: false };
    const status = createStatusBox(() => { control.stopped = true; });
    const update = (text) => status.set(`${stats.blocked.length + stats.already.length + stats.unverified.length + stats.failed.length}/${queue.length} done · ` +
      `blocked ${stats.blocked.length} · already ${stats.already.length} · failed ${stats.failed.length}` + (text ? `\n${text}` : ''));
    // Sleep that ends early when Stop is pressed.
    const pause = async (ms, text) => {
      const end = Date.now() + ms;
      while (!control.stopped && Date.now() < end) {
        update(`${text} (${Math.ceil((end - Date.now()) / 60000)} min left)`);
        await sleep(Math.min(5000, end - Date.now()));
      }
    };
    let consecutiveFails = 0;
    let blocksSinceBreak = 0;
    let stopReason = null;

    for (let i = 0; i < queue.length && !control.stopped; i++) {
      const username = queue[i];
      const tag = `[${i + 1}/${queue.length}] @${username}`;

      // Browsers slow timers to about once a minute in hidden tabs, which breaks every wait in this script.
      if (document.hidden) {
        console.warn('⏸️ Tab is hidden; paused until it is visible again.');
        update('Paused: keep this tab visible');
        await new Promise(resolve => {
          const onVisible = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', onVisible); resolve(); } };
          document.addEventListener('visibilitychange', onVisible);
        });
      }
      update(`Working on @${username}`);

      let outcome;
      let rateLimitRetries = 0;
      while (true) {
        try {
          outcome = await blockUser(username);
        } catch (error) {
          navigateTo('/home');
          if (error.kind === 'rate-limit' && rateLimitRetries < MAX_RATE_LIMIT_RETRIES && !control.stopped) {
            rateLimitRetries++;
            console.warn(`⏸️ ${tag}: X says rate limit exceeded. Waiting ${Math.round(RATE_LIMIT_PAUSE_MS / 60000)} min, then retrying (${rateLimitRetries}/${MAX_RATE_LIMIT_RETRIES}).`);
            await pause(RATE_LIMIT_PAUSE_MS, 'Rate limited by X, waiting');
            if (control.stopped) { outcome = 'failed'; break; }
            continue;
          }
          outcome = 'failed';
          console.error(`❌ ${tag}: ${error.message}`);
          if (error.kind === 'rate-limit') stopReason = 'X kept rate-limiting after several long waits. Try again tomorrow.';
          if (error.kind === 'stop') stopReason = 'X reported an account problem (locked, suspended, or logged out). Check your account before running again.';
        }
        break;
      }
      stats[outcome].push(username);
      if (outcome === 'blocked') console.log(`✅ ${tag} blocked`);
      if (outcome === 'already') console.log(`↩️ ${tag} was already blocked`);
      if (outcome === 'unverified') console.warn(`⚠️ ${tag}: shown as blocked, but X's server response was not seen; check manually`);

      if (outcome !== 'failed') {
        done.add(username.toLowerCase());
        saveDone(done);
      }
      navigateTo('/home');
      if (stopReason) {
        console.error(`🛑 Stopped: ${stopReason}`);
        break;
      }
      if (i === queue.length - 1) break;

      consecutiveFails = outcome === 'failed' ? consecutiveFails + 1 : 0;
      if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
        console.warn(`⏸️ ${consecutiveFails} failures in a row; X may be rate-limiting. Pausing ${Math.round(BACKOFF_MS / 60000)} min...`);
        await pause(BACKOFF_MS, 'Several failures in a row, waiting');
        consecutiveFails = 0;
        continue;
      }

      if (outcome === 'blocked' && ++blocksSinceBreak >= BATCH_SIZE) {
        console.log(`☕ ${BATCH_SIZE} blocks done; taking a ${Math.round(BATCH_PAUSE_MS / 60000)} min break.`);
        await pause(BATCH_PAUSE_MS, 'Break between batches');
        blocksSinceBreak = 0;
        continue;
      }

      const delay = randomDelay();
      console.log(`⏳ Waiting ${Math.round(delay / 1000)}s...`);
      await pause(delay, 'Waiting');
    }

    if (control.stopped) console.warn('🛑 Stopped by you. Run again with the same list to continue.');
    if (stats.failed.length === 0 && !control.stopped && !stopReason) localStorage.removeItem(STORAGE_KEY);
    const summary = `Blocked: ${stats.blocked.length}, already blocked: ${stats.already.length}, unverified: ${stats.unverified.length}, failed: ${stats.failed.length}.`;
    console.log(`🎉 Finished. ${summary}`);
    if (stats.unverified.length) console.log('Unverified (check manually):\n' + stats.unverified.join('\n'));
    if (stats.failed.length) console.log('Failed (paste these to retry):\n' + stats.failed.join('\n'));
    console.log('Blocked list: https://x.com/settings/blocked/all');
    status.finish(`${control.stopped ? 'Stopped' : stopReason ? 'Stopped: ' + stopReason : 'Finished'}\n${summary}`);
  }

  // Small fixed box with live progress and a Stop button.
  function createStatusBox(onStop) {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#fff;color:#0f1419;border:1px solid #cfd9de;border-radius:12px;padding:12px 14px;font:13px system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.2);max-width:320px;display:flex;flex-direction:column;gap:8px';
    box.innerHTML = '<strong>x-bulk-blocker</strong><div id="xbb-status" style="white-space:pre-line"></div><button id="xbb-stop" type="button" style="padding:6px 12px;border-radius:999px;border:1px solid #cfd9de;background:#fff;cursor:pointer">Stop</button>';
    document.body.appendChild(box);
    const text = box.querySelector('#xbb-status');
    const button = box.querySelector('#xbb-stop');
    button.addEventListener('click', () => {
      if (button.textContent === 'Close') return box.remove();
      button.disabled = true;
      button.textContent = 'Stopping...';
      onStop();
    });
    return {
      set: value => { text.textContent = value; },
      finish: value => { text.textContent = value; button.disabled = false; button.textContent = 'Close'; },
    };
  }

  // Exposed for testing outside the browser.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { parseUsernames };
  } else {
    main().catch(err => console.error('x-bulk-blocker stopped:', err));
  }
})();
