// Epic Games 账号接口（只读）：授权、游戏库、时长、本周免费。
//
// 端点与 client 凭据取自 Legendary（legendary-gl/legendary，Python 第三方 Epic 启动器，
// 公开可查的 launcher client），不是逆向自家账号：
//   oauth   account-public-service-prod03.ol.epicgames.com/account/api/oauth/token
//   library library-service.live.use1a.on.epicgames.com/library/api/public/items
//   playtime .../library/api/public/playtime/account/<accountId>/all
//   free    store-site-backend-static.ak.epicgames.com/freeGamesPromotions（免登录）
//
// 只读：不实现任何领取/下单/写库操作。

const OAUTH_HOST = 'account-public-service-prod03.ol.epicgames.com';
const LIBRARY_HOST = 'library-service.live.use1a.on.epicgames.com';
const FREE_HOST = 'store-site-backend-static.ak.epicgames.com';
const CATALOG_HOST = 'catalog-public-service-prod06.ol.epicgames.com';

// Epic 启动器的公开 client（Legendary 同源），仅用于 oauth/token 的 Basic 认证
const CLIENT_BASIC = Buffer.from(
  '34a02cf8f4414e29b15921876da36f9a:daafbccc737745039dffe53d94fc76cf',
).toString('base64');

const USER_AGENT =
  'UELauncher/11.0.1-14907503+++Portal+Release-Live Windows/10.0.19041.1.256.64bit';

export interface EpicSession {
  accessToken: string;
  accountId: string;
  displayName?: string;
  expiresAt?: number;
}

export interface EpicGame {
  appName: string;
  title: string;
  namespace: string;
  catalogItemId: string;
  platform?: string;
  acquiredAt?: string;
  playtimeMinutes?: number;
}

export interface EpicFreeGame {
  title: string;
  description?: string;
  imageUrl?: string;
  startAt?: string;
  endAt?: string;
  isMystery: boolean;
}

async function postForm(url: string, body: Record<string, string>, basic?: string) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(basic ? { Authorization: `Basic ${basic}` } : {}),
    },
    body: new URLSearchParams(body).toString(),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

async function getJson(url: string, bearer?: string) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

/** 授权链接：用户浏览器登录后会被重定向到 redirectUrl，URL 里带 code。 */
export function authUrl(redirectUrl = 'https://localhost/'): string {
  const redirect = encodeURIComponent(redirectUrl);
  return `https://www.epicgames.com/id/login?redirectUrl=${redirect}`;
}

/** 用授权码换 access token。code 通常藏在重定向后的 URL 里（?code=xxx）。 */
export async function exchangeCode(code: string): Promise<EpicSession> {
  // 允许用户直接粘整条重定向 URL，这里只取 code 参数
  const m = code.match(/[?&]code=([^&\s]+)/);
  const authCode = m && m[1] ? decodeURIComponent(m[1]) : code.trim();
  const data = await postForm(
    `https://${OAUTH_HOST}/account/api/oauth/token`,
    { grant_type: 'authorization_code', code: authCode },
    CLIENT_BASIC,
  );
  return {
    accessToken: data.access_token,
    accountId: data.account_id,
    displayName: data.displayName || data.display_name,
    expiresAt: Date.now() + (Number(data.expires_in) || 7200) * 1000,
  };
}

/** 游戏库：GET /library/api/public/items（分页，continue 游标） */
export async function library(session: EpicSession, maxPages = 40): Promise<EpicGame[]> {
  const out: EpicGame[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const url =
      `https://${LIBRARY_HOST}/library/api/public/items?includeMetadata=true` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const data = await getJson(url, session.accessToken);
    const records = (data?.records ?? []) as any[];
    for (const r of records) {
      const meta = r?.metadata ?? {};
      out.push({
        appName: r?.appName ?? meta?.mainGameItem?.releaseInfo?.[0]?.appId ?? '',
        title: meta?.title ?? '',
        namespace: r?.namespace ?? '',
        catalogItemId: r?.catalogItemId ?? '',
        platform: r?.platform,
        acquiredAt: r?.acquisitionDate,
      });
    }
    cursor = data?.responseMetadata?.nextCursor || data?.nextCursor;
    if (!cursor || records.length === 0) break;
  }
  // includeMetadata=true 实测不回 metadata（全是 null），title 要单独走 catalog 接口补。
  // 并发补，失败的留空不影响整条。
  const need = out.filter((g) => !g.title && g.namespace && g.catalogItemId);
  const LIMIT = 6;
  for (let i = 0; i < need.length; i += LIMIT) {
    const batch = need.slice(i, i + LIMIT);
    await Promise.all(
      batch.map(async (g) => {
        try {
          g.title = await catalogTitle(session, g.namespace, g.catalogItemId);
        } catch {
          /* 单个失败留空 */
        }
      }),
    );
  }
  return out;
}

/** catalog 取游戏名：includeMetadata 不回 metadata，只能逐条查。 */
async function catalogTitle(session: EpicSession, namespace: string, catalogItemId: string): Promise<string> {
  const data = await getJson(
    `https://${CATALOG_HOST}/catalog/api/shared/namespace/${namespace}/items/${catalogItemId}`,
    session.accessToken,
  );
  return String(data?.title ?? '');
}

/** 游玩时长：GET .../playtime/account/<id>/all，返回数组 [{artifactId, totalTime(秒)}]。
 *  Legendary 未实现这条口，字段是实测出来的：totalTime 单位是秒、artifactId 对应
 *  library 记录的 appName（GUID 形态）。 */
export async function playtimes(session: EpicSession): Promise<Record<string, number>> {
  try {
    const data = await getJson(
      `https://${LIBRARY_HOST}/library/api/public/playtime/account/${session.accountId}/all`,
      session.accessToken,
    );
    const out: Record<string, number> = {};
    const list = Array.isArray(data) ? data : Object.values(data ?? {});
    for (const it of list as any[]) {
      const key = String(it?.artifactId ?? it?.appName ?? '');
      if (!key) continue;
      out[key] = Math.round((Number(it?.totalTime) || 0) / 60); // 秒 → 分钟
    }
    return out;
  } catch {
    return {}; // 上游没有这条口时不让 library 整条挂掉
  }
}

/** 本周免费游戏（免登录）。 */
export async function freeGames(locale = 'zh-CN', country = 'CN'): Promise<EpicFreeGame[]> {
  const data = await getJson(
    `https://${FREE_HOST}/freeGamesPromotions?locale=${locale}&country=${country}`,
  );
  const elements = (data?.data?.Catalog?.searchStore?.elements ?? []) as any[];
  const out: EpicFreeGame[] = [];
  for (const e of elements) {
    const promos = e?.promotions ?? {};
    const offers = [
      ...(promos?.promotionalOffers ?? []),
      ...(promos?.upcomingPromotionalOffers ?? []),
    ];
    if (offers.length === 0) continue;
    const offer = offers[0]?.promotionalOffers?.[0] ?? {};
    const images = (e?.keyImages ?? []) as any[];
    out.push({
      title: e?.title ?? '',
      description: e?.description,
      imageUrl: images.find((i: any) => i.type === 'DieselStoreFrontWide')?.url ?? images[0]?.url,
      startAt: offer?.startDate,
      endAt: offer?.endDate,
      isMystery: !e?.title || /mystery/i.test(e.title),
    });
  }
  return out;
}
