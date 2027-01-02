/**
 * placeSearchService.js
 * 地點搜尋、視角 POI 探索與維基百科圖文富化服務
 * 1. Photon (Komoot OSM) + OSM Nominatim 雙源免 Key 融合搜尋（跨語正規化、地理加權、旅遊語意重排、80m 去重、5 分鐘快取）
 * 2. 座標與 Google Maps 網址即時解析（含短網址透過 Worker unshorten 展開）
 * 3. Overpass API 視野 POI 景點/美食探索 (免 Key)
 * 4. Wikipedia / Wikimedia 景點圖文富化 (免 Key)
 */

import { haversineMeters as quickHaversineMeters } from '@shared';
import { logger } from '../../utils/logger';
import { isEffectivelyOffline } from '../sync/offlineModeService';
import { resolveSyncAuthContext } from '../auth/teamAuthService';
import {
    cleanPlaceQueryText,
    buildPlaceSearchQuery,
    isDescriptiveAddressNote,
    parseRouteEndpoints,
} from '../map/transitousService';

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 120;
const ENGINE_TIMEOUT_MS = 4500;
const DEDUP_RADIUS_METERS = 80;

const searchCache = new Map();

const TAIWAN_AREA_RE =
    /(台北|臺北|新北|桃園|台中|臺中|台南|臺南|高雄|新竹|花蓮|宜蘭|屏東|嘉義|基隆|苗栗|彰化|南投|雲林|台東|臺東|澎湖|金門|馬祖)/;

const JAPAN_AREA_RE =
    /(東京|大阪|京都|新宿|澀谷|渋谷|池袋|上野|淺草|秋葉原|銀座|品川|橫濱|横浜|札幌|小樽|函館|福岡|博多|名古屋|奈良|神戶|神戸|沖繩|那霸|成田|羽田|關西|輕井澤|箱根|河口湖|富士山|金澤|金沢|廣島|仙台|熊本|鹿兒島|長崎|築地|表參道|原宿|六本木|台場|明治神宮|晴空塔|湯澤|越後湯澤|熱海|日光|鎌倉|江之島|橫須賀|伊豆|宇都宮|群馬|新潟|長野|白馬|高山|合掌村|白川鄉|富山|大宮|幕張|舞濱|迪士尼|川越|高尾山|秩父|草津|鬼怒川|那須|青森|旭川|富良野|美瑛|阿蘇|別府|由布院|湯布院|高千穗|宮島|倉敷|直島|高松|松山|道後|石垣|宮古)/;

const TC_TO_JA_KANJI = {
    澤: '沢',
    淺: '浅',
    澀: '渋',
    廣: '広',
    濱: '浜',
    櫻: '桜',
    驛: '駅',
    關: '関',
    鐵: '鉄',
    樂: '楽',
    灣: '湾',
    瀧: '滝',
    學: '学',
    國: '国',
    會: '会',
    寶: '宝',
    萬: '万',
    與: '与',
    點: '点',
    邊: '辺',
    龍: '竜',
    龜: '亀',
    鹽: '塩',
    豐: '豊',
    區: '区',
    縣: '県',
    廳: '庁',
    圖: '図',
};

function convertTcToJaKanji(str) {
    return String(str || '').replace(
        /[澤淺澀廣濱櫻驛關鐵樂灣瀧學國會寶萬與點邊龍龜鹽豐區縣廳圖]/g,
        (ch) => TC_TO_JA_KANJI[ch] || ch
    );
}

const GOOGLE_SHORT_URL_RE = /^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\/\S+/i;

const ARROW_IN_QUERY_RE = /(?:→|➔|->|=>|⇒|➡|➜|⟶|>|＞)/;

/**
 * 產生多階段地理編碼查詢隊列（供 EditPlaceModal 自動定位搜尋使用）：
 * 1. 若為 A → B 路線卡，優先依 targetEndpoint（預設終點）拆站並附上無 JR 前綴版本
 * 2. 智慧組合關鍵字 buildPlaceSearchQuery
 * 3. 清洗後地址（略過純相對距離備註）
 * 4. 清洗後名稱（已移除 [廣域券D1 · 去程] 等前導標籤）
 */
