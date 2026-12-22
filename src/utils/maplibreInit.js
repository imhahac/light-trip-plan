/**
 * maplibreInit.js
 * 統一初始化 MapLibre GL v6 WebWorker URL（解決 Vite 生產建置後找不到 maplibre-gl-worker.mjs 的問題）。
 */
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

if (typeof maplibregl.setWorkerUrl === 'function' && maplibreWorkerUrl) {
    maplibregl.setWorkerUrl(maplibreWorkerUrl);
}

export { maplibregl };
export default maplibregl;
