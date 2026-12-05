const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let me = null, mode = 'login', timer;
async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed'), { status: r.status }); return d;
}
const say = (el, t, bad) => { el.textContent = t; el.classList.toggle('bad', !!bad); };
const form = f => Object.fromEntries(new FormData(f));

$('#authTabs').onclick = e => { const m = e.target.dataset.m; if (!m) return; mode = m;
  document.body.classList.toggle('signup', m === 'signup'); $$('#authTabs button').forEach(b => b.classList.toggle('on', b === e.target));
  $('#authBtn').textContent = m === 'signup' ? 'Create account' : 'Log in'; $('#authErr').textContent = ''; };
$('#authForm').onsubmit = async e => { e.preventDefault();
  try { await api('/auth/' + mode, 'POST', form(e.target)); e.target.reset(); await load(); }
  catch (x) { $('#authErr').textContent = x.message; } };
$('#logout').onclick = async () => { await api('/auth/logout', 'POST', {}); clearInterval(timer); $('#app').hidden = true; $('#auth').hidden = false; };
$('#nav').onclick = e => { const v = e.target.dataset.v; if (!v) return;
  $$('#nav button').forEach(b => b.classList.toggle('on', b === e.target)); $$('.view').forEach(s => s.hidden = s.id !== 'v-' + v); };

async function load() {
  try { me = await api('/me'); } catch { $('#auth').hidden = false; $('#app').hidden = true; return; }
  $('#auth').hidden = true; $('#app').hidden = false; render();
}
function render() {
  $('#bal').textContent = me.balance.toLocaleString(undefined, { maximumFractionDigits: 6 });
  $('#wdWallet').textContent = me.wallet ? 'Sends to ' + me.wallet : 'Add a wallet in Profile to withdraw.';
  $('#mintAddr').textContent = me.mint;
  const p = $('#profForm'); p.displayName.value = me.displayName; p.wallet.value = me.wallet || '';
  $('#hist').innerHTML = me.history.length ? me.history.map(h => `<li><span>${esc(h.kind)} <small class="muted">${esc(h.note || '')}${h.status !== 'ok' ? ' · ' + esc(h.status) : ''}</small></span><b class="${h.amount < 0 ? 'neg' : 'pos'}">${h.amount > 0 ? '+' : ''}${h.amount}</b></li>`).join('') : '<li class="muted">No activity yet.</li>';
  $('#tasks').innerHTML = me.tasks.length ? me.tasks.map(t => `<li><span class="${t.done ? 'done' : ''}">${esc(t.title)}<span class="tag">${esc(t.tag)}</span></span><span>${t.done ? '' : `<button data-d="${t.id}">Done</button> `}<button data-x="${t.id}">✕</button></span></li>`).join('') : '<li class="muted">No tasks yet. Finish one to earn 0.5 APEX.</li>';
  clearInterval(timer); tick(); timer = setInterval(tick, 1000);
}
const CYCLE = 864e5, C = 553;
function tick() {
  const m = me.mining, btn = $('#mineBtn'); let frac = 0, left = 0;
  if (m.active) { left = m.endsAt - Date.now(); if (left <= 0) { me.mining = { ...m, active: false, claimable: true }; return tick(); } frac = 1 - left / CYCLE; }
  else if (m.claimable) frac = 1;
  $('#ring').style.strokeDashoffset = C * (1 - frac);
  $('#accrued').textContent = (m.reward * frac).toFixed(6);
  const h = Math.floor(left / 36e5), mi = Math.floor(left % 36e5 / 6e4), s = Math.floor(left % 6e4 / 1e3);
  $('#clock').textContent = m.active ? `${h}h ${mi}m ${s}s left` : m.claimable ? 'Cycle complete' : 'Ready to start';
  btn.textContent = m.claimable ? `Claim ${m.reward} APEX` : m.active ? 'Mining…' : 'Start mining'; btn.disabled = m.active;
  $('#mineNote').textContent = m.active ? 'Rewards are credited when the 24-hour cycle ends.' : `Each 24-hour cycle earns ${m.reward} APEX.`;
}
async function act(fn, msgEl, ok) { try { const r = await fn(); if (msgEl) say(msgEl, ok || 'Done'); await load(); return r; } catch (x) { if (x.status === 401) return load(); if (msgEl) say(msgEl, x.message, true); } }
$('#mineBtn').onclick = () => act(() => api(me.mining.claimable ? '/mine/claim' : '/mine/start', 'POST', {}));
$('#sendForm').onsubmit = async e => { e.preventDefault(); await act(() => api('/transfer', 'POST', form(e.target)), $('#walletMsg'), 'Sent.'); e.target.reset(); };
$('#wdForm').onsubmit = async e => { e.preventDefault(); const r = await act(() => api('/withdraw', 'POST', form(e.target)), $('#walletMsg'), 'Withdrawal sent on Solana.'); if (r) e.target.reset(); };
$('#profForm').onsubmit = e => { e.preventDefault(); act(() => api('/profile', 'PATCH', form(e.target)), $('#profMsg'), 'Profile saved.'); };
$('#taskForm').onsubmit = async e => { e.preventDefault(); await act(() => api('/tasks', 'POST', form(e.target)), $('#profMsg')); e.target.reset(); };
$('#tasks').onclick = e => { const d = e.target.dataset.d, x = e.target.dataset.x;
  if (d) act(() => api(`/tasks/${d}/done`, 'POST', {}), $('#profMsg'), '+0.5 APEX'); if (x) act(() => api('/tasks/' + x, 'DELETE'), $('#profMsg'), 'Removed.'); };
load();