export function buildGeocodeQueryQueue({ name = '', address = '', targetEndpoint = 'destination' } = {}) {
    const queue = [];
    const seen = new Set();
    const push = (raw) => {
        const s = String(raw || '').trim();
        if (!s || s.length < 2 || ARROW_IN_QUERY_RE.test(s)) return;
        const key = s.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        queue.push(s);
    };

    const route = parseRouteEndpoints({ name, address });
    if (route) {
        const target = targetEndpoint === 'origin' ? route.origin : route.destination;
        push(target);
        const noJr = target.replace(/^JR\s+/i, '').trim();
        if (noJr && noJr !== target) push(noJr);
    }

    push(buildPlaceSearchQuery({ name, address }));

    const cleanAddr = cleanPlaceQueryText(address);
    if (cleanAddr && !isDescriptiveAddressNote(cleanAddr)) {
        push(cleanAddr);
    }

    push(cleanPlaceQueryText(name));

    return queue.slice(0, 4);
}

export function clearSearchCache() {
    searchCache.clear();
}

function isValidCoord(lat, lng) {
    if (lat === null || lat === undefined || lng === null || lng === undefined) return false;
    if (typeof lat === 'string' && lat.trim() === '') return false;
    if (typeof lng === 'string' && lng.trim() === '') return false;
    if (typeof lat === 'boolean' || typeof lng === 'boolean') return false;
    const la = Number(lat);
    const ln = Number(lng);
    return (
        Number.isFinite(la) &&
        Number.isFinite(ln) &&
        la >= -90 &&
        la <= 90 &&
        ln >= -180 &&
        ln <= 180 &&
        !(la === 0 && ln === 0)
    );
}

/**
 * 跨語旅遊詞彙正規化（具台灣地區防誤譯保護）
 * @returns {{ original: string, jaVariant: string | null, nominatimQuery: string, matchTokens: string[] }}
 */
export function normalizeSearchVariants(rawQuery, options = {}) {
    const q = String(rawQuery || '').trim();
    if (!q) {
        return { original: '', jaVariant: null, nominatimQuery: '', matchTokens: [] };
    }

    const { biasLat, biasLng } = options;
    const hasBias = isValidCoord(biasLat, biasLng);
    const isTaiwanBias =
        hasBias && biasLat >= 21.5 && biasLat <= 26.5 && biasLng >= 118 && biasLng <= 122.5;
    const isJapanBias =
        hasBias && !isTaiwanBias && biasLat >= 24 && biasLat <= 46 && biasLng >= 122.5 && biasLng <= 146;

    const isTaiwanQuery = TAIWAN_AREA_RE.test(q);
    const isJapanQuery = JAPAN_AREA_RE.test(q);

    let jaVariant = null;
    const shouldTryJaVariant =
        !isTaiwanQuery &&
        !isTaiwanBias &&
        (isJapanQuery ||
            isJapanBias ||
            /^JR\s+/i.test(q) ||
            /(火車站|地鐵站|捷運站|車站|機場|飯店|酒店|觀景台)/.test(q) ||
            /(?:站)(?=$|[\s,，()（）])/.test(q));

    if (shouldTryJaVariant) {
        const converted = convertTcToJaKanji(
            q
                .replace(/(火車站|地鐵站|捷運站|車站|站)(?=$|[\s,，()（）])/g, '駅')
                .replace(/機場/g, '空港')
                .replace(/(大飯店|飯店|酒店)/g, 'ホテル')
                .replace(/觀景台/g, '展望台')
        );
        if (converted !== q) {
            jaVariant = converted;
        }
    }

    // P-01 & P-02：Nominatim 嚴格最多 1 筆請求；台灣地名維持原詞，日本場景使用日文變體提升命中率
    const nominatimQuery = jaVariant || q;
    const matchTokens = Array.from(
        new Set(
            [q, jaVariant]
                .filter(Boolean)
                .map((s) => normalizeForMatch(s))
                .filter(Boolean)
        )
    );

    return { original: q, jaVariant, nominatimQuery, matchTokens };
}

function normalizeForMatch(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/[\s\-_・,，.。()（）]/g, '')
        .replace(/(火車站|地鐵站|捷運站|車站)/g, '駅')
        .replace(/機場/g, '空港')
        .replace(/(飯店|酒店)/g, 'ホテル');
}

/**
 * 將 OSM class / type 分類為友善旅遊圖示、中文標籤與重排權重
 */
