// 防全白啟動守衛：若舊版快取 index.html 載入已過期 /assets/*.js（被 Cloudflare Pages 回傳 text/html 導致 MIME 錯誤）
// 或入口腳本未能成功掛載 React，自動解除舊 Service Worker、清除非票券快取並重載，絕不卡死全白。
// 抽離至獨立外部腳本以配合嚴格 Content-Security-Policy（無須 script-src 'unsafe-inline'）。
(function () {
  var GUARD_KEY = 'ltp_boot_recover_ts';
  var COOLDOWN_MS = 15000;
  var PRESERVED = { 'ltp-offline-pack-v1': true };
  var recovering = false;

  function clearStaleAndReload(force) {
    if (recovering) return;
    var now = Date.now();
    if (!force) {
      try {
        var last = Number(sessionStorage.getItem(GUARD_KEY) || 0);
        if (last && now - last <= COOLDOWN_MS) {
          renderFallbackCard();
          return;
        }
      } catch { /* ignore */ }
    }
    recovering = true;
    try { sessionStorage.setItem(GUARD_KEY, String(now)); } catch { /* ignore */ }

    var tasks = [];
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        tasks.push(
          navigator.serviceWorker.getRegistrations().then(function (regs) {
            return Promise.all(regs.map(function (r) { return r.unregister().catch(function () {}); }));
          }).catch(function () {})
        );
      }
    } catch { /* ignore */ }
    try {
      if (window.caches && caches.keys) {
        tasks.push(
          caches.keys().then(function (keys) {
            return Promise.all(
              keys
                .filter(function (k) { return !PRESERVED[k]; })
                .map(function (k) { return caches.delete(k).catch(function () {}); })
            );
          }).catch(function () {})
        );
      }
    } catch { /* ignore */ }

    Promise.all(tasks).finally(function () {
      try {
        var u = new URL(window.location.href);
        u.searchParams.set('_refresh', String(now));
        window.location.replace(u.toString());
      } catch {
        window.location.reload();
      }
    });
  }

  function renderFallbackCard() {
    var root = document.getElementById('root');
    if (!root || window.__LTP_APP_MOUNTED__) return;
    root.innerHTML =
      '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#f8fafc;font-family:sans-serif;box-sizing:border-box;">' +
        '<div style="max-width:420px;width:100%;background:#fff;border:1px solid #e0e7ff;border-radius:16px;padding:24px;box-shadow:0 10px 25px rgba(15,23,42,.08);text-align:center;">' +
          '<div style="font-size:40px;margin-bottom:12px;">🔄</div>' +
          '<h1 style="margin:0 0 8px;font-size:18px;color:#1e293b;">偵測到新版本更新</h1>' +
          '<p style="margin:0 0 20px;font-size:13px;line-height:1.6;color:#64748b;">瀏覽器仍暫存著舊版程式入口，導致頁面未能啟動。點擊下方按鈕即可清除舊版快取並載入最新版（您的行程與離線票券資料會完整保留）。</p>' +
          '<button id="ltp-boot-recover-btn" style="width:100%;padding:12px;border:none;border-radius:10px;background:#4f46e5;color:#fff;font-size:14px;font-weight:700;cursor:pointer;">🔄 清除舊版快取並載入最新版</button>' +
        '</div>' +
      '</div>';
    var btn = document.getElementById('ltp-boot-recover-btn');
    if (btn) {
      btn.addEventListener('click', function () {
        btn.disabled = true;
        btn.textContent = '正在清除舊版快取並重新載入...';
        recovering = false;
        clearStaleAndReload(true);
      });
    }
  }

  window.addEventListener('error', function (ev) {
    if (window.__LTP_APP_MOUNTED__) return;
    var target = ev && ev.target;
    var src = target && (target.src || target.href || '');
    if (src && src.indexOf('/assets/') !== -1) {
      clearStaleAndReload(false);
    }
  }, true);

  // 若 8 秒後 React 仍未掛載完成且 #root 為空，顯示復原按鈕避免永久白畫面
  window.setTimeout(function () {
    if (window.__LTP_APP_MOUNTED__) return;
    var root = document.getElementById('root');
    if (root && root.childElementCount === 0) {
      clearStaleAndReload(false);
    }
  }, 8000);
})();
