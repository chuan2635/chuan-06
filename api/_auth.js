// /api/* 登入檢查：用呼叫者的 token 讀 studio_data，RLS 只放行名單內帳號 → 讀得到才算本人。
// 底線開頭的檔案 Vercel 不會當成 API 路徑。
const SURL = 'https://hrxyylqngkubruivwsdm.supabase.co';
const SKEY = 'sb_publishable_-ShQ0-R3viUcSxjy0o-oeA_GnPuB8_O'; // 公開金鑰

export async function requireUser(req, res) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    try {
      const r = await fetch(SURL + '/rest/v1/studio_data?select=id&limit=1', { headers: { apikey: SKEY, Authorization: auth } });
      if (r.ok && (await r.json()).length === 1) return true;
    } catch { /* 查不到就當未登入 */ }
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(401).json({ ok: false, error: '需要登入' });
  return false;
}