export function classifyPlaceCategory(osmClass = '', osmType = '') {
    const cls = String(osmClass || '').toLowerCase();
    const typ = String(osmType || '').toLowerCase();

    if (
        (cls === 'railway' && /(station|halt|subway|tram_stop|stop)/.test(typ)) ||
        (cls === 'public_transport' && /station/.test(typ)) ||
        typ === 'station'
    ) {
        return { categoryIcon: '🚉', categoryLabel: '車站', categoryScore: 28 };
    }
    if (cls === 'aeroway' || typ === 'aerodrome' || typ === 'airport') {
        return { categoryIcon: '✈️', categoryLabel: '機場', categoryScore: 28 };
    }
    if (cls === 'tourism' && /(museum|gallery)/.test(typ)) {
        return { categoryIcon: '🎨', categoryLabel: '美術館/博物館', categoryScore: 22 };
    }
    if (cls === 'tourism' && /(hotel|hostel|guest_house|motel|resort|apartment)/.test(typ)) {
        return { categoryIcon: '🏨', categoryLabel: '住宿', categoryScore: 16 };
    }
    if (cls === 'tourism' && /(attraction|viewpoint|theme_park|zoo|aquarium|artwork)/.test(typ)) {
        return { categoryIcon: '📸', categoryLabel: '景點', categoryScore: 22 };
    }
    if (cls === 'historic' || (cls === 'amenity' && typ === 'place_of_worship')) {
        return { categoryIcon: '⛩️', categoryLabel: '古蹟/寺社', categoryScore: 22 };
    }
    if (cls === 'amenity' && typ === 'cafe') {
        return { categoryIcon: '☕', categoryLabel: '咖啡', categoryScore: 15 };
    }
    if (cls === 'amenity' && /(restaurant|fast_food|bar|pub|food_court|izakaya)/.test(typ)) {
        return { categoryIcon: '🍽️', categoryLabel: '餐飲', categoryScore: 15 };
    }
    if (cls === 'leisure' && /(park|garden|nature_reserve|stadium)/.test(typ)) {
        return { categoryIcon: '🌳', categoryLabel: '公園/戶外', categoryScore: 15 };
    }
    if (cls === 'shop' && /(car|car_repair|car_parts|tyres|motorcycle)/.test(typ)) {
        return { categoryIcon: '🚗', categoryLabel: '車行', categoryScore: -60 };
    }
    if (cls === 'shop' && /(mall|department_store|supermarket|convenience|bakery|clothes)/.test(typ)) {
        return { categoryIcon: '🛍️', categoryLabel: '購物', categoryScore: 10 };
    }
    if (
        cls === 'highway' &&
        /(footway|path|track|service|residential|unclassified|steps|cycleway|pedestrian)/.test(typ)
    ) {
        return { categoryIcon: '🛣️', categoryLabel: '道路/步道', categoryScore: -55 };
    }
    if (cls === 'office' || cls === 'landuse' || cls === 'industrial') {
        return { categoryIcon: '🏢', categoryLabel: '商辦/區域', categoryScore: -30 };
    }
    if (cls === 'place' && /(city|town|suburb|quarter|neighbourhood|village)/.test(typ)) {
        return { categoryIcon: '📍', categoryLabel: '地區', categoryScore: 12 };
    }
    return { categoryIcon: '📍', categoryLabel: '地點', categoryScore: 0 };
}

function formatCleanAddress(name, rawAddress) {
    const addr = String(rawAddress || '').trim();
    if (!addr) return '';
    const cleanName = String(name || '').trim();
    if (cleanName && addr.startsWith(cleanName)) {
        const stripped = addr.slice(cleanName.length).replace(/^[\s,，、]+/, '');
        if (stripped) return stripped;
    }
    return addr;
}

/**
 * 解析直接貼上的經緯度（35.6812, 139.7671）或 Google Maps 連結
 */
