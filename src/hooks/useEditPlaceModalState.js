import { useState, useRef } from 'react';
import { toast } from 'sonner';
import { haversineMeters } from '@shared';
import { placeItemRepo } from '../services/db';
import { addMemberToTrip } from '../services/trips/tripMemberService';
import { sanitizeImageUrl, compressPlacePhoto } from '../utils/imageSafety';
import { getStoredApiSyncConfig, uploadMediaToR2 } from '../services/api/ingestApiService';
import { isEffectivelyOffline } from '../services/sync/offlineModeService';
import { searchPlaces, buildGeocodeQueryQueue } from '../services/places/placeSearchService';
import { searchPlacesWithGoogle, enrichPlaceWithGoogle } from '../services/map/googleMapsProxyService';
import { cleanPlaceQueryText } from '../services/map/transitousService';
import { normalizeOpeningHours, fetchOsmOpeningHours } from '../services/places/openingHoursService';
import { parseValidCoordPair, isValidCoordPair } from '../utils/geoUtils';
import { parseTimeToMinutes } from '../utils/dateHelpers';
import { insertPlaceByTime } from '../utils/placeTimeSort';
import { recalculateDayTimeline } from '../utils/placeDurationCascade';
import { filterItemsByMember, mergeFilteredDayPlaces, normalizeMembers } from '../utils/memberFilter';

/**
 * 自 DayPlanTimeline.jsx 抽離之編輯景點彈窗狀態與處理 Hook
 * 集中管理 30+ 筆表單欄位、多階段 OSM 定位、Google 按需精準定位、營業時間查詢與照片上傳
 */
