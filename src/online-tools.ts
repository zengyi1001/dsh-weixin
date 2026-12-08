/** Read-only public online lookups used by the Weixin tools. */

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search'
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'
const GEOCODING_DOCS = 'https://open-meteo.com/en/docs/geocoding-api'
const FORECAST_DOCS = 'https://open-meteo.com/en/docs'
const REQUEST_TIMEOUT_MS = 10_000
const MAX_LOCATION_LENGTH = 100
const MAX_QUERY_LENGTH = 500

type GeoResult = {
  name?: unknown
  country?: unknown
  admin1?: unknown
  latitude?: unknown
  longitude?: unknown
  timezone?: unknown
  population?: unknown
  feature_code?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, max) : ''
}

async function getJson(url: URL, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(url, { signal: AbortSignal.any([signal, timeout]), redirect: 'error', headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error('The weather service is temporarily unavailable')
    return await response.json() as unknown
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error
    if (timeout.aborted) throw new Error('The weather request timed out')
    throw new Error('The weather service is temporarily unavailable')
  }
}

function locationQuery(location: string): string {
  if (typeof location !== 'string' || !location.trim() || location.length > MAX_LOCATION_LENGTH) {
    throw new Error('Enter a city or place name (up to 100 characters).')
  }
  // Common Chinese city suffixes impair geocoder matching; preserve the original for display.
  return location.trim().replace(/(?:特别行政区|自治区|自治州|市|省|县|区)$/u, '')
}

function weatherDescription(code: number): string {
  if (code === 0) return 'clear sky'
  if ([1, 2, 3].includes(code)) return 'partly cloudy to overcast'
  if ([45, 48].includes(code)) return 'fog'
  if ([51, 53, 55, 56, 57].includes(code)) return 'drizzle'
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return 'rain/showers'
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow'
  if ([95, 96, 99].includes(code)) return 'thunderstorm'
  return `weather code ${code}`
}

/** Query Open-Meteo's public geocoder and forecast APIs for a place name. */
export async function queryWeather(location: string, signal: AbortSignal): Promise<string> {
  const query = locationQuery(location)
  const geoUrl = new URL(GEOCODING_URL)
  geoUrl.searchParams.set('name', query)
  geoUrl.searchParams.set('count', '10')
  geoUrl.searchParams.set('language', /[\u3400-\u9fff]/u.test(query) ? 'zh' : 'en')
  geoUrl.searchParams.set('format', 'json')
  const geo = await getJson(geoUrl, signal)
  const results = isRecord(geo) && Array.isArray(geo.results) ? geo.results.filter(isRecord) as GeoResult[] : []
  if (!results.length) return `No matching place was found for “${location.trim()}”. Try a city name with its country or region.`

  const exact = results.filter(item => boundedText(item.name, 100).toLocaleLowerCase() === query.toLocaleLowerCase())
  const candidates = exact.length ? exact : results
  const identities = new Set(candidates.map(item => `${boundedText(item.name, 100)}|${boundedText(item.admin1, 100)}|${boundedText(item.country, 100)}`))
  const majorCities = exact.filter(item => (item.feature_code === 'PPLC' || item.feature_code === 'PPLA')
    && typeof item.population === 'number' && item.population >= 250_000)
  if (identities.size > 1 && exact.length > 1 && majorCities.length !== 1) {
    return `“${location.trim()}” matches multiple places. Please add a country or region to disambiguate it.`
  }
  const place = majorCities.length === 1 ? majorCities[0] : candidates[0]
  if (typeof place.latitude !== 'number' || !Number.isFinite(place.latitude) || Math.abs(place.latitude) > 90
    || typeof place.longitude !== 'number' || !Number.isFinite(place.longitude) || Math.abs(place.longitude) > 180) {
    throw new Error('The weather service returned an invalid location.')
  }
  const timezone = boundedText(place.timezone, 80)
  const url = new URL(FORECAST_URL)
  url.searchParams.set('latitude', String(place.latitude))
  url.searchParams.set('longitude', String(place.longitude))
  url.searchParams.set('current', 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m')
  url.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min,weather_code')
  url.searchParams.set('forecast_days', '1')
  url.searchParams.set('timezone', timezone && timezone !== 'null' ? timezone : 'auto')
  const forecast = await getJson(url, signal)
  if (!isRecord(forecast) || !isRecord(forecast.current) || !isRecord(forecast.daily)) {
    throw new Error('The weather service returned incomplete forecast data.')
  }
  const current = forecast.current
  const daily = forecast.daily
  const temp = current.temperature_2m
  const code = current.weather_code
  const time = boundedText(current.time, 40)
  const dailyMax = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max[0] : undefined
  const dailyMin = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min[0] : undefined
  const dailyCode = Array.isArray(daily.weather_code) ? daily.weather_code[0] : undefined
  if (typeof temp !== 'number' || !Number.isFinite(temp) || typeof code !== 'number' || !Number.isFinite(code) || !time) {
    throw new Error('The weather service returned invalid current conditions.')
  }
  const name = boundedText(place.name, 100) || location.trim()
  const region = [boundedText(place.admin1, 100), boundedText(place.country, 100)].filter(Boolean).join(', ')
  let output = `Weather for ${name}${region ? `, ${region}` : ''} (local time ${time}): ${temp}°C, ${weatherDescription(code)}.`
  if (typeof dailyMin === 'number' && Number.isFinite(dailyMin) && typeof dailyMax === 'number' && Number.isFinite(dailyMax)) {
    output += ` Today: ${dailyMin}°C to ${dailyMax}°C${typeof dailyCode === 'number' ? `, ${weatherDescription(dailyCode)}` : ''}.`
  }
  output += ` These are modelled current conditions, not a station measurement. Source: Open-Meteo (${FORECAST_DOCS}; geocoding: ${GEOCODING_DOCS}).`
  return output
}

type WebService = { search(input: { query: string; maxResults: number; llmProvider?: string }, signal: AbortSignal): Promise<unknown> }
type WebContext = { get(name: 'web'): WebService | undefined }

/** Search through the host DSH web service; never falls back to another provider. */
export async function searchWeb(ctx: WebContext, query: string, provider: string | undefined, signal: AbortSignal): Promise<string> {
  if (typeof query !== 'string' || !query.trim() || query.length > MAX_QUERY_LENGTH) {
    throw new Error('Enter a search query (up to 500 characters).')
  }
  signal.throwIfAborted()
  const web = ctx.get('web')
  if (!web) throw new Error('The DSH web search service is unavailable.')
  let result: unknown
  try {
    result = await web.search({ query: query.trim(), maxResults: 5, llmProvider: provider },
      AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]))
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error
    if (isRecord(error) && error.code === 'WEB_PROVIDER_CREDENTIAL_MISSING') {
      throw new Error('网页搜索需要在 DSH 的网页搜索设置中配置提供方凭据。')
    }
    throw new Error('DSH 网页搜索暂不可用。')
  }
  const rawSources = isRecord(result) ? result.sources : undefined
  if (!Array.isArray(rawSources)) return 'Web search returned no usable results.'
  const lines: string[] = []
  for (const item of rawSources.slice(0, 5)) {
    if (!isRecord(item)) continue
    const rawUrl = boundedText(item.url, 2048)
    let safeUrl: string
    try {
      const parsed = new URL(rawUrl)
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) continue
      safeUrl = parsed.href
    } catch { continue }
    const title = boundedText(item.title, 200) || safeUrl
    const body = boundedText(item.summary ?? item.snippet, 1200)
    lines.push(`${title}\n${safeUrl}${body ? `\n${body}` : ''}`)
  }
  return lines.length ? lines.join('\n\n').slice(0, 7000) : 'Web search returned no usable results.'
}