export function parseDirectLocationInput(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return null;

    // 1. 純經緯度："35.6812, 139.7671" 或 "35.6812 139.7671"
    const coordMatch = q.match(/^(-?\d{1,2}\.\d+)\s*[,\s]\s*(-?\d{1,3}\.\d+)$/);
    if (coordMatch) {
        const lat = parseFloat(coordMatch[1]);
        const lng = parseFloat(coordMatch[2]);
        if (isValidCoord(lat, lng)) {
            return {
                kind: 'direct',
                place: {
                    id: `coord_${lat.toFixed(5)}_${lng.toFixed(5)}`,
                    name: `自訂座標 (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
                    displayName: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
                    cleanAddress: `經緯度 ${lat.toFixed(5)}, ${lng.toFixed(5)}`,
                    address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
                    lat,
                    lng,
                    category: 'coordinate',
                    categoryIcon: '🧭',
                    categoryLabel: '座標定位',
                    source: 'direct',
                },
            };
        }
    }

    // 2. Google Maps 短網址（需透過 Worker unshorten 展開）
    if (GOOGLE_SHORT_URL_RE.test(q)) {
        return { kind: 'short_url', url: q };
    }

    // 3. Google Maps 完整網址（包含 !3dLAT!4dLNG、/@LAT,LNG 或 ?q=LAT,LNG）
    if (/^https?:\/\/.*google\.[^/]+\/maps/i.test(q)) {
        const bangMatch = q.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
        const atMatch = q.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
        const qMatch = q.match(/[?&](?:q|query)=(-?\d+\.\d+),(-?\d+\.\d+)/);
        const hit = bangMatch || qMatch || atMatch;
        if (hit) {
            const lat = parseFloat(hit[1]);
            const lng = parseFloat(hit[2]);
            if (isValidCoord(lat, lng)) {
                let extractedName = 'Google Maps 地點';
                const placeNameMatch = q.match(/\/maps\/place\/([^/@?]+)/i);
                if (placeNameMatch?.[1]) {
                    try {
                        extractedName = decodeURIComponent(placeNameMatch[1].replace(/\+/g, ' '));
                    } catch {
                        extractedName = placeNameMatch[1];
                    }
                }
                return {
                    kind: 'direct',
                    place: {
                        id: `gmaps_${lat.toFixed(5)}_${lng.toFixed(5)}`,
                        name: extractedName,
                        displayName: `${extractedName} (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
                        cleanAddress: `Google Maps 定位 (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
                        address: `Google Maps (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
                        lat,
                        lng,
                        category: 'google_maps',
                        categoryIcon: '🗺️',
                        categoryLabel: '地圖連結',
                        source: 'direct',
                    },
                };
            }
        }
    }

    return null;
}

async function fetchWithTimeout(url, externalSignal, timeoutMs = ENGINE_TIMEOUT_MS, fetchOptions = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
        if (externalSignal.aborted) {
            clearTimeout(timer);
            controller.abort();
        } else {
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
    }
    try {
        return await fetch(url, { ...fetchOptions, signal: controller.signal });
    } finally {
        clearTimeout(timer);
        if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort);
        }
    }
}

async function queryPhoton(q, options = {}) {
    const params = new URLSearchParams({
        q,
        limit: String(Math.min(12, Math.max(8, (options.limit || 8) + 2))),
    });
    if (isValidCoord(options.biasLat, options.biasLng)) {
        params.set('lat', Number(options.biasLat).toFixed(4));
        params.set('lon', Number(options.biasLng).toFixed(4));
    }
    // P-03：Photon 不支援 lang=zh-TW（會回 400），保留預設多語標籤
    const url = `https://photon.komoot.io/api/?${params.toString()}`;
    try {
        const res = await fetchWithTimeout(url, options.signal);
        if (!res.ok) return [];
        const data = await res.json();
        return (data?.features || [])
            .map((feat) => {
                const props = feat?.properties || {};
                const coords = feat?.geometry?.coordinates || [];
                const lng = Number(coords[0]);
                const lat = Number(coords[1]);
                if (!isValidCoord(lat, lng)) return null;

                const name = props.name || props.street || props.city || '';
                if (!name) return null;

                const addressParts = [
                    props.street,
                    props.housenumber,
                    props.district,
                    props.city || props.county,
                    props.state,
                    props.country,
                ].filter(Boolean);
                const address = addressParts.join(', ') || name;
                const cat = classifyPlaceCategory(props.osm_key, props.osm_value);

                return {
                    id: `photon_${props.osm_type || 'n'}_${props.osm_id || `${lat.toFixed(4)}_${lng.toFixed(4)}`}`,
                    name,
                    displayName: addressParts.length ? `${name}, ${address}` : name,
                    cleanAddress: formatCleanAddress(name, address),
                    address: addressParts.length ? `${name}, ${address}` : name,
                    lat,
                    lng,
                    category: props.osm_value || props.osm_key || 'place',
                    osmClass: props.osm_key || '',
                    osmType: props.osm_value || '',
                    categoryIcon: cat.categoryIcon,
                    categoryLabel: cat.categoryLabel,
                    categoryScore: cat.categoryScore,
                    importance: 0.35,
                    source: 'photon',
                };
            })
            .filter(Boolean);
    } catch {
        return [];
    }
}

