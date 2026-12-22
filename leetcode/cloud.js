// These exercises have no LaiCode ID. Keep these slots stable, even if a link is added.
const unnumbered = [
  "15:Alien Dictionary",
  "16:Kth Smallest In Two Sorted Arrays",
  "16:Median Of Two Sorted Arrays",
  "16:Majority Number III",
  "17:Cutting Wood I",
  "18:Largest Rectangle Of 1s",
  "18:Get Count Array",
  "19:Search In Shifted Sorted Array II",
  "19:Shift Position",
  "19:Selection Sort Linked List",
  "19:Array Hopper IV",
  "19:Buy Stock IV",
  "19:Merge Stones",
  "19:Largest SubArray Product",
  "19:Largest SubMatrix Product",
  "19:Recover Binary Search Tree",
  "19:Compress String",
  "19:Median Of Two Arrays",
  "19:Largest Sum Of Valid Numbers"
];

// Split the 252 answers across small, independent account metadata fields.
// A question's slot is independent of the page's ordering. An uncheck (0)
// differs from an untouched slot (.) when merging a legacy browser.
export function questionSlots(questions) {
  const slots = new Map();
  const seen = new Set();
  for (const question of questions) {
    const special = unnumbered.indexOf(question.id);
    const id = special >= 0 ? special : question.laicodeId;
    const field = special >= 0 ? 'lc1_extra' : 'lc1_' + (id % 32);
    const index = special >= 0 ? id : Math.floor(id / 32);
    const slot = field + ':' + index;
    if (!Number.isSafeInteger(id) || id < 0 || seen.has(slot)) {
      throw new Error('Missing or duplicate checklist slot');
    }
    seen.add(slot);
    slots.set(question.id, {field, index});
  }
  return slots;
}

export function progressApi({supabase, projectUrl, publishableKey}, questions) {
  if (!projectUrl || !publishableKey) throw new Error('Account configuration missing');
  const slots = questionSlots(questions);

  // Pin the read and write to the same login, even if another tab switches
  // accounts between them. Only send checklist fields to the project's Auth API.
  async function exchange(owner, edits = []) {
    const {data, error} = await supabase.auth.getSession();
    const session = data?.session;
    if (error || !session?.access_token || session.user.id !== owner) {
      throw new Error('Account changed');
    }
    const headers = {
      apikey: publishableKey,
      Authorization: 'Bearer ' + session.access_token,
      'Content-Type': 'application/json'
    };
    async function userData(patch) {
      const response = await fetch(projectUrl + '/auth/v1/user', {
        method: patch ? 'PUT' : 'GET', headers, redirect: 'error', cache: 'no-store',
        signal: AbortSignal.timeout(15000),
        body: patch ? JSON.stringify({data: patch}) : undefined
      });
      if (!response.ok) throw new Error('Account sync failed');
      const user = await response.json();
      if (user.id !== owner) throw new Error('Account changed');
      return user.user_metadata ?? {};
    }

    let metadata = await userData();
    const patch = {};
    for (const [id, edit] of edits) {
      const {field, index} = slots.get(id);
      const current = patch[field] ?? metadata[field] ?? '';
      if (typeof current !== 'string' || !/^[01.]*$/.test(current)) {
        throw new Error('Invalid progress field');
      }
      if (edit.seed && (current[index] === '1' || current[index] === '0')) continue;
      const bit = edit.done ? '1' : '0';
      if (current[index] === bit) continue;
      patch[field] = current.slice(0, index).padEnd(index, '.') + bit + current.slice(index + 1);
    }
    if (Object.keys(patch).length) {
      metadata = await userData(patch);
      for (const [field, value] of Object.entries(patch)) {
        if (metadata[field] !== value) throw new Error('Unconfirmed save');
      }
    }
    const progress = {};
    for (const [id, {field, index}] of slots) {
      const bit = metadata[field]?.[index];
      if (bit === '1' || bit === '0') progress[id] = bit === '1';
    }
    return progress;
  }
  return {exchange};
}
