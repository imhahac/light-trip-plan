import React from 'react';
import { logger } from './utils/logger';
import { downloadDiagnosticDump } from './utils/diagnosticDump';
import { closeAndDeleteDB } from './services/db';
import { isChunkLoadError, recoverFromStaleChunkError } from './utils/lazyWithRetry';
import { reportClientError } from './services/telemetry/errorReporter';

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null, isRecovering: false, confirmReset: false };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    logger.error("ErrorBoundary caught an error:", error, errorInfo);
    reportClientError(error, { source: 'ErrorBoundary', componentStack: errorInfo?.componentStack || '' });
    this.setState({ errorInfo });
  }

  handleChunkRecover = async () => {
    this.setState({ isRecovering: true });
    await recoverFromStaleChunkError({ force: true });
  };

  handleReset = async () => {
    try {
      localStorage.clear();
      sessionStorage.clear();
      await closeAndDeleteDB();
    } catch (err) {
      logger.error('Failed to clean local storage/database:', err);
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (isChunkLoadError(this.state.error)) {
        return (
          <div className="min-h-screen p-8 flex items-center justify-center bg-slate-50" style={{ fontFamily: 'sans-serif' }}>
            <div className="max-w-md w-full bg-white p-6 rounded-2xl shadow-xl border border-indigo-100 text-center" style={{ boxSizing: 'border-box' }}>
              <div className="text-5xl mb-4">🔄</div>
              <h1 className="text-xl font-bold text-slate-800 mb-2" style={{ color: '#1e293b' }}>偵測到新版本已上線</h1>
              <p className="text-sm text-slate-500 mb-5 leading-relaxed" style={{ color: '#64748b' }}>
                網站剛完成更新，瀏覽器仍暫存著舊版程式片段，導致模組無法載入。點擊下方按鈕即可清除舊版快取並載入最新版（您的行程與離線票券資料會完整保留）。
              </p>
              <div className="bg-slate-50 p-3 rounded-lg mb-6 text-left max-h-28 overflow-y-auto border border-slate-100">
                <p className="text-xs font-mono text-slate-500 break-all leading-tight">
                  {this.state.error && this.state.error.toString()}
                </p>
              </div>
              <div className="flex flex-col gap-3" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <button
                  onClick={this.handleChunkRecover}
                  disabled={this.state.isRecovering}
                  className="w-full py-3 bg-indigo-600 text-white font-bold rounded-lg hover:bg-indigo-700 disabled:opacity-60 transition"
                  style={{ padding: '12px', backgroundColor: '#4f46e5', color: 'white', borderRadius: '8px', border: 'none', cursor: 'pointer' }}
                >
                  {this.state.isRecovering ? '正在清除舊版快取並重新載入...' : '🔄 清除舊版快取並載入最新版'}
                </button>
                <button
                  onClick={() => downloadDiagnosticDump()}
                  className="w-full py-2.5 bg-white border border-slate-200 text-slate-600 text-sm font-medium rounded-lg hover:bg-slate-50 transition"
                  style={{ padding: '10px', backgroundColor: 'white', color: '#475569', border: '1px solid #e2e8f0', borderRadius: '8px', cursor: 'pointer' }}
                >
                  📥 下載除錯診斷包 (Diagnostic Dump)
                </button>
              </div>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-screen p-8 flex items-center justify-center bg-slate-50" style={{ fontFamily: 'sans-serif' }}>
            <div className="max-w-md w-full bg-white p-6 rounded-2xl shadow-xl border border-red-100 text-center" style={{ boxSizing: 'border-box' }}>
                <div className="text-5xl mb-4">😵</div>
                <h1 className="text-xl font-bold text-slate-800 mb-2" style={{ color: '#1e293b' }}>畫面渲染失敗</h1>
                <p className="text-sm text-slate-500 mb-6" style={{ color: '#64748b' }}>
                    發生了無法預期的渲染錯誤。這通常是特定行程資料格式不完整導致。
                </p>
                <div className="bg-red-50 p-3 rounded-lg mb-6 text-left max-h-40 overflow-y-auto" style={{ backgroundColor: '#fef2f2', padding: '12px' }}>
                    <p className="text-xs font-mono text-red-600 break-all leading-tight">
                        {this.state.error && this.state.error.toString()}
                    </p>
                    {this.state.errorInfo && (
                        <pre className="text-[10px] text-red-400 mt-2 whitespace-pre-wrap">
                            {this.state.errorInfo.componentStack}
                        </pre>
                    )}
                </div>
                <div className="flex flex-col gap-3" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <button 
                        onClick={() => downloadDiagnosticDump()} 
                        className="w-full py-3 bg-emerald-600 text-white font-bold rounded-lg hover:bg-emerald-700 transition"
                        style={{ padding: '12px', backgroundColor: '#059669', color: 'white', borderRadius: '8px', border: 'none', cursor: 'pointer' }}
                    >
                        📥 下載除錯診斷包 (Diagnostic Dump)
                    </button>
                    <button 
                        onClick={() => window.location.reload()} 
                        className="w-full py-3 bg-indigo-600 text-white font-bold rounded-lg hover:bg-indigo-700 transition"
                        style={{ padding: '12px', backgroundColor: '#4f46e5', color: 'white', borderRadius: '8px', border: 'none', cursor: 'pointer' }}
                    >
                        重新整理網頁
                    </button>
                    {this.state.confirmReset ? (
                        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-left space-y-2">
                            <p className="text-xs font-bold text-red-700 leading-relaxed">
                                確定要徹底清除所有本地資料嗎？這將刪除 IndexedDB 資料庫、清除快取並重設設定（無法復原）。建議先下載「除錯診斷包」。
                            </p>
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={this.handleReset}
                                    className="flex-1 py-2 bg-red-600 text-white text-xs font-bold rounded-lg hover:bg-red-700 transition"
                                >
                                    確認徹底清除
                                </button>
                                <button
                                    type="button"
                                    onClick={() => this.setState({ confirmReset: false })}
                                    className="flex-1 py-2 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 transition"
                                >
                                    取消
                                </button>
                            </div>
                        </div>
                    ) : (
                        <button
                            type="button"
                            onClick={() => this.setState({ confirmReset: true })}
                            className="w-full py-3 bg-white border border-red-200 text-red-600 font-bold rounded-lg hover:bg-red-50 transition"
                            style={{ padding: '12px', backgroundColor: 'white', color: '#dc2626', border: '1px solid #fca5a5', borderRadius: '8px', cursor: 'pointer' }}
                        >
                            ⚠️ 強制清除資料並重設
                        </button>
                    )}
                </div>
            </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * M4 區段級錯誤邊界：單一模組（地圖／AI 抽屜／統計圖表）發生異常時僅降級該區段並提供重試，絕不拖垮整頁。
 */
export class SectionErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, isRecovering: false };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    logger.error(`SectionErrorBoundary(${this.props.label || 'section'}) caught:`, error, errorInfo);
    reportClientError(error, { source: `Section:${this.props.label || 'unknown'}`, componentStack: errorInfo?.componentStack || '' });
  }

  handleChunkRecover = async () => {
    this.setState({ isRecovering: true });
    await recoverFromStaleChunkError({ force: true });
  };

  handleRetry = () => {
    this.setState({ hasError: false, error: null, isRecovering: false });
  };

  render() {
    if (this.state.hasError) {
      if (isChunkLoadError(this.state.error)) {
        return (
          <div className="p-6 rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 text-center space-y-2.5">
            <div className="text-sm font-black text-indigo-900 dark:text-indigo-100">
              🔄 偵測到新版本已上線
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 max-w-md mx-auto leading-relaxed">
              瀏覽器仍暫存著舊版程式片段，導致模組無法載入。點擊下方按鈕即可清除舊版快取並載入最新版（您的行程與離線票券資料會完整保留）。
            </p>
            <button
              type="button"
              onClick={this.handleChunkRecover}
              disabled={this.state.isRecovering}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold transition"
            >
              {this.state.isRecovering ? '正在清除舊版快取並重新載入...' : '🔄 清除舊版快取並載入最新版'}
            </button>
          </div>
        );
      }

      return (
        <div className="p-6 rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 text-center space-y-2.5">
          <div className="text-sm font-black text-rose-800 dark:text-rose-200">
            {this.props.label ? `「${this.props.label}」載入異常` : '此區塊發生非預期錯誤'}
          </div>
          <p className="text-xs text-rose-700/80 dark:text-rose-300/80 break-all max-w-md mx-auto">
            {this.state.error?.message || '請點擊下方按鈕重試'}
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="px-4 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition"
          >
            重試此區塊
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