async function queryNominatim(q, options = {}) {
    const params = new URLSearchParams({
        q,
        format: 'json',
        addressdetails: '1',
        extratags: '1',
        limit: String(Math.min(12, Math.max(8, (options.limit || 8) + 2))),
        'accept-language': 'zh-TW,zh,ja,en',
    });
    if (isValidCoord(options.biasLat, options.biasLng)) {
        const pad = 0.45;
        const west = (Number(options.biasLng) - pad).toFixed(4);
        const north = (Number(options.biasLat) + pad).toFixed(4);
        const east = (Number(options.biasLng) + pad).toFixed(4);
        const south = (Number(options.biasLat) - pad).toFixed(4);
        // 軟性 viewbox 加權（不設 bounded=1，跨城市搜尋仍查得到）
        params.set('viewbox', `${west},${north},${east},${south}`);
    }
    const url = `https://nominatim.openstreetmap.org/search?${params.toString()}`;
    const isNodeRuntime =
        typeof process !== 'undefined' && Boolean(process.versions?.node);
    const fetchOpts = isNodeRuntime
        ? {
              headers: {
                  'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8,ja;q=0.7',
                  'User-Agent': 'TREKLite-Planner/1.0',
              },
          }
        : {};
    try {
        const res = await fetchWithTimeout(url, options.signal, ENGINE_TIMEOUT_MS, fetchOpts);
        if (!res.ok) return [];
        const items = await res.json();
        return (Array.isArray(items) ? items : [])
            .map((item) => {
                const lat = parseFloat(item.lat);
                const lng = parseFloat(item.lon);
                if (!isValidCoord(lat, lng)) return null;
                const name = item.name || String(item.display_name || '').split(',')[0] || '';
                if (!name) return null;
                const cat = classifyPlaceCategory(item.class, item.type);
                const extra = item.extratags || {};
                const rawWebsite = extra.website || extra['contact:website'] || extra.url || '';
                const safeWebsite = /^https?:\/\//i.test(rawWebsite) ? rawWebsite : null;
                return {
                    id: `osm_${item.place_id}`,
                    name,
                    displayName: item.display_name || name,
                    cleanAddress: formatCleanAddress(name, item.display_name || ''),
                    address: item.display_name || name,
                    lat,
                    lng,
                    category: item.type || item.class || 'place',
                    osmClass: item.class || '',
                    osmType: item.type || '',
                    categoryIcon: cat.categoryIcon,
                    categoryLabel: cat.categoryLabel,
                    categoryScore: cat.categoryScore,
                    openingHours: extra.opening_hours || null,
                    phone: extra.phone || extra['contact:phone'] || null,
                    website: safeWebsite,
                    cuisine: extra.cuisine || null,
                    importance: Number(item.importance) || 0,
                    source: 'nominatim',
                };
            })
            .filter(Boolean);
    } catch (err) {
        if (err?.name !== 'AbortError') {
            logger.warn('Nominatim place search failed:', err);
        }
        return [];
    }
}

function scoreCandidate(item, matchTokens, options = {}) {
    let score = 0;
    const normName = normalizeForMatch(item.name);

    // P-06：Exact Match 權重 (120) 永遠高於任何類型加分，避免「明治神宮前駅」壓過「明治神宮」
    let nameScore = 0;
    for (const token of matchTokens) {
        if (!token) continue;
        if (normName === token) {
            nameScore = Math.max(nameScore, 120);
        } else if (normName.startsWith(token) || token.startsWith(normName)) {
            nameScore = Math.max(nameScore, 45);
        } else if (normName.includes(token)) {
            nameScore = Math.max(nameScore, 20);
        }
    }
    score += nameScore;

    // 旅遊語意類別加減分（車站/景點加分，中古車行/步道降權）
    score += item.categoryScore || 0;

    // OSM importance 加分
    score += Math.min(20, (Number(item.importance) || 0) * 20);

    // 地理距離加權
    let distanceKm = null;
    if (isValidCoord(options.biasLat, options.biasLng)) {
        const distM = quickHaversineMeters(
            Number(options.biasLat),
            Number(options.biasLng),
            item.lat,
            item.lng
        );
        distanceKm = Math.round((distM / 1000) * 10) / 10;
        if (distanceKm <= 5) score += 22;
        else if (distanceKm <= 25) score += 14;
        else if (distanceKm <= 80) score += 6;
        else if (distanceKm > 500) score -= 10;
    }

    return { score, distanceKm };
}

function hasMeaningfulNameOverlap(itemName, rawQuery, matchTokens) {
    const normName = normalizeForMatch(itemName);
    if (!normName) return false;
    for (const token of matchTokens) {
        if (!token) continue;
        if (normName === token || normName.includes(token) || token.includes(normName)) {
            return true;
        }
    }
    // 對於英文多詞查詢（例："Tokyo Tower"），檢查實詞（長度 >= 3，排除常見停用詞）是否出現在名稱中
    const stopWords = new Set(['the', 'and', 'for', 'this', 'that', 'with', 'from', 'out', 'view', 'also', 'check', 'plain', 'coords', 'place']);
    const words = String(rawQuery || '')
        .toLowerCase()
        .split(/[\s,.:;!?/\\()（）\-_]+/)
        .filter((w) => w.length >= 3 && !stopWords.has(w));
    if (words.length > 0) {
        return words.some((w) => normName.includes(w));
    }
    // CJK 查詢（例如 "東京晴空塔" vs Photon "東京スカイツリー"）：允許 CJK 前兩字前綴重疊（如 "東京"）
    const cjkChars = String(rawQuery || '').replace(/[^\u4e00-\u9fff\u3040-\u30ff]/g, '');
    if (cjkChars.length >= 2) {
        return normName.includes(cjkChars.slice(0, 2));
    }
    return false;
}

