// בדיקות node: סיום "אמת מול מודפס" מסמן "פורסמה" אוטומטית, בלי שאלה (js/print-verify.js, _pvPublishLate).
// הרצה: node tests/print-verify-auto-publish.test.mjs
import { readFileSync } from 'fs';
import vm from 'vm';
import assert from 'assert';

const src = readFileSync(new URL('../js/print-verify.js', import.meta.url), 'utf8');
const grab = name => {
  const i = src.indexOf('async function ' + name + '(');
  assert.ok(i >= 0, name);
  let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break; }
  return src.slice(i, j + 1) + '\n';
};
assert.ok(!/confirm\(/.test(grab('_pvPublishLate')), 'אין חלון שאלה');

function makeCtx({ issueStatus = 'published', role = 'admin', ads = [] } = {}) {
  const state = { ads: ads.map(a => ({ ...a })), charges: [], rpc: [], updates: [], confirmCalls: 0 };
  const q = table => {
    const f = { eq: {}, in: {}, gt: {} };
    const b = {
      select() { return b; }, limit() { return b; },
      eq(k, v) { f.eq[k] = v; return b; }, in(k, v) { f.in[k] = v; return b; }, gt(k, v) { f.gt[k] = v; return b; },
      update(patch) { b._patch = patch; return b; },
      then(res, rej) {
        let data;
        if (table === 'issues') data = [{ id: f.eq.id, status: issueStatus }];
        else if (table === 'ads' && b._patch) { const a = state.ads.find(x => x.id === f.eq.id); Object.assign(a, b._patch); state.updates.push([a.id, b._patch]); data = null; }
        else if (table === 'ads') data = state.ads.filter(a => a.issue_id === f.eq.issue_id && f.in.status.includes(a.status) && (a.page_number || 0) > f.gt.page_number);
        else if (table === 'charges') data = state.charges.filter(c => f.in.ad_id.includes(c.ad_id));
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return b;
  };
  let cid = 100;
  const db = {
    from: q,
    rpc(name, args) {
      state.rpc.push([name, args]);
      const a = state.ads.find(x => x.id === args.p_ad_id);
      a.status = 'published';
      if (!['invoiced', 'paid'].includes(a.deal_stage) && !state.charges.some(c => c.ad_id === a.id))
        state.charges.push({ id: ++cid, ad_id: a.id, amount: Math.max(0, a.price - (a.discount || 0)) });
      return Promise.resolve({ error: null });
    },
  };
  const ctx = {
    db, profile: { role }, state, console,
    confirm: () => { state.confirmCalls++; return false; },
    run: p => p, esc: s => String(s), money: n => '₪' + n,
    nameOf: (t, id) => 'לקוח ' + id,
  };
  vm.createContext(ctx);
  vm.runInContext(grab('_pvPublishLate'), ctx);
  return ctx;
}

const ads = [
  { id: 1, issue_id: 7, customer_id: 11, status: 'placed', page_number: 4, price: 400, discount: 0, deal_stage: null },
  { id: 2, issue_id: 7, customer_id: 12, status: 'approved', page_number: 9, price: 250, discount: 50, deal_stage: null },
  { id: 3, issue_id: 7, customer_id: 13, status: 'placed', page_number: null, price: 300, discount: 0, deal_stage: null }, // "לא הודפס"
  { id: 4, issue_id: 7, customer_id: 14, status: 'placed', page_number: 12, price: 500, discount: 0, deal_stage: 'paid' },
  { id: 5, issue_id: 7, customer_id: 15, status: 'published', page_number: 3, price: 100, discount: 0, deal_stage: null },
];

// גיליון שיצא: כל מודעה עם עמוד מסומנת, בלי שאלה
{
  const ctx = makeCtx({ ads });
  const note = await ctx._pvPublishLate({ id: 7, issue_number: 317 });
  const st = ctx.state;
  assert.equal(st.confirmCalls, 0);
  assert.deepEqual(st.rpc.map(r => r[1].p_ad_id).sort(), [1, 2, 4]);
  assert.ok(st.rpc.every(r => r[0] === 'route_ad' && r[1].p_action === 'publish'));
  assert.equal(st.ads.find(a => a.id === 3).status, 'placed', 'מודעה שלא הודפסה לא נגעים');
  assert.equal(st.ads.find(a => a.id === 3).page_number, null);
  assert.deepEqual(st.updates, [[2, { status: 'placed' }]], 'approved עוברת placed לפני הפרסום');
  assert.match(note, /3 מודעות שהודפסו סומנו כפורסמו/);
  assert.match(note, /₪600/, 'סכום החיובים שנוצרו בפועל בלבד (400 + 200, בלי המשולמת)');
}
// גיליון שעוד לא יצא — לא נוגעים
{
  const ctx = makeCtx({ ads, issueStatus: 'open' });
  assert.equal(await ctx._pvPublishLate({ id: 7, issue_number: 318 }), '');
  assert.equal(ctx.state.rpc.length, 0);
}
// לא מנהל — לא נוגעים
{
  const ctx = makeCtx({ ads, role: 'sales' });
  assert.equal(await ctx._pvPublishLate({ id: 7, issue_number: 317 }), '');
  assert.equal(ctx.state.rpc.length, 0);
}
// אין מודעות לסמן — אין הודעה
{
  const ctx = makeCtx({ ads: [ads[2], ads[4]] });
  assert.equal(await ctx._pvPublishLate({ id: 7, issue_number: 317 }), '');
}
console.log('print-verify auto-publish: OK');
