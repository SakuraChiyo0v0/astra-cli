/**
 * `astra weather`：查天气（open-meteo，不需要 key）。
 *
 *   weather                        # 当前位置的实况 + 今天
 *   weather --days 3               # 未来 3 天
 *   weather --city 上海            # 换城市（内置几个常用点，其他走 --lat/--lon）
 *   weather --lat 31.98 --lon 118.75
 *
 * 为什么放进 CLI：以前是 scripts/weather*.py 一堆脚本各写一套取数和口径，
 * 「上周下了几天雨」这种问题要在几个文件里拼。这里只做一件事：
 * 取 open-meteo 的实况/逐日/小时，按统一口径输出 JSON；写库和提醒仍走脚本。
 *
 * 口径（别改，改了下游统计会和历史不一致）：
 * - 温度均用摄氏；降水概率取 0–100 整数；风向转成八方位中文
 * - 「今天」= 当地时区当天 00:00–24:00，不是 UTC
 * - 高低温来自 daily 的 max/min，不是小时序列极值
 */
import type { Command, CommandResult } from '../core/command.ts'
import { invalidInput } from '../core/errors.ts'
import { okResult } from '../core/output.ts'

const API = 'https://api.open-meteo.com/v1/forecast'
const AQI_API = 'https://air-quality-api.open-meteo.com/v1/air-quality'
const TZ = 'Asia/Shanghai'

/** 内置城市（常用点，够用就不必每次给经纬度）。 */
const CITIES: Record<string, { lat: number; lon: number }> = {
  南京: { lat: 32.06, lon: 118.79 },
  建邺: { lat: 32.03, lon: 118.73 },
  上海: { lat: 31.23, lon: 121.47 },
  北京: { lat: 39.9, lon: 116.4 },
  深圳: { lat: 22.54, lon: 114.06 },
  杭州: { lat: 30.27, lon: 120.16 },
}
const DEFAULT = CITIES['建邺']!

const WMO: Record<number, string> = {
  0: '晴', 1: '晴间多云', 2: '多云', 3: '阴',
  45: '雾', 48: '冻雾',
  51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨',
  56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '阵雨', 81: '强阵雨', 82: '暴雨',
  85: '阵雪', 86: '强阵雪',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷暴伴冰雹',
}

const DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北']

function dirOf(deg: number | null | undefined): string | null {
  if (deg == null || Number.isNaN(deg)) return null
  return DIRS[Math.round(((deg % 360) / 45)) % 8] ?? null
}

function aqiLabel(aqi: number | null): string | null {
  if (aqi == null) return null
  if (aqi <= 50) return '优'
  if (aqi <= 100) return '良'
  if (aqi <= 150) return '轻度污染'
  if (aqi <= 200) return '中度污染'
  if (aqi <= 300) return '重度污染'
  return '严重污染'
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { 'User-Agent': 'astra-cli' } })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  return res.json()
}