function mergeAndRankCandidates(rawList, rawQuery, matchTokens, options = {}) {
    // 過濾 Photon 對非地名句子（如 "Check out this place:"）產生的無關模糊雜訊
    const filteredRaw = rawList.filter((item) => {
        if (item.source === 'nominatim') return true;
        return hasMeaningfulNameOverlap(item.name, rawQuery, matchTokens);
    });

    const scored = filteredRaw.map((item) => {
        const { score, distanceKm } = scoreCandidate(item, matchTokens, options);
        return { ...item, _score: score, distanceKm };
    });

    // 先依分數由高到低排序，再做 80m 座標去重，確保保留最高分代表
    scored.sort((a, b) => b._score - a._score);

    const origNorm = normalizeForMatch(rawQuery);
    const deduped = [];
    for (const cand of scored) {
        const duplicate = deduped.find((kept) => {
            const dist = quickHaversineMeters(kept.lat, kept.lng, cand.lat, cand.lng);
            if (dist > DEDUP_RADIUS_METERS) return false;
            const a = normalizeForMatch(kept.name);
            const b = normalizeForMatch(cand.name);
            return a === b || a.includes(b) || b.includes(a) || dist <= 40;
        });
        if (!duplicate) {
            deduped.push(cand);
        } else {
            // 80m 內合併時，若候選點名稱更貼近使用者原始輸入語系（如 Nominatim 繁中名稱），優先採用其顯示名稱
            const keptNorm = normalizeForMatch(duplicate.name);
            const candNorm = normalizeForMatch(cand.name);
            if (candNorm === origNorm && keptNorm !== origNorm) {
                duplicate.name = cand.name;
                if (cand.displayName) duplicate.displayName = cand.displayName;
                if (cand.cleanAddress) duplicate.cleanAddress = cand.cleanAddress;
            } else if (!duplicate.cleanAddress && cand.cleanAddress) {
                duplicate.cleanAddress = cand.cleanAddress;
            }
            if (!duplicate.openingHours && cand.openingHours) duplicate.openingHours = cand.openingHours;
            if (!duplicate.phone && cand.phone) duplicate.phone = cand.phone;
            if (!duplicate.website && cand.website) duplicate.website = cand.website;
            if (!duplicate.cuisine && cand.cuisine) duplicate.cuisine = cand.cuisine;
        }
    }

    const limit = options.limit || 8;
    return deduped
        .slice(0, limit)
        .map(({ _score, osmClass, osmType, categoryScore, importance, ...publicItem }) => publicItem);
}

/**
 * 智慧多源免 Key 地點搜尋（100% 向下相容單參數 searchPlaces(query)）
 * @param {string} query
 * @param {{ biasLat?: number, biasLng?: number, limit?: number, signal?: AbortSignal }} [options]
 */
