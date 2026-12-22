// Keep the original key for guests. Signed-in changes never go into the guest list.
const guestKey = 'algorithm-practice-checklist-reset-v2';

export function readBackup(markdown, ids) {
  const valid = new Set(ids);
  const completed = new Set();
  let section, recognized = 0;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(\d+)\.\s/);
    if (heading) section = heading[1];
    const match = line.match(/^- \[([ xX])\] (.+?)(?: — \[| · \[|$)/);
    if (!match) continue;
    const id = section + ':' + match[2].trim();
    if (!valid.has(id)) continue;
    recognized++;
    if (match[1] !== ' ') completed.add(id);
  }
  if (!recognized) throw new Error('Unrecognized checklist');
  return [...completed];
}

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}

function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

// Preserve explicit unchecks. A legacy browser must never undo a later cloud edit.
export function localAdditions(ids, guest, account) {
  return ids.filter(id => guest?.[id] === true && !(id in account));
}

export class AccountProgress {
  constructor(ids, owner, cloud, update) {
    this.ids = ids;
    this.owner = owner;
    this.cloud = cloud;
    this.update = update;
    this.key = 'leetcode:v1:' + owner;
    this.cache = this.key + ':cache';
    this.pending = new Map();
    this.remote = read(this.cache) || {};
    this.ready = false;
    this.closed = false;
    this.restore();
  }

  // A separate key per question keeps edits made in other tabs intact.
  editKey(id) { return this.key + ':edit:' + id; }

  restore() {
    for (const id of this.ids) {
      if (this.pending.get(id)?.stored === false) continue;
      const entry = read(this.editKey(id));
      if (typeof entry?.done === 'boolean') this.pending.set(id, entry);
      else if (this.pending.get(id)?.stored) this.pending.delete(id);
    }
  }

  snapshot() {
    const result = {...this.remote};
    for (const [id, entry] of this.pending) result[id] = entry.done;
    return result;
  }

  change(changes, seed = false) {
    for (const [id, done] of Object.entries(changes)) {
      const entry = {done, seed, stamp: crypto.randomUUID(), stored: true};
      entry.stored = write(this.editKey(id), entry);
      this.pending.set(id, entry);
    }
    this.update('saving');
    this.sync();
  }

  async flush() {
    if (this.closed) return;
    this.restore();
    const batch = [...this.pending];
    const fresh = await this.cloud.exchange(this.owner, batch);
    if (this.closed) return;
    this.remote = fresh;
    this.ready = true;
    write(this.cache, fresh);
    for (const [id, entry] of batch) {
      // Don't discard a click that arrived while this request was in flight.
      if (read(this.editKey(id))?.stamp === entry.stamp && !write(this.editKey(id), null)) {
        throw new Error('Unable to clear saved edit');
      }
      if (this.pending.get(id)?.stamp === entry.stamp) this.pending.delete(id);
    }
    this.restore();
  }

  async sync() {
    if (this.closed || this.running) return;
    this.running = true;
    try {
      do {
        if (navigator.locks) await navigator.locks.request(this.key, () => this.flush());
        else await this.flush();
      } while (!this.closed && this.pending.size);
      if (!this.closed) this.update('synced');
    } catch {
      if (!this.closed) this.update('error');
    } finally {
      this.running = false;
    }
  }
}

