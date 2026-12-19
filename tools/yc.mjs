#!/usr/bin/env node
// YC Studio 讀寫工具（給 AI 員工）。不含任何密碼；帳密放在本機 ~/.yc-studio/ai.env：
//   YC_EMAIL=...
//   YC_PASSWORD=...
// 用法：
//   node yc.mjs list
//   node yc.mjs show <案名片段>
//   node yc.mjs apply <案名片段> --by <員工> --ops <ops.json> [--confirmed]
//   node yc.mjs log <案名片段>
//   node yc.mjs vendors                    全公司工班名冊
//   node yc.mjs backup [--out <資料夾>]
//   node yc.mjs restore-test <備份檔>      還原到 test: 測試列並逐列比對
// ops.json：[{"op":"set","path":"stage","value":"construction"},
//            {"op":"add","path":"finances","value":{"type":"income","amt":1000,"status":"unpaid"}},
//            {"op":"update","path":"todos","id":"abc","value":{"done":true}},
//            {"op":"remove","path":"todos","id":"abc"}]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const SURL = process.env.YC_SURL || 'https://hrxyylqngkubruivwsdm.supabase.co';
const SKEY = 'sb_publishable_-ShQ0-R3viUcSxjy0o-oeA_GnPuB8_O'; // 公開金鑰
const ENV_FILE = process.env.YC_ENV || path.join(os.homedir(), '.yc-studio', 'ai.env');
const DEFAULT_BACKUP = 'H:/我的雲端硬碟/Claude ai/室內設計公司/02_公司AI工具/01_工程管理系統/備份';
const MONEY_KEY = /amt|amount|price|cost|fee|budget|profit|margin|quote|pay|金額|單價|成本|毛利|報價/i;
const MONEY_LIST = /^(finances|extras|vendorJobs|billing)$/;

class Fail extends Error {}
const die = m => { throw new Fail(m); };
const enc = encodeURIComponent;
let token = null;