export async function searchPlaces(query, options = {}) {
    if (!query || typeof query !== 'string' || !query.trim()) return [];
    const q = query.trim();

    // 1. 直接解析經緯度或 Google Maps 完整網址（0ms）
    const direct = parseDirectLocationInput(q);
    if (direct?.kind === 'direct') {
        const { distanceKm } = scoreCandidate(direct.place, [], options);
        return [{ ...direct.place, distanceKm }];
    }
    if (direct?.kind === 'short_url') {
        const proxyBase = import.meta.env?.VITE_FLIGHT_PROXY_URL || '';
        if (proxyBase && !isEffectivelyOffline()) {
            try {
                const authCtx = resolveSyncAuthContext({ explicitEndpointUrl: proxyBase });
                const headers = authCtx.apiToken ? { Authorization: `Bearer ${authCtx.apiToken}` } : {};
                const res = await fetchWithTimeout(
                    `${proxyBase.replace(/\/$/, '')}/?api=unshorten&url=${encodeURIComponent(direct.url)}`,
                    options.signal,
                    ENGINE_TIMEOUT_MS,
                    { headers, credentials: 'include' }
                );
                if (res.ok) {
                    const data = await res.json();
                    const expanded = parseDirectLocationInput(data?.resolvedUrl || data?.expandedUrl || data?.url || '');
                    if (expanded?.kind === 'direct') {
                        const { distanceKm } = scoreCandidate(expanded.place, [], options);
                        return [{ ...expanded.place, distanceKm }];
                    }
                }
            } catch {
                // fallback below
            }
        }
        return [];
    }

    // 2. 檢查 5 分鐘快取
    const biasKey = isValidCoord(options.biasLat, options.biasLng)
        ? `${Number(options.biasLat).toFixed(2)},${Number(options.biasLng).toFixed(2)}`
        : 'none';
    const cacheKey = `${q.toLowerCase()}|${biasKey}|${options.limit || 8}`;
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL_MS) {
        return cached.items;
    }

    // P-09：離線時直接短路，不白等 4 秒逾時
    if (isEffectivelyOffline()) {
        return cached?.items || [];
    }

    const { original, jaVariant, nominatimQuery, matchTokens } = normalizeSearchVariants(q, options);

    // P-01：Nominatim 嚴格最多 1 筆請求；Photon 承擔原詞＋變體併行
    const tasks = [
        queryNominatim(nominatimQuery, options),
        queryPhoton(original, options),
    ];
    if (jaVariant && jaVariant !== original) {
        tasks.push(queryPhoton(jaVariant, options));
    }

    const settled = await Promise.allSettled(tasks);
    const mergedRaw = [];
    for (const r of settled) {
        if (r.status === 'fulfilled' && Array.isArray(r.value)) {
            mergedRaw.push(...r.value);
        }
    }

    if (options.signal?.aborted) return [];

    const ranked = mergeAndRankCandidates(mergedRaw, q, matchTokens, options);

    if (ranked.length > 0) {
        if (searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
            const firstKey = searchCache.keys().next().value;
            if (firstKey) searchCache.delete(firstKey);
        }
        searchCache.set(cacheKey, { ts: Date.now(), items: ranked });
    }

    return ranked;
}

/**
 * 透過 Overpass API 抓取當前地圖視角 (Bounding Box) 內的熱門景點與美食
 * @param {{south: number, west: number, north: number, east: number}} bbox
 * @param {'sights' | 'food' | 'lodging' | 'transit'} category
 */
const POI_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const OVERPASS_MIN_INTERVAL_MS = 1500;
const OVERPASS_MAX_BBOX_SPAN_DEG = 1.5;
const poiCache = new Map();
const wikiCache = new Map();
let lastOverpassCallAt = 0;

/**
 * 透過 Overpass API 抓取當前地圖視角 (Bounding Box) 內的熱門景點與美食
 * 具備 1.5s 節流防護、BBox 面積保護、10s Timeout 與 24h 快取
 * @param {{south: number, west: number, north: number, east: number}} bbox
 * @param {'sights' | 'food' | 'lodging' | 'transit' | 'convenience' | 'toilets'} category
 */