export function connectChecklist(questions, render) {
  const ids = questions.map(q => q.id);
  const element = id => document.getElementById(id);
  const link = element('accountLink');
  const status = element('syncStatus');
  const retry = element('retry');
  const prompt = element('localPrompt');
  let active, client, cloud, guest = {}, previous, additions = [], label;
  let initialized = false;

  function show(next, message, kind = '') {
    status.textContent = message;
    status.dataset.kind = kind;
    retry.hidden = kind !== 'error';
    link.hidden = false;
    const waiting = !!active && !active.ready && kind === 'busy' && !Object.keys(next).length;
    element('download').disabled = element('import').disabled = waiting;
    element('groups').inert = waiting;
    if (!previous || ids.some(id => previous[id] !== !!next[id])) {
      previous = Object.fromEntries(ids.map(id => [id, !!next[id]]));
      render(previous);
    }
  }

  function showGuest(failed = false) {
    prompt.hidden = true;
    link.href = '/login?next=leetcode';
    link.textContent = 'Log in to sync';
    if (failed) show(guest, 'Account unavailable · local only', 'error');
    else show(guest, 'Saved in this browser');
  }

  function showAccount(stage) {
    const current = active.snapshot();
    link.href = '/me';
    link.textContent = label;
    additions = localAdditions(ids, read(guestKey), current);
    prompt.hidden = !active.ready || !additions.length ||
      read(active.key + ':skipped') === JSON.stringify(additions);
    if (!prompt.hidden) {
      const count = additions.length;
      element('localSummary').textContent = count === 1
        ? 'One completed question is only on this device. Add it to ' + label + '?'
        : count + ' completed questions are only on this device. Add them to ' + label + '?';
    }
    if (stage === 'error') {
      const unsaved = [...active.pending.values()].some(entry => !entry.stored);
      const message = unsaved ? 'Not saved · keep this tab open' :
        active.pending.size ? 'Saved on device · sync pending' :
        'Cloud unavailable · showing local data';
      show(current, message, 'error');
    } else if (stage === 'synced') {
      if (prompt.hidden) show(current, 'Synced', 'ok');
      else show(current, 'Account loaded · local progress available');
    } else show(current, stage === 'saving' ? 'Saving…' : 'Loading progress…', 'busy');
  }

  function useSession(session, failed = false) {
    const user = session?.user;
    if (initialized && (user?.id ?? null) === (active?.owner ?? null) && !failed) return;
    initialized = true;
    if (active) active.closed = true;
    active = null;
    element('notice').hidden = true;
    if (!user) {
      guest = read(guestKey) || {};
      showGuest(failed);
      return;
    }
    const username = user.user_metadata?.username;
    label = typeof username === 'string' && username ? '@' + username :
      user.email?.split('@')[0] || 'My account';
    active = new AccountProgress(ids, user.id, cloud, showAccount);
    showAccount('loading');
    // Leave the auth callback before calling Supabase again.
    setTimeout(refresh, 0);
  }

  async function start() {
    try {
      const [account, {progressApi}] = await Promise.all([
        import('../js/supabase-client.js?v=lc1'), import('./cloud.js')
      ]);
      cloud = progressApi(account, questions);
      client = account.supabase;
      client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || session) useSession(session);
      });
      const {data, error} = await client.auth.getSession();
      if (!initialized) useSession(data?.session, !!error);
    } catch {
      if (!initialized) useSession(null, true);
    }
  }

  let lastRefresh = 0;
  function refresh() {
    lastRefresh = Date.now();
    active?.sync();
  }
  function returnToPage() {
    if (!document.hidden && Date.now() - lastRefresh > 3000) refresh();
  }
  retry.onclick = () => {
    if (active) refresh();
    else location.reload();
  };
  element('merge').onclick = () => {
    if (!active || prompt.hidden) return;
    active.change(Object.fromEntries(additions.map(id => [id, true])), true);
  };
  element('skip').onclick = () => {
    if (active) write(active.key + ':skipped', JSON.stringify(additions));
    prompt.hidden = true;
    if (active && !active.pending.size && !active.running && status.dataset.kind !== 'error') {
      show(active.snapshot(), 'Synced', 'ok');
    }
  };
  window.addEventListener('online', refresh);
  window.addEventListener('focus', returnToPage);
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  document.addEventListener('visibilitychange', returnToPage);
  window.addEventListener('storage', event => {
    if (!initialized) return;
    if (active && event.key?.startsWith(active.key + ':edit:') && event.newValue) refresh();
    if (!active && event.key === guestKey) {
      guest = read(guestKey) || {};
      showGuest();
    }
  });
  setInterval(() => { if (!document.hidden) refresh(); }, 90000);
  start();

  return {
    get owner() { return active?.owner ?? null; },
    change(changes) {
      element('notice').hidden = true;
      if (active) return active.change(changes);
      guest = {...guest, ...changes};
      if (write(guestKey, guest)) showGuest(!client);
      else show(guest, 'Not saved · export a backup before leaving', 'error');
    }
  };
}