export function useEditPlaceModalState({
    activeTrip,
    updateTrip,
    tripDays,
    selectedDayIndex,
    dayPlacesMap,
    setDayPlacesMap,
    activeMemberFilter,
    legStatsMap,
    undoManagerRef,
    setCascadeWarningsMap,
    searchBiasCenter,
    googleProxyEnabled,
    lang,
    t,
}) {
    const [editingPlace, setEditingPlace] = useState(null);
    const [editPlaceName, setEditPlaceName] = useState('');
    const [editPlaceTime, setEditPlaceTime] = useState('');
    const [editPlaceDurationMin, setEditPlaceDurationMin] = useState('');
    const [editCascadeFollowing, setEditCascadeFollowing] = useState(false);
    const [editOhOpen, setEditOhOpen] = useState('');
    const [editOhClose, setEditOhClose] = useState('');
    const [editOhClosedDays, setEditOhClosedDays] = useState([]);
    const [editOhIs24h, setEditOhIs24h] = useState(false);
    const [editOhRawOsm, setEditOhRawOsm] = useState('');
    const [editOhWeekdayDescriptions, setEditOhWeekdayDescriptions] = useState([]);
    const [editOhRanges, setEditOhRanges] = useState([]);
    const [editOhSource, setEditOhSource] = useState('');
    const [showOhSection, setShowOhSection] = useState(false);
    const [isFetchingOsmOh, setIsFetchingOsmOh] = useState(false);
    const [isFetchingGoogleEnrich, setIsFetchingGoogleEnrich] = useState(false);
    const [editGoogleRating, setEditGoogleRating] = useState(null);
    const [editGoogleRatingCount, setEditGoogleRatingCount] = useState(null);
    const [editGooglePlaceId, setEditGooglePlaceId] = useState('');
    const [editGoogleMapsUri, setEditGoogleMapsUri] = useState('');
    const [editGoogleEnrichedAt, setEditGoogleEnrichedAt] = useState('');
    const [editPlaceAddress, setEditPlaceAddress] = useState('');
    const [editPlaceLat, setEditPlaceLat] = useState('');
    const [editPlaceLng, setEditPlaceLng] = useState('');
    const [isGeocodingEditPlace, setIsGeocodingEditPlace] = useState(false);
    const [isGoogleGeocodingEditPlace, setIsGoogleGeocodingEditPlace] = useState(false);
    const [editGeocodeCandidates, setEditGeocodeCandidates] = useState([]);
    const [editGeocodeQueryUsed, setEditGeocodeQueryUsed] = useState('');
    const [editGeocodeTarget, setEditGeocodeTarget] = useState('destination');
    const [editPlaceDayIndex, setEditPlaceDayIndex] = useState(0);
    const [editPlaceRating, setEditPlaceRating] = useState(0);
    const [editPlacePhotoUrl, setEditPlacePhotoUrl] = useState('');
    const [editPlaceMembers, setEditPlaceMembers] = useState([]);
    const [editLinkedReservationIds, setEditLinkedReservationIds] = useState([]);
    const [editLinkedMediaIds, setEditLinkedMediaIds] = useState([]);
    const geocodeSeqRef = useRef(0);
    const modalSessionRef = useRef(0);

    const handleOpenEditPlace = (place) => {
        modalSessionRef.current += 1;
        setEditingPlace(place);
        setEditPlaceName(place.name || '');
        setEditPlaceTime(place.time || '');
        setEditPlaceDurationMin(place.durationMin ? String(place.durationMin) : '');
        setEditCascadeFollowing(false);
        const normOh = normalizeOpeningHours(place.openingHours);
        setEditOhOpen(normOh?.open || '');
        setEditOhClose(normOh?.close || '');
        setEditOhClosedDays(normOh?.closedDays || []);
        setEditOhIs24h(Boolean(normOh?.is24h));
        setEditOhRawOsm(normOh?.rawOsm || '');
        setEditOhWeekdayDescriptions(Array.isArray(normOh?.weekdayDescriptions) ? normOh.weekdayDescriptions : []);
        setEditOhRanges(Array.isArray(normOh?.ranges) ? normOh.ranges : []);
        setEditOhSource(normOh?.source || '');
        setEditGoogleRating(
            place.googleRating != null && place.googleRating !== '' && Number.isFinite(Number(place.googleRating))
                ? Number(place.googleRating)
                : null
        );
        setEditGoogleRatingCount(
            place.googleRatingCount != null && place.googleRatingCount !== '' && Number.isFinite(Number(place.googleRatingCount))
                ? Number(place.googleRatingCount)
                : null
        );
        setEditGooglePlaceId(place.googlePlaceId || '');
        setEditGoogleMapsUri(place.googleMapsUri || '');
        setEditGoogleEnrichedAt(place.googleEnrichedAt || '');
        setShowOhSection(Boolean(normOh && (normOh.open || normOh.close || normOh.closedDays.length > 0 || normOh.is24h || normOh.rawOsm)));
        setEditPlaceAddress(place.address || '');
        const hasLat = place.lat !== '' && place.lat !== null && place.lat !== undefined && Number.isFinite(Number(place.lat));
        const hasLng = place.lng !== '' && place.lng !== null && place.lng !== undefined && Number.isFinite(Number(place.lng));
        setEditPlaceLat(hasLat && !(Number(place.lat) === 0 && Number(place.lng) === 0) ? String(place.lat) : '');
        setEditPlaceLng(hasLng && !(Number(place.lat) === 0 && Number(place.lng) === 0) ? String(place.lng) : '');
        setEditPlaceDayIndex(place.dayIndex ?? selectedDayIndex);
        setEditPlaceRating(Number(place.rating) || 0);
        setEditPlacePhotoUrl(place.customPhotoUrl || '');
        setEditPlaceMembers(normalizeMembers(place.members));
        setEditLinkedReservationIds(Array.isArray(place.linkedReservationIds) ? place.linkedReservationIds.map(String) : []);
        setEditLinkedMediaIds(Array.isArray(place.linkedMediaIds) ? place.linkedMediaIds.map(String) : []);
        geocodeSeqRef.current += 1;
        setEditGeocodeCandidates([]);
        setEditGeocodeQueryUsed('');
        setEditGeocodeTarget('destination');
        setIsGeocodingEditPlace(false);
        setIsGoogleGeocodingEditPlace(false);
    };

    const handleCloseEditPlace = () => {
        modalSessionRef.current += 1;
        geocodeSeqRef.current += 1;
        setEditGeocodeCandidates([]);
        setEditGeocodeQueryUsed('');
        setEditingPlace(null);
    };

    const handleRegeocodeEditPlace = async (overrideTarget = null) => {
        const target = (overrideTarget === 'origin' || overrideTarget === 'destination')
            ? overrideTarget
            : editGeocodeTarget;
        if (overrideTarget === 'origin' || overrideTarget === 'destination') {
            setEditGeocodeTarget(overrideTarget);
        }
        if (isEffectivelyOffline()) {
            toast.info('目前為離線模式，無法執行線上定位搜尋');
            return;
        }
        const queue = buildGeocodeQueryQueue({
            name: editPlaceName || editingPlace?.name || '',
            address: editPlaceAddress || '',
            targetEndpoint: target,
        });
        if (queue.length === 0) {
            toast.info('請先輸入景點名稱或地址再執行自動定位');
            return;
        }
        const seq = ++geocodeSeqRef.current;
        setIsGeocodingEditPlace(true);
        setEditGeocodeCandidates([]);
        setEditGeocodeQueryUsed('');
        try {
            const biasOpts = searchBiasCenter
                ? { biasLat: searchBiasCenter.lat, biasLng: searchBiasCenter.lng }
                : undefined;
            let matched = [];
            let matchedQuery = '';
            for (const q of queue.slice(0, 3)) {
                const results = await searchPlaces(q, biasOpts);
                if (seq !== geocodeSeqRef.current) return;
                const validHits = Array.isArray(results)
                    ? results.filter((r) => isValidCoordPair(r?.lat, r?.lng))
                    : [];
                if (validHits.length > 0) {
                    matched = validHits.slice(0, 5).map((r) => ({ ...r, source: r.source || 'osm' }));
                    matchedQuery = q;
                    break;
                }
            }
            if (seq !== geocodeSeqRef.current) return;
            if (matched.length === 0) {
                setEditGeocodeQueryUsed(queue[0]);
                toast.info(
                    googleProxyEnabled
                        ? '免費地圖查無符合座標，可嘗試「Google 精準定位」或手動輸入經緯度'
                        : '找不到符合的座標，請嘗試更精確的地標名稱或手動輸入經緯度'
                );
                return;
            }
            setEditGeocodeCandidates(matched);
            setEditGeocodeQueryUsed(matchedQuery);
        } catch (err) {
            if (seq !== geocodeSeqRef.current) return;
            toast.error(`定位搜尋失敗：${err?.message || '請稍後再試'}`);
        } finally {
            if (seq === geocodeSeqRef.current) {
                setIsGeocodingEditPlace(false);
            }
        }
    };

    const handleGoogleGeocodeEditPlace = async (overrideTarget = null) => {
        const target = (overrideTarget === 'origin' || overrideTarget === 'destination')
            ? overrideTarget
            : editGeocodeTarget;
        if (isEffectivelyOffline()) {
            toast.info('目前為離線模式，無法呼叫 Google 精準定位');
            return;
        }
        const queue = buildGeocodeQueryQueue({
            name: editPlaceName || editingPlace?.name || '',
            address: editPlaceAddress || '',
            targetEndpoint: target,
        });
        const q = queue[0];
        if (!q || isGoogleGeocodingEditPlace) return;
        const seq = ++geocodeSeqRef.current;
        setIsGoogleGeocodingEditPlace(true);
        try {
            const res = await searchPlacesWithGoogle({
                query: q,
                biasLat: searchBiasCenter?.lat ?? null,
                biasLng: searchBiasCenter?.lng ?? null,
                lang: 'zh-TW',
                maxResultCount: 5,
            });
            if (seq !== geocodeSeqRef.current) return;
            const hits = (Array.isArray(res?.places) ? res.places : [])
                .filter((p) => isValidCoordPair(p?.lat, p?.lng))
                .slice(0, 5)
                .map((p) => ({
                    id: p.googlePlaceId || `${p.lat}_${p.lng}`,
                    name: p.name || q,
                    cleanAddress: p.address || '',
                    address: p.address || '',
                    lat: Number(p.lat),
                    lng: Number(p.lng),
                    googlePlaceId: p.googlePlaceId || '',
                    googleMapsUri: p.googleMapsUri || '',
                    categoryIcon: '📍',
                    source: 'google',
                }));
            if (hits.length === 0) {
                toast.info('Google 地圖查無符合地點，請嘗試更精確的關鍵字');
                return;
            }
            setEditGeocodeCandidates(hits);
            setEditGeocodeQueryUsed(q);
        } catch (err) {
            if (seq !== geocodeSeqRef.current) return;
            toast.error(`Google 精準定位失敗：${err?.message || '請稍後再試'}`);
        } finally {
            if (seq === geocodeSeqRef.current) {
                setIsGoogleGeocodingEditPlace(false);
            }
        }
    };

    const handleApplyGeocodeCandidate = (cand) => {
        if (!cand || !isValidCoordPair(cand.lat, cand.lng)) return;
        setEditPlaceLat(String(Number(cand.lat).toFixed(6)));
        setEditPlaceLng(String(Number(cand.lng).toFixed(6)));
        if (!editPlaceAddress.trim() && (cand.cleanAddress || cand.address)) {
            setEditPlaceAddress(cand.cleanAddress || cand.address);
        }
        if (cand.source === 'google' && cand.googlePlaceId) {
            setEditGooglePlaceId(cand.googlePlaceId);
            setEditGoogleMapsUri(cand.googleMapsUri || '');
        } else {
            // 套用非 Google 來源（OSM）候選時清除舊 Google 識別碼與評分，杜絕導航與評價指向舊地點
            setEditGooglePlaceId('');
            setEditGoogleMapsUri('');
            setEditGoogleRating(null);
            setEditGoogleRatingCount(null);
            setEditGoogleEnrichedAt('');
        }
        setEditGeocodeCandidates([]);
        toast.success(`已套用座標：${cand.name} (${Number(cand.lat).toFixed(4)}, ${Number(cand.lng).toFixed(4)})`);
    };

    const handleUploadCustomPhoto = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const apiCfg = getStoredApiSyncConfig();
            if (apiCfg.endpointUrl && apiCfg.apiToken) {
                try {
                    const r2Res = await uploadMediaToR2({
                        endpointUrl: apiCfg.endpointUrl,
                        apiToken: apiCfg.apiToken,
                        channel: apiCfg.channel,
                        file,
                    });
                    if (r2Res?.signedUrl) {
                        setEditPlacePhotoUrl(r2Res.signedUrl);
                        toast.success('☁️ 已上傳高畫質照片至 Cloudflare R2');
                        return;
                    }
                } catch {
                    // R2 未綁定或離線時無縫回退本地壓縮 Base64
                }
            }
            const compressed = await compressPlacePhoto(file, 480, 0.75);
            setEditPlacePhotoUrl(compressed);
            toast.success('已壓縮並套用自訂景點照片');
        } catch (err) {
            toast.error(`圖片處理失敗：${err.message}`);
        } finally {
            e.target.value = '';
        }
    };

    const handleLookupOsmHours = async () => {
        if (!editingPlace || isFetchingOsmOh) return;
        const parsedCoords = parseValidCoordPair(editPlaceLat, editPlaceLng) || parseValidCoordPair(editingPlace.lat, editingPlace.lng);
        if (!parsedCoords) {
            toast.info('此景點尚無座標，請手動填寫營業時間');
            return;
        }
        const session = modalSessionRef.current;
        setIsFetchingOsmOh(true);
        try {
            const found = await fetchOsmOpeningHours(parsedCoords.lat, parsedCoords.lng, editPlaceName || editingPlace.name);
            if (session !== modalSessionRef.current) return;
            if (!found) {
                toast.info('OSM 暫無此地點營業時間資料，請直接手動填寫');
                return;
            }
            setEditOhOpen(found.open || '');
            setEditOhClose(found.close || '');
            setEditOhClosedDays(found.closedDays || []);
            setEditOhIs24h(Boolean(found.is24h));
            setEditOhRawOsm(found.rawOsm || '');
            setEditOhWeekdayDescriptions([]);
            setEditOhRanges([]);
            setEditOhSource('osm');
            setShowOhSection(true);
            toast.success(found.is24h ? '已帶入 OSM 24 小時營業資訊' : `已帶入 OSM 營業時間${found.open && found.close ? ` (${found.open}–${found.close})` : ''}`);
        } finally {
            if (session === modalSessionRef.current) {
                setIsFetchingOsmOh(false);
            }
        }
    };

    const handleLookupGoogleEnrich = async () => {
        if (!editingPlace || isFetchingGoogleEnrich) return;
        const session = modalSessionRef.current;
        setIsFetchingGoogleEnrich(true);
        try {
            const parsedEditCoords = parseValidCoordPair(editPlaceLat, editPlaceLng) || parseValidCoordPair(editingPlace.lat, editingPlace.lng);
            const res = await enrichPlaceWithGoogle({
                googlePlaceId: editGooglePlaceId || editingPlace.googlePlaceId || '',
                name: cleanPlaceQueryText(editPlaceName || editingPlace.name) || editPlaceName || editingPlace.name,
                ...(parsedEditCoords ? { lat: parsedEditCoords.lat, lng: parsedEditCoords.lng } : {}),
                address: cleanPlaceQueryText(editPlaceAddress || editingPlace.address || '') || editPlaceAddress || editingPlace.address || '',
                lang,
            });
            if (session !== modalSessionRef.current) return;
            if (!res.found || !res.enriched) {
                toast.info(t('mapsProxy.googleEnrichNotFound'));
                return;
            }
            const en = res.enriched;
            if (en.openingHours) {
                setEditOhOpen(en.openingHours.open || '');
                setEditOhClose(en.openingHours.close || '');
                setEditOhClosedDays(en.openingHours.closedDays || []);
                setEditOhIs24h(Boolean(en.openingHours.is24h));
                setEditOhWeekdayDescriptions(Array.isArray(en.openingHours.weekdayDescriptions) ? en.openingHours.weekdayDescriptions : []);
                setEditOhRanges(Array.isArray(en.openingHours.ranges) ? en.openingHours.ranges : []);
                setEditOhSource('google');
                setShowOhSection(true);
            }
            if (Number.isFinite(en.googleRating)) setEditGoogleRating(en.googleRating);
            if (Number.isFinite(en.googleRatingCount)) setEditGoogleRatingCount(en.googleRatingCount);
            if (en.googlePlaceId) setEditGooglePlaceId(en.googlePlaceId);
            if (en.googleMapsUri) setEditGoogleMapsUri(en.googleMapsUri);
            if (en.googleEnrichedAt) setEditGoogleEnrichedAt(en.googleEnrichedAt);
            if (!editPlaceAddress.trim() && en.formattedAddress) {
                setEditPlaceAddress(en.formattedAddress);
            }
            toast.success(
                en.googleRating
                    ? t('mapsProxy.googleEnrichSuccessWithRating', { rating: en.googleRating.toFixed(1) })
                    : t('mapsProxy.googleEnrichSuccess')
            );
        } catch (err) {
            if (session !== modalSessionRef.current) return;
            toast.error(err.message || t('mapsProxy.googleEnrichFailed'));
        } finally {
            if (session === modalSessionRef.current) {
                setIsFetchingGoogleEnrich(false);
            }
        }
    };

    const handleSaveEditPlace = async (e) => {
        e.preventDefault();
        if (!editingPlace || !editPlaceName.trim()) return;

        const safePhoto = editPlacePhotoUrl.trim() ? sanitizeImageUrl(editPlacePhotoUrl) : '';
        if (editPlacePhotoUrl.trim() && !safePhoto) {
            toast.error('圖片網址僅支援 https:// 或壓縮圖片格式');
            return;
        }

        const originDayIndex = editingPlace.dayIndex ?? selectedDayIndex;
        const targetDayIndex = Number(editPlaceDayIndex);
        const isDayChanged = targetDayIndex !== originDayIndex;
        const trimmedTime = editPlaceTime.trim();
        const isTimeChanged = trimmedTime !== String(editingPlace.time || '').trim();
        const parsedDuration = editPlaceDurationMin !== '' && Number.isFinite(Number(editPlaceDurationMin)) && Number(editPlaceDurationMin) > 0
            ? Math.min(1440, Math.round(Number(editPlaceDurationMin)))
            : null;

        const hasOpeningHours = Boolean(editOhIs24h || editOhOpen.trim() || editOhClose.trim() || editOhClosedDays.length > 0 || editOhRawOsm.trim() || editOhWeekdayDescriptions.length > 0);
        const preserveRanges = !editOhIs24h && editOhRanges.length > 1
            && editOhRanges[0]?.open === editOhOpen.trim()
            && editOhRanges[editOhRanges.length - 1]?.close === editOhClose.trim();
        const openingHoursObj = hasOpeningHours
            ? {
                open: editOhIs24h ? '00:00' : editOhOpen.trim(),
                close: editOhIs24h ? '23:59' : editOhClose.trim(),
                ...(preserveRanges ? { ranges: editOhRanges } : {}),
                closedDays: editOhIs24h ? [] : [...editOhClosedDays].sort((a, b) => a - b),
                is24h: Boolean(editOhIs24h),
                ...(editOhRawOsm.trim() ? { rawOsm: editOhRawOsm.trim() } : {}),
                ...(editOhWeekdayDescriptions.length > 0 ? { weekdayDescriptions: editOhWeekdayDescriptions } : {}),
                ...(editOhSource ? { source: editOhSource } : {}),
            }
            : null;

        const targetPlaces = dayPlacesMap[targetDayIndex] || [];
        const normalizedPlaceMembers = normalizeMembers(editPlaceMembers);
        if (activeTrip?.id && typeof updateTrip === 'function' && normalizedPlaceMembers.length > 0) {
            const existingSet = new Set(normalizeMembers(activeTrip.members).map((m) => m.toLowerCase()));
            const newcomers = normalizedPlaceMembers.filter((m) => !existingSet.has(m.toLowerCase()));
            if (newcomers.length > 0) {
                const next = addMemberToTrip(activeTrip, newcomers);
                updateTrip({ ...activeTrip, ...next }, { silent: true });
            }
        }
        const parsedLat = editPlaceLat.trim() === '' ? null : Number(editPlaceLat);
        const parsedLng = editPlaceLng.trim() === '' ? null : Number(editPlaceLng);
        const validCoords = parsedLat !== null && parsedLng !== null
            && Number.isFinite(parsedLat) && Number.isFinite(parsedLng)
            && Math.abs(parsedLat) <= 90 && Math.abs(parsedLng) <= 180
            && !(parsedLat === 0 && parsedLng === 0);
        if ((editPlaceLat.trim() !== '' || editPlaceLng.trim() !== '') && !validCoords) {
            toast.error('請輸入有效的經緯度（緯度 -90~90、經度 -180~180，不可皆為 0）');
            return;
        }
        const prevCoords = parseValidCoordPair(editingPlace.lat, editingPlace.lng);
        const coordsMovedFar = Boolean(
            prevCoords && validCoords
            && haversineMeters(prevCoords.lat, prevCoords.lng, parsedLat, parsedLng) > 50
            && editGooglePlaceId === (editingPlace.googlePlaceId || '')
        );
        const finalGooglePlaceId = coordsMovedFar ? null : (editGooglePlaceId || null);
        const finalGoogleMapsUri = coordsMovedFar ? null : (editGoogleMapsUri || null);
        const nextDayDate = isDayChanged ? (tripDays[targetDayIndex]?.date || '') : undefined;
        const updated = {
            ...editingPlace,
            name: editPlaceName.trim(),
            time: trimmedTime,
            durationMin: parsedDuration,
            openingHours: openingHoursObj,
            address: editPlaceAddress.trim(),
            lat: validCoords ? parsedLat : null,
            lng: validCoords ? parsedLng : null,
            rating: Number(editPlaceRating) || 0,
            linkedReservationIds: editLinkedReservationIds,
            linkedMediaIds: editLinkedMediaIds,
            googlePlaceId: finalGooglePlaceId,
            googleMapsUri: finalGoogleMapsUri,
            googleRating: coordsMovedFar ? null : (Number.isFinite(editGoogleRating) ? editGoogleRating : null),
            googleRatingCount: coordsMovedFar ? null : (Number.isFinite(editGoogleRatingCount) ? editGoogleRatingCount : null),
            googleEnrichedAt: coordsMovedFar ? null : (editGoogleEnrichedAt || null),
            customPhotoUrl: safePhoto || null,
            members: normalizedPlaceMembers,
            dayIndex: targetDayIndex,
            ...(isDayChanged && nextDayDate ? { sourceDate: nextDayDate } : {}),
            ...(isDayChanged && nextDayDate && editingPlace.date !== undefined ? { date: nextDayDate } : {}),
            orderIndex: isDayChanged ? targetPlaces.length : (editingPlace.orderIndex || 0),
        };

        if (!isDayChanged && editCascadeFollowing) {
            const beforeSnapshot = targetPlaces.map((p) => ({ ...p }));
            const replacedFull = targetPlaces.map((p) => (p.id === updated.id ? updated : p));
            const visibleList = filterItemsByMember(replacedFull, activeMemberFilter);
            const editIdx = visibleList.findIndex((p) => p.id === updated.id);
            const cascadeRes = recalculateDayTimeline(visibleList, legStatsMap, {
                startIndex: editIdx >= 0 ? editIdx : 0,
            });
            const afterSnapshot = mergeFilteredDayPlaces(replacedFull, cascadeRes.places, activeMemberFilter);
            await undoManagerRef.current.push({
                label: '修改景點並順延時間軸',
                execute: async () => {
                    await placeItemRepo.saveBatch(afterSnapshot);
                    setDayPlacesMap((prev) => ({ ...prev, [originDayIndex]: afterSnapshot }));
                },
                undo: async () => {
                    await placeItemRepo.saveBatch(beforeSnapshot);
                    setDayPlacesMap((prev) => ({ ...prev, [originDayIndex]: beforeSnapshot }));
                },
            }, true);
            const warnMap = {};
            cascadeRes.warnings.forEach((w) => { warnMap[w.placeId] = w; });
            setCascadeWarningsMap(warnMap);
            setEditingPlace(null);
            toast.success(
                cascadeRes.warnings.length > 0
                    ? `已更新並順延後續站點（另有 ${cascadeRes.warnings.length} 處鎖定/跨日提醒，可 Ctrl+Z 復原）`
                    : `已更新「${updated.name}」並順延後續未鎖定站點（可 Ctrl+Z 復原）`
            );
            return;
        }

        const shouldAutoPosition = (isDayChanged && parseTimeToMinutes(trimmedTime) !== null)
            || (!isDayChanged && isTimeChanged && parseTimeToMinutes(trimmedTime) !== null);

        if (isDayChanged) {
            const updatedTarget = shouldAutoPosition
                ? insertPlaceByTime(targetPlaces, updated)
                : [...targetPlaces.filter((p) => p.id !== updated.id), updated].map((p, idx) => ({ ...p, orderIndex: idx }));
            await placeItemRepo.saveBatch(updatedTarget);
            setDayPlacesMap((prev) => ({
                ...prev,
                [originDayIndex]: (prev[originDayIndex] || []).filter((p) => p.id !== updated.id),
                [targetDayIndex]: updatedTarget,
            }));
        } else if (shouldAutoPosition) {
            const reordered = insertPlaceByTime(targetPlaces, updated);
            await placeItemRepo.saveBatch(reordered);
            setDayPlacesMap((prev) => ({
                ...prev,
                [originDayIndex]: reordered,
            }));
        } else {
            await placeItemRepo.save(updated);
            setDayPlacesMap((prev) => ({
                ...prev,
                [originDayIndex]: (prev[originDayIndex] || []).map((p) => (p.id === updated.id ? updated : p)),
            }));
        }

        setEditingPlace(null);
        if (isDayChanged) {
            const targetDayInfo = tripDays[targetDayIndex];
            const dayLabel = targetDayInfo ? `Day ${targetDayInfo.dayIndex} (${targetDayInfo.date})` : `Day ${targetDayIndex + 1}`;
            toast.success(`已將「${updated.name}」移至 ${dayLabel}`);
        } else if (shouldAutoPosition) {
            toast.success(`已更新景點並依時間排入順序：${updated.name}`);
        } else {
            toast.success(`已更新景點：${updated.name}`);
        }
    };

    return {
        editingPlace,
        editPlaceName, setEditPlaceName,
        editPlaceTime, setEditPlaceTime,
        editPlaceDurationMin, setEditPlaceDurationMin,
        editCascadeFollowing, setEditCascadeFollowing,
        editOhOpen, setEditOhOpen,
        editOhClose, setEditOhClose,
        editOhClosedDays, setEditOhClosedDays,
        editOhIs24h, setEditOhIs24h,
        editOhRawOsm,
        showOhSection, setShowOhSection,
        isFetchingOsmOh,
        isFetchingGoogleEnrich,
        editGoogleRating,
        editGoogleRatingCount,
        editGoogleEnrichedAt,
        editPlaceAddress, setEditPlaceAddress,
        editPlaceLat, setEditPlaceLat,
        editPlaceLng, setEditPlaceLng,
        isGeocodingEditPlace,
        isGoogleGeocodingEditPlace,
        editGeocodeCandidates,
        editGeocodeQueryUsed,
        editGeocodeTarget,
        editPlaceDayIndex, setEditPlaceDayIndex,
        editPlaceRating, setEditPlaceRating,
        editPlacePhotoUrl, setEditPlacePhotoUrl,
        editPlaceMembers, setEditPlaceMembers,
        editLinkedReservationIds, setEditLinkedReservationIds,
        editLinkedMediaIds, setEditLinkedMediaIds,
        handleOpenEditPlace,
        handleCloseEditPlace,
        handleRegeocodeEditPlace,
        handleGoogleGeocodeEditPlace,
        handleApplyGeocodeCandidate,
        handleUploadCustomPhoto,
        handleLookupOsmHours,
        handleLookupGoogleEnrich,
        handleSaveEditPlace,
    };
}