const command: Command = {
  name: 'weather',
  summary: '查天气：实况 + 逐日 + 空气质量（open-meteo，免 key）',
  usage: 'astra weather [--city 南京] [--lat 32.0 --lon 118.7] [--days 3]',
  options: {
    city: { type: 'string', description: '内置城市名（南京/建邺/上海/北京/深圳/杭州）', valueName: 'name' },
    lat: { type: 'string', description: '纬度（配合 --lon）', valueName: '度' },
    lon: { type: 'string', description: '经度（配合 --lat）', valueName: '度' },
    days: { type: 'string', description: '看几天（1–7，默认 2）', valueName: 'n' },
    hourly: { type: 'boolean', description: '附带未来 24 小时逐时（降水概率/温度）' },
  },
  notes: [
    '位置优先级：--lat/--lon > --city > 默认（南京建邺）。',
    '只读、不需要 key；失败直接报错，不返回空壳。',
    '写库/下雨提醒仍走 scripts/*.py，这里只负责取数。',
  ],
  run: async (ctx): Promise<CommandResult> => {
    let lat = DEFAULT.lat
    let lon = DEFAULT.lon
    let label = '建邺'
    if (typeof ctx.values.city === 'string' && ctx.values.city.trim()) {
      const hit = CITIES[ctx.values.city.trim()]
      if (!hit) throw invalidInput(`没有内置「${ctx.values.city}」；用 --lat/--lon，或从 ${Object.keys(CITIES).join('/')} 里选`)
      lat = hit.lat
      lon = hit.lon
      label = ctx.values.city.trim()
    }
    if (ctx.values.lat !== undefined || ctx.values.lon !== undefined) {
      const a = Number(ctx.values.lat)
      const b = Number(ctx.values.lon)
      if (!Number.isFinite(a) || !Number.isFinite(b)) throw invalidInput('--lat 和 --lon 要一起给，且是数字')
      lat = a
      lon = b
      label = `${a},${b}`
    }
    const days = Math.min(7, Math.max(1, Number(ctx.values.days ?? 2) || 2))
    // 逐时窗口要跨到明天，否则深夜只剩几个小时
    const fd = ctx.values.hourly === true ? Math.max(2, days) : days

    const u =
      `${API}?latitude=${lat}&longitude=${lon}` +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset' +
      '&hourly=precipitation_probability,temperature_2m' +
      `&timezone=${TZ}&forecast_days=${fd}`
    const d = await getJson(u)

    let aqi: number | null = null
    try {
      const a = await getJson(`${AQI_API}?latitude=${lat}&longitude=${lon}&current=pm2_5,pm10,us_aqi&timezone=${TZ}`)
      aqi = a?.current?.us_aqi ?? null
    } catch {
      aqi = null
    }

    const cur = d.current ?? {}
    const daily = d.daily ?? {}
    const list = (daily.time ?? []).map((t: string, i: number) => ({
      date: t,
      desc: WMO[daily.weather_code?.[i]] ?? '未知',
      code: daily.weather_code?.[i] ?? null,
      high: daily.temperature_2m_max?.[i] ?? null,
      low: daily.temperature_2m_min?.[i] ?? null,
      rainProb: daily.precipitation_probability_max?.[i] ?? null,
      rainMm: daily.precipitation_sum?.[i] ?? null,
      sunrise: daily.sunrise?.[i] ?? null,
      sunset: daily.sunset?.[i] ?? null,
    }))

    const now = {
      temp: cur.temperature_2m ?? null,
      feels: cur.apparent_temperature ?? null,
      desc: WMO[cur.weather_code] ?? '未知',
      code: cur.weather_code ?? null,
      humidity: cur.relative_humidity_2m ?? null,
      rain: cur.precipitation ?? null,
      wind: cur.wind_speed_10m ?? null,
      windDir: dirOf(cur.wind_direction_10m),
      aqi,
      aqiLabel: aqiLabel(aqi),
    }

    let hours: any[] | undefined
    if (ctx.values.hourly === true) {
      const times: string[] = d.hourly?.time ?? []
      const pops: any[] = d.hourly?.precipitation_probability ?? []
      const temps: any[] = d.hourly?.temperature_2m ?? []
      const nowKey = String(cur.time ?? '').slice(0, 13)
      const start = Math.max(0, times.findIndex((t) => t.slice(0, 13) >= nowKey))
      hours = times.slice(start, start + 24).map((t, i) => {
        const k = start + i
        return { time: t, temp: temps[k] ?? null, rainProb: pops[k] ?? null }
      })
    }

    const data: any = { city: label, lat, lon, updatedAt: cur.time ?? null, now, days: list }
    if (hours) data.hours = hours
    return {
      ...okResult(data, []),
      table: {
        headers: ['日期', '天气', '温度', '降水概率', '降水量'],
        rows: list.map((x: any) => [
          x.date,
          x.desc,
          `${x.low ?? '—'}~${x.high ?? '—'}°`,
          x.rainProb == null ? '—' : `${x.rainProb}%`,
          x.rainMm == null ? '—' : `${x.rainMm}mm`,
        ]),
      },
    }
  },
}

export const weatherCommands: Command[] = [command]
