// BeatSaver 地图查询（只读）。
//
// vr-s.net 只是个前端，数据全部来自 BeatSaver 的公开 API：
//   https://api.beatsaver.com/search/text/<page>?q=<歌名>&sortOrder=Rating
//   https://api.beatsaver.com/maps/latest
//   https://api.beatsaver.com/maps/id/<id>
// 免登录、无人机验证。id 就是游戏里输入的那个码。
//
// 只做查询，不做下载/上传/账号写操作。

import type { PluginContext } from '../core/plugins/sdk.ts'
type Http = PluginContext['services']['http']
const BASE = 'https://api.beatsaver.com';
declare const ASTRA_PLUGIN_VERSION: string | undefined
const UA = typeof ASTRA_PLUGIN_VERSION === 'string' ? `astra-beatsaver/${ASTRA_PLUGIN_VERSION}` : 'astra-cli/0.80 (beatsaver)';

export interface BsMap {
  id: string;
  name: string;
  songName: string;
  songAuthorName: string;
  levelAuthorName: string;
  bpm: number | null;
  duration: number | null;
  score: number | null;
  upvotes: number | null;
  downvotes: number | null;
  plays: number | null;
  downloads: number | null;
  uploaded: string | null;
}

async function getJson(http: Http, path: string) {
  return await http.getJson(`${BASE}${path}`, { 'User-Agent': UA }) as { docs?: unknown[] };
}

function pick(x: any): BsMap {
  const m = x?.metadata ?? {};
  const st = x?.stats ?? {};
  return {
    id: String(x?.id ?? ''),
    name: String(x?.name ?? ''),
    songName: String(m?.songName ?? ''),
    songAuthorName: String(m?.songAuthorName ?? ''),
    levelAuthorName: String(m?.levelAuthorName ?? ''),
    bpm: typeof m?.bpm === 'number' ? m.bpm : null,
    duration: typeof m?.duration === 'number' ? m.duration : null,
    score: typeof st?.score === 'number' ? st.score : null,
    upvotes: typeof st?.upvotes === 'number' ? st.upvotes : null,
    downvotes: typeof st?.downvotes === 'number' ? st.downvotes : null,
    plays: typeof st?.plays === 'number' ? st.plays : null,
    downloads: typeof st?.downloads === 'number' ? st.downloads : null,
    uploaded: x?.uploaded ? String(x.uploaded).slice(0, 10) : null,
  };
}

/** 按歌名搜地图。page 从 0 起。 */
export async function searchMaps(http: Http, q: string, page = 0, sortOrder = 'Rating'): Promise<BsMap[]> {
  const url = `/search/text/${page}?q=${encodeURIComponent(q)}&sortOrder=${encodeURIComponent(sortOrder)}&automapper=false`;
  const data = await getJson(http, url);
  return ((data?.docs ?? []) as any[]).map(pick);
}

/** 最新地图。 */
export async function latestMaps(http: Http): Promise<BsMap[]> {
  const data = await getJson(http, '/maps/latest');
  return ((data?.docs ?? []) as any[]).map(pick);
}

/** 单张详情。 */
export async function mapDetail(http: Http, id: string): Promise<BsMap | null> {
  try {
    return pick(await getJson(http, `/maps/id/${encodeURIComponent(id)}`));
  } catch {
    return null;
  }
}

export function fmtDuration(sec: number | null): string {
  if (sec == null) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