export async function fetchViewportPOIs(bbox, category = 'sights', limit = 25) {
    if (!bbox) return [];

    const { south, west, north, east } = bbox;
    if (
        Math.abs(north - south) > OVERPASS_MAX_BBOX_SPAN_DEG ||
        Math.abs(east - west) > OVERPASS_MAX_BBOX_SPAN_DEG
    ) {
        logger.warn('Overpass BBox too large; zoom in to explore POIs');
        return [];
    }

    const cacheKey = `${category}:${south.toFixed(3)},${west.toFixed(3)},${north.toFixed(3)},${east.toFixed(3)}`;
    const cached = poiCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < POI_CACHE_TTL_MS) {
        return cached.items;
    }
    if (isEffectivelyOffline()) {
        return cached?.items || [];
    }

    const now = Date.now();
    if (now - lastOverpassCallAt < OVERPASS_MIN_INTERVAL_MS) {
        return cached?.items || [];
    }
    lastOverpassCallAt = now;

    let filterTag = '["tourism"~"attraction|museum|viewpoint"]';
    if (category === 'food') {
        filterTag = '["amenity"~"restaurant|cafe|bar"]';
    } else if (category === 'lodging') {
        filterTag = '["tourism"="hotel"]';
    } else if (category === 'transit') {
        filterTag = '["railway"~"station|subway_entrance"]';
    } else if (category === 'convenience') {
        filterTag = '["shop"~"convenience|supermarket"]';
    } else if (category === 'toilets') {
        filterTag = '["amenity"="toilets"]';
    }

    const overpassQuery = `
        [out:json][timeout:10];
        (
            node${filterTag}(${south},${west},${north},${east});
        );
        out body ${limit};
    `;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
        const res = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            body: overpassQuery,
            signal: controller.signal,
        });
        if (!res.ok) return [];
        const data = await res.json();

        const items = (data.elements || []).map((el) => ({
            id: `poi_${el.id}`,
            name: el.tags?.['name:zh'] || el.tags?.name || el.tags?.['name:en'] || '未知名稱',
            lat: el.lat,
            lng: el.lon,
            category: category,
            tags: el.tags || {},
            openingHours: el.tags?.opening_hours || null,
        }));
        poiCache.set(cacheKey, { ts: Date.now(), items });
        return items;
    } catch (err) {
        logger.warn('Overpass POI query failed or timed out:', err);
        return [];
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 抓取維基百科 / Wikidata 景點介紹與封面圖（含本地記憶體快取）
 * @param {string} placeName
 */
export async function enrichPlaceWithWikipedia(placeName) {
    if (!placeName || isEffectivelyOffline()) return null;
    const cleanTitle = placeName.split('(')[0].split('（')[0].trim();
    if (!cleanTitle) return null;

    const cacheKey = cleanTitle.toLowerCase();
    if (wikiCache.has(cacheKey)) {
        return wikiCache.get(cacheKey);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
        // 先嘗試中文維基，失敗則嘗試英文與日文維基
        let res = await fetch(
            `https://zh.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(cleanTitle)}`,
            { signal: controller.signal }
        );
        if (!res.ok) {
            res = await fetch(
                `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(cleanTitle)}`,
                { signal: controller.signal }
            );
        }
        if (!res.ok) {
            res = await fetch(
                `https://ja.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(cleanTitle)}`,
                { signal: controller.signal }
            );
        }
        if (!res.ok) {
            wikiCache.set(cacheKey, null);
            return null;
        }

        const data = await res.json();
        const result = {
            title: data.title,
            description: data.extract || null,
            thumbnailUrl: data.thumbnail?.source || null,
            pageUrl: data.content_urls?.desktop?.page || null,
            wikidataId: data.wikibase_item || null,
        };
        wikiCache.set(cacheKey, result);
        return result;
    } catch (err) {
        logger.warn('Wikipedia enrichment failed:', err);
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 沿途補給點走廊查詢 (Along the Way)：
 * 檢核軌跡 BBox 是否超限 (>1.5°)，再篩選距離軌跡 <= radiusMeters 之補給點並計算繞道距離。
 * @param {Array<{lat: number, lng: number}>} trackPoints
 * @param {'convenience' | 'toilets' | 'sights' | 'food'} category
 * @param {number} [radiusMeters=500]
 */
export async function findCorridorPOIs(
    trackPoints = [],
    category = 'convenience',
    radiusMeters = 500
) {
    if (!Array.isArray(trackPoints) || trackPoints.length === 0) {
        return { ok: false, reason: 'empty_track', items: [] };
    }
    if (isEffectivelyOffline()) {
        return { ok: false, reason: 'offline', items: [] };
    }

    let south = Infinity;
    let north = -Infinity;
    let west = Infinity;
    let east = -Infinity;
    for (const pt of trackPoints) {
        const lat = Number(pt.lat);
        const lng = Number(pt.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
        if (lng < west) west = lng;
        if (lng > east) east = lng;
    }

    const pad = Math.min(0.02, (radiusMeters / 111000) * 1.5);
    const bbox = { south: south - pad, north: north + pad, west: west - pad, east: east + pad };
    if (
        Math.abs(bbox.north - bbox.south) > OVERPASS_MAX_BBOX_SPAN_DEG ||
        Math.abs(bbox.east - bbox.west) > OVERPASS_MAX_BBOX_SPAN_DEG
    ) {
        return { ok: false, reason: 'bbox_too_large', items: [] };
    }

    const candidates = await fetchViewportPOIs(bbox, category, 40);
    // 最多抽樣 80 個軌跡點做最短距離篩選，兼顧精準度與效能
    const stride = Math.max(1, Math.floor(trackPoints.length / 80));
    const sampled = trackPoints.filter((_, idx) => idx % stride === 0);

    const matched = [];
    for (const poi of candidates) {
        let minDistM = Infinity;
        for (const pt of sampled) {
            const d = quickHaversineMeters(
                Number(poi.lat),
                Number(poi.lng),
                Number(pt.lat),
                Number(pt.lng)
            );
            if (d < minDistM) minDistM = d;
        }
        if (minDistM <= radiusMeters) {
            matched.push({
                ...poi,
                detourMeters: Math.round(minDistM),
            });
        }
    }

    matched.sort((a, b) => a.detourMeters - b.detourMeters);
    return { ok: true, items: matched.slice(0, 15) };
}