async function login() {
  if (!fs.existsSync(ENV_FILE)) die(`找不到帳密檔 ${ENV_FILE}`);
  const env = Object.fromEntries(fs.readFileSync(ENV_FILE, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)
    .map(l => /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map(m => [m[1], m[2]]));
  if (!env.YC_EMAIL || !env.YC_PASSWORD) die('帳密檔缺 YC_EMAIL 或 YC_PASSWORD');
  const r = await fetch(`${SURL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: SKEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.YC_EMAIL, password: env.YC_PASSWORD })
  });
  if (!r.ok) die(`登入失敗（HTTP ${r.status}）`);
  token = (await r.json()).access_token;
}

async function api(q, opt = {}) {
  const r = await fetch(`${SURL}/rest/v1/${q}`, {
    ...opt, headers: { apikey: SKEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opt.headers || {}) }
  });
  const t = await r.text();
  if (!r.ok) die(`HTTP ${r.status} ${t.slice(0, 160)}`);
  return t ? JSON.parse(t) : null;
}

const projects = async () => (await api('studio_data?id=like.proj:*&select=id,data&order=id'))
  .filter(r => !r.data.deleted && r.data.v);

async function findProject(name) {
  if (!name) die('要給案名');
  const all = await projects();
  const exact = all.filter(r => r.data.v.name === name);
  const hit = exact.length ? exact : all.filter(r => r.data.v.name.includes(name));
  if (hit.length !== 1) die(hit.length ? `「${name}」符合多案：${hit.map(r => r.data.v.name).join('、')}` : `找不到案件「${name}」`);
  return hit[0];
}

const hasMoneyKey = v => v && typeof v === 'object' && Object.entries(v).some(([k, x]) => MONEY_KEY.test(k) || hasMoneyKey(x));
export const isMoney = op => {
  const parts = String(op.path).split('.');
  return MONEY_LIST.test(parts[0]) || parts.some(p => MONEY_KEY.test(p)) || hasMoneyKey(op.value);
};

const newId = () => crypto.randomBytes(5).toString('hex');
// 回傳改動清單 [{path, before, after}]，直接改 v
export function applyOps(v, ops) {
  const changes = [];
  for (const o of ops) {
    const parts = String(o.path || '').split('.');
    if (!o.path || parts.some(p => ['__proto__', 'constructor', 'prototype', ''].includes(p))) die(`path 不合法：${o.path}`);
    const last = parts.pop();
    let box = v;
    for (const p of parts) { if (!box[p] || typeof box[p] !== 'object') die(`找不到 ${o.path}`); box = box[p]; }
    if (o.op === 'set') {
      if (o.value === undefined) die('set 要有 value');
      if (box[last] && typeof box[last] === 'object') die(`${o.path} 是清單/物件，請用 add/update/remove`);
      changes.push({ path: o.path, before: box[last], after: o.value }); box[last] = o.value; continue;
    }
    if (box[last] === undefined && o.op === 'add') box[last] = [];
    const list = box[last];
    if (!Array.isArray(list)) die(`${o.path} 不是清單`);
    if (o.op === 'add') {
      const item = { ...o.value, id: newId() };
      list.push(item); changes.push({ path: o.path, before: null, after: item }); continue;
    }
    const i = list.findIndex(x => x.id === o.id);
    if (i < 0) die(`${o.path} 沒有 id=${o.id}`);
    if (o.op === 'update') {
      const before = { ...list[i] };
      list[i] = { ...list[i], ...o.value, id: o.id };
      changes.push({ path: o.path, before, after: list[i] });
    } else if (o.op === 'remove') {
      changes.push({ path: o.path, before: list.splice(i, 1)[0], after: null });
    } else die(`不認得的 op：${o.op}`);
  }
  return changes;
}

// 工班與驗收規則（與網頁一致）
const openDefects = m => (m.defects || []).filter(d => !d.fixed);
const byId = list => new Map((list || []).map(x => [x.id, x]));
// 請款規則（與網頁 CASH-LOGIC 一致）：工程總額 = 工程合約金額 + 已書面確認追加減；減項由最後一期扣除
const extraOk = e => !!e.confirmed;
export function engTotals(p) {
  const eng = Number(p.engAmt || 0), ex = (p.extras || []).filter(extraOk);
  const cut = ex.filter(e => Number(e.amt) < 0).reduce((n, e) => n + Number(e.amt), 0);
  const add = ex.filter(e => Number(e.amt) > 0).reduce((n, e) => n + Number(e.amt), 0);
  return { eng, add, cut, total: eng + add + cut };
}
export function billingRows(p) {
  const t = engTotals(p), per = p.billing || [], pctSum = per.reduce((n, b) => n + Number(b.pct || 0), 0);
  let used = 0;
  const plan = per.map((b, i) => {
    const last = i === per.length - 1;
    let amt = Math.round(t.eng * Number(b.pct || 0) / 100);
    if (last && pctSum === 100) amt = t.eng - used;
    used += amt;
    return { ...b, kind: 'plan', amt: amt + (last ? t.cut : 0) };
  });
  const extra = (p.extras || []).filter(e => extraOk(e) && Number(e.amt) > 0)
    .map(e => ({ id: 'x-' + e.id, kind: 'extra', name: '追加款 ' + e.title, billed: e.billed || '', paid: e.paid || '', amt: Number(e.amt) }));
  return [...plan, ...extra];
}
export function crewCheck(before, after) {
  const errors = [], accepts = [], oldM = byId(before.milestones), oldJ = byId(before.vendorJobs);
  const oldB = byId(billingRows(before)), nowB = billingRows(after), oldX = byId(before.extras);
  if (Number(after.engAmt || 0) !== Number(before.engAmt || 0)) accepts.push(`工程合約金額 NT$${Number(after.engAmt || 0)}`);
  for (const x of after.extras || []) {
    const o = oldX.get(x.id);
    if (!x.confirmed !== !(o && o.confirmed)) accepts.push(`追加減「${x.title}」NT$${Number(x.amt)} 屋主書面確認${x.confirmed ? ' ' + x.confirmed : '「取消」'}`);
    if ((x.billed || x.paid) && !x.confirmed) errors.push(`追加「${x.title}」未書面確認，不能請款或收款`);
    if (x.paid && !x.billed) errors.push(`追加「${x.title}」要先有 billed（請款日）才能有 paid`);
    if (o && o.confirmed && !x.confirmed && (o.billed || o.paid)) errors.push(`追加「${x.title}」已請款或收款，不能取消確認`);
  }
  for (const b of nowB) {
    const o = oldB.get(b.id);
    if (b.paid && !b.billed) errors.push(`「${b.name}」要先有 billed（請款日）才能有 paid`);
    if (b.paid && b.paid !== (o && o.paid)) accepts.push(`「${b.name}」收款 NT$${b.amt} 於 ${b.paid}`);
    else if (b.billed && b.billed !== (o && o.billed)) accepts.push(`「${b.name}」請款 NT$${b.amt} 於 ${b.billed}`);
  }
  if (after.acceptDate && after.acceptDate !== before.acceptDate) accepts.push(`完工驗收日 ${after.acceptDate}`);
  for (const m of after.milestones || []) {
    if (!m.passed || (oldM.get(m.id)?.passed === m.passed && openDefects(m).length === openDefects(oldM.get(m.id)).length)) continue;
    if (openDefects(m).length) errors.push(`「${m.title}」缺失未修完，不能驗收通過`);
    if (oldM.get(m.id)?.passed !== m.passed) accepts.push(`「${m.title}」驗收通過 ${m.passed}`);
  }
  for (const j of after.vendorJobs || []) {
    const had = byId(oldJ.get(j.id)?.pays);
    for (const p of j.pays || []) {
      if (had.has(p.id) && had.get(p.id).amt === p.amt) continue;
      if (!p.id || !p.date || !(Number(p.amt) > 0)) { errors.push('付款要有 id、date、amt'); continue; }
      const ms = (after.milestones || []).filter(m => m.vendorId === j.vendorId);
      const blocked = !ms.length || ms.some(m => !m.passed || openDefects(m).length);
      if (blocked && !String(p.exception || '').trim()) errors.push('該工班工序未全部驗收通過，付款要填 exception（例外原因）並經老闆確認');
    }
  }
  return { errors, accepts };
}

async function cmdApply(name, flags) {
  if (!flags.by) die('要加 --by <員工名稱>');
  if (!flags.ops) die('要加 --ops <ops.json>');
  const ops = JSON.parse(fs.readFileSync(flags.ops, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(ops) || !ops.length) die('ops 是空的');
  const money = ops.filter(isMoney);
  let row = await findProject(name);
  const trial = structuredClone(row.data.v);
  applyOps(trial, ops);
  const { errors, accepts } = crewCheck(row.data.v, trial);
  if (errors.length) die(errors.join('；'));
  if ((money.length || accepts.length) && !flags.confirmed) {
    console.log(JSON.stringify({ 未寫入: '含金額或驗收，先向老闆複述以下內容，回「對」之後加 --confirmed 重跑', 金額: money, 驗收: accepts }, null, 1));
    process.exitCode = 3; return;
  }
  for (let i = 0; i < 5; i++) {
    const v = structuredClone(row.data.v);
    const changes = applyOps(v, ops);
    const again = crewCheck(row.data.v, v);
    if (again.errors.length) die(again.errors.join('；'));
    const data = { _rev: row.data._rev + 1, ord: row.data.ord, v, _by: flags.by };
    const ok = await api(`studio_data?id=eq.${enc(row.id)}&data->>_rev=eq.${row.data._rev}&select=id`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ data, updated_at: new Date().toISOString() })
    });
    if (ok.length) { console.log(JSON.stringify({ 已寫入: v.name, by: flags.by, changes }, null, 1)); return; }
    row = await findProject(v.name); // 版本衝突：重讀再套
  }
  die('資料一直被同時修改，沒有寫入');
}

const canon = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(q => [q, x[q]])) : x);

async function allRows(filter) {
  const rows = [];
  for (let off = 0; ; off += 20) {
    const page = await api(`studio_data?select=id,data,updated_at&${filter}&order=id&limit=20&offset=${off}`);
    rows.push(...page);
    if (page.length < 20) return rows;
  }
}

// 保留規則：30 天內全留；更舊的每個月只留最後一份。只動本工具命名的備份檔。
function prune(dir, now = new Date()) {
  const cut = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30);
  const kept = new Set(), removed = [];
  for (const f of fs.readdirSync(dir).filter(f => /^yc-backup-\d{8}-\d{4}\.json$/.test(f)).sort().reverse()) {
    const [, y, m, d] = /(\d{4})(\d{2})(\d{2})/.exec(f);
    if (new Date(+y, m - 1, +d) >= cut) continue;
    if (!kept.has(y + m)) { kept.add(y + m); continue; }
    fs.unlinkSync(path.join(dir, f)); removed.push(f);
  }
  return removed;
}

const record = line => {
  try {
    const f = path.join(path.dirname(ENV_FILE), 'backup.log');
    fs.appendFileSync(f, new Date().toLocaleString('zh-TW', { hour12: false }) + ' ' + line + '\n');
  } catch { /* 記錄失敗不影響備份 */ }
};

async function cmdBackup(flags) {
  const dir = flags.out || DEFAULT_BACKUP;
  const rows = await allRows('id=not.like.test:*');
  if (!rows.some(r => r.id === 'meta')) die('讀到的資料沒有 meta 列，不像完整資料，不存檔');
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const file = path.join(dir, `yc-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`);
  fs.writeFileSync(file, JSON.stringify({ exportedAt: d.toISOString(), count: rows.length, rows }));
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (canon(back.rows) !== canon(rows)) die('寫出的檔案讀回不一致');
  const removed = prune(dir); // 新備份驗證過才清舊檔
  const out = JSON.stringify({ 備份: file, rows: rows.length, bytes: fs.statSync(file).size, 清掉舊檔: removed.length });
  console.log(out); record('OK ' + out);
}

async function cmdRestoreTest(file) {
  if (!file) die('要給備份檔');
  const { rows, count } = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!rows?.length || rows.length !== count) die('備份檔列數不符');
  const prefix = `test:rs${Date.now().toString(36)}:`;
  for (const r of rows) {
    await api('studio_data?select=id', { method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify([{ id: prefix + r.id, data: r.data, updated_at: r.updated_at }]) });
  }
  const got = new Map((await allRows(`id=like.${enc(prefix)}*`)).map(r => [r.id.slice(prefix.length), r.data]));
  const bad = rows.filter(r => !got.has(r.id) || canon(got.get(r.id)) !== canon(r.data)).map(r => r.id);
  console.log(JSON.stringify({ prefix, rows: rows.length, restored: got.size, mismatched: bad.length }));
  if (bad.length || got.size !== rows.length) process.exitCode = 1;
}

async function main(argv) {
  const [cmd, ...rest] = argv, flags = {}, args = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--confirmed') flags.confirmed = true;
    else if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[++i];
    else args.push(rest[i]);
  }
  if (!['list', 'show', 'vendors', 'apply', 'log', 'backup', 'restore-test'].includes(cmd)) die('指令：list | show | vendors | apply | log | backup | restore-test');
  await login();
  if (cmd === 'list') for (const r of await projects()) console.log(`${r.data.v.name}\t${r.data.v.stage || ''}${r.data.v.archived ? '\t(歸檔)' : ''}`);
  if (cmd === 'show') {
    const v = (await findProject(args[0])).data.v;
    console.log(JSON.stringify(v, (k, x) => typeof x === 'string' && x.length > 500 ? `<${x.length} 字省略>` : x, 1));
  }
  if (cmd === 'vendors') {
    const [meta] = await api('studio_data?id=eq.meta&select=data');
    for (const x of meta?.data?.v?.vendors || []) console.log(`${x.id}\t${x.name}\t${x.trade || ''}`);
  }
  if (cmd === 'apply') await cmdApply(args[0], flags);
  if (cmd === 'log') {
    const row = await findProject(args[0]);
    for (const l of await api(`studio_log?row_id=eq.${enc(row.id)}&select=at,op,actor&order=at.desc&limit=20`)) console.log(`${l.at}\t${l.op}\t${l.actor}`);
  }
  if (cmd === 'backup') await cmdBackup(flags);
  if (cmd === 'restore-test') await cmdRestoreTest(args[0]);
}

main(process.argv.slice(2)).catch(e => {
  const msg = e instanceof Fail ? e.message : String(e?.cause?.message || e?.message || e);
  console.error(msg); process.exitCode = 1;
  if (process.argv[2] === 'backup') record('失敗 ' + msg);
});
