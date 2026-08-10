"use client";

import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import {
  type ChangeEvent,
  type TouchEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChromaTracker } from "./lib/audio";
import { listScores, removeScore, saveScore } from "./lib/db";
import { OnlineScoreFollower, quantizeFeature } from "./lib/follower";
import type {
  FeatureLayout,
  ListeningMode,
  PageTransition,
  StoredScore,
  TrainingProfile,
} from "./lib/types";

type ReaderMode = "read" | "teach" | "perform";
type SessionState =
  | "idle"
  | "teaching"
  | "listening"
  | "automatic"
  | "manual"
  | "paused"
  | "error";

type NavigatorWithStandalone = Navigator & { standalone?: boolean };

function publicAssetUrl(filename: string): string {
  return new URL(filename, document.baseURI).toString();
}

export function OpenScoreTurnPWA() {
  const [scores, setScores] = useState<StoredScore[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [importing, setImporting] = useState(false);
  const [readerMode, setReaderMode] = useState<ReaderMode>("read");
  const [sessionState, setSessionState] = useState<SessionState>("idle");
  const [pageIndex, setPageIndex] = useState(0);
  const [featureCount, setFeatureCount] = useState(0);
  const [confidence, setConfidence] = useState(0);
  const [listeningMode, setListeningMode] = useState<ListeningMode>("solo");
  const [message, setMessage] = useState<string | null>(null);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const trackerRef = useRef<ChromaTracker | null>(null);
  const followerRef = useRef<OnlineScoreFollower | null>(null);
  const trainingFramesRef = useRef<number[][]>([]);
  const transitionsRef = useRef<PageTransition[]>([]);
  const manualGraceFramesRef = useRef(0);
  const pageRef = useRef(0);
  const touchStartXRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  const selectedScore = useMemo(
    () => scores.find((score) => score.id === selectedId) ?? null,
    [scores, selectedId],
  );

  const refreshLibrary = useCallback(async () => {
    try {
      setScores(await listScores());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法读取本地乐谱库。 ");
    } finally {
      setLoadingLibrary(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshLibrary();
      setIsStandalone(
        window.matchMedia("(display-mode: standalone)").matches ||
          Boolean((navigator as NavigatorWithStandalone).standalone),
      );
    }, 0);
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register(publicAssetUrl("sw.js"));
    }
    return () => window.clearTimeout(timer);
  }, [refreshLibrary]);

  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) void wakeLockRef.current.release();
    wakeLockRef.current = null;
  }, []);

  const stopAudio = useCallback(() => {
    trackerRef.current?.stop();
    trackerRef.current = null;
    releaseWakeLock();
  }, [releaseWakeLock]);

  useEffect(() => () => stopAudio(), [stopAudio]);

  const requestWakeLock = useCallback(async () => {
    try {
      if ("wakeLock" in navigator) {
        wakeLockRef.current = await navigator.wakeLock.request("screen");
      }
    } catch {
      wakeLockRef.current = null;
    }
  }, []);

  const goToPage = useCallback(
    (target: number) => {
      if (!selectedScore) return;
      const next = Math.min(Math.max(target, 0), selectedScore.pageCount - 1);
      pageRef.current = next;
      setPageIndex(next);
    },
    [selectedScore],
  );

  const manualTurn = useCallback(
    (direction: -1 | 1) => {
      if (!selectedScore) return;
      const fromPage = pageRef.current;
      const toPage = Math.min(
        Math.max(fromPage + direction, 0),
        selectedScore.pageCount - 1,
      );
      if (toPage === fromPage) return;

      if (readerMode === "teach" && sessionState === "teaching") {
        transitionsRef.current.push({
          frameIndex: Math.max(0, trainingFramesRef.current.length - 1),
          fromPage,
          toPage,
        });
      }

      if (
        readerMode === "perform" &&
        ["listening", "automatic", "manual"].includes(sessionState)
      ) {
        followerRef.current?.correctToPage(toPage);
        manualGraceFramesRef.current = 24;
        setSessionState("manual");
      }
      goToPage(toPage);
    },
    [goToPage, readerMode, selectedScore, sessionState],
  );

  useEffect(() => {
    if (!selectedScore) return;
    const handleKey = (event: KeyboardEvent) => {
      if (["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key)) {
        event.preventDefault();
        manualTurn(-1);
      }
      if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(event.key)) {
        event.preventDefault();
        manualTurn(1);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [manualTurn, selectedScore]);

  const loadPdfPageCount = async (pdfData: ArrayBuffer): Promise<number> => {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = publicAssetUrl("pdf.worker.min.mjs");
    const task = pdfjs.getDocument({ data: new Uint8Array(pdfData.slice(0)) });
    const document = await task.promise;
    const count = document.numPages;
    await task.destroy();
    return count;
  };

  const importPdf = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setMessage("请选择 PDF 乐谱文件。 ");
      return;
    }
    if (file.size > 80 * 1024 * 1024) {
      setMessage("当前测试版单份 PDF 上限为 80 MB。 ");
      return;
    }

    setImporting(true);
    setMessage(null);
    try {
      const pdfData = await file.arrayBuffer();
      const pageCount = await loadPdfPageCount(pdfData);
      const score: StoredScore = {
        id: crypto.randomUUID(),
        title: file.name.replace(/\.pdf$/i, ""),
        createdAt: new Date().toISOString(),
        pageCount,
        pdfData,
      };
      await saveScore(score);
      if (navigator.storage?.persist) void navigator.storage.persist();
      await refreshLibrary();
      openScore(score.id);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "PDF 导入失败。 ");
    } finally {
      setImporting(false);
    }
  };

  const openScore = (id: string) => {
    const openingScore = scores.find((score) => score.id === id);
    stopAudio();
    setSelectedId(id);
    setListeningMode(openingScore?.profile?.listeningMode ?? "solo");
    setReaderMode("read");
    setSessionState("idle");
    setFeatureCount(0);
    setConfidence(0);
    pageRef.current = 0;
    setPageIndex(0);
  };

  const closeScore = () => {
    stopAudio();
    setSelectedId(null);
    setSessionState("idle");
    setReaderMode("read");
  };

  const changeMode = (mode: ReaderMode) => {
    stopAudio();
    setReaderMode(mode);
    setSessionState("idle");
    setFeatureCount(0);
    setConfidence(0);
    if (mode === "perform" && selectedScore?.profile) {
      setListeningMode(selectedScore.profile.listeningMode ?? "solo");
    }
    pageRef.current = 0;
    setPageIndex(0);
  };

  const startTeaching = async () => {
    if (!selectedScore) return;
    setMessage(null);
    trainingFramesRef.current = [];
    transitionsRef.current = [];
    setFeatureCount(0);
    goToPage(0);

    const tracker = new ChromaTracker(listeningMode, "multiband-chroma-v2");
    trackerRef.current = tracker;
    try {
      await tracker.start((feature) => {
        trainingFramesRef.current.push(quantizeFeature(feature));
        if (trainingFramesRef.current.length % 10 === 0) {
          setFeatureCount(trainingFramesRef.current.length);
        }
      });
      setSessionState("teaching");
      await requestWakeLock();
    } catch (error) {
      tracker.stop();
      trackerRef.current = null;
      setSessionState("error");
      setMessage(error instanceof Error ? error.message : "无法开始监听。 ");
    }
  };

  const finishTeaching = async () => {
    if (!selectedScore || !trackerRef.current) return;
    const sampleRate = trackerRef.current.sampleRate;
    stopAudio();

    if (trainingFramesRef.current.length < 80 || transitionsRef.current.length === 0) {
      setSessionState("idle");
      setMessage("教学数据不足：请演奏至少几秒，并实际完成一次翻页。 ");
      return;
    }

    const profile: TrainingProfile = {
      version: 2,
      createdAt: new Date().toISOString(),
      sampleRate,
      intervalMs: 50,
      frames: trainingFramesRef.current,
      transitions: transitionsRef.current,
      listeningMode,
      featureLayout: "multiband-chroma-v2",
    };
    const updated = { ...selectedScore, profile };
    try {
      await saveScore(updated);
      setScores((current) => current.map((score) => (score.id === updated.id ? updated : score)));
      setSessionState("idle");
      setReaderMode("perform");
      goToPage(0);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法保存教学数据。 ");
      setSessionState("error");
    }
  };

  const startPerformance = async (resetFollower: boolean) => {
    if (!selectedScore?.profile) return;
    const profileMode = selectedScore.profile.listeningMode ?? "solo";
    const featureLayout: FeatureLayout =
      selectedScore.profile.featureLayout ?? "classic-chroma-v1";
    setMessage(null);
    setListeningMode(profileMode);
    if (resetFollower || !followerRef.current) {
      followerRef.current = new OnlineScoreFollower(selectedScore.profile);
      followerRef.current.reset();
      goToPage(0);
    }
    if (!followerRef.current.isUsable) {
      setMessage("这份教学数据不足，请重新教学。 ");
      setSessionState("error");
      return;
    }

    const tracker = new ChromaTracker(profileMode, featureLayout);
    trackerRef.current = tracker;
    manualGraceFramesRef.current = 0;
    try {
      await tracker.start((feature) => {
        const update = followerRef.current?.process(feature);
        if (!update) return;
        setConfidence(update.confidence);

        if (manualGraceFramesRef.current > 0) {
          manualGraceFramesRef.current -= 1;
          return;
        }
        const transition = update.transitions.at(-1);
        if (transition) goToPage(transition.toPage);
        setSessionState(update.confidence >= 0.08 ? "automatic" : "listening");
      });
      setSessionState("listening");
      await requestWakeLock();
    } catch (error) {
      tracker.stop();
      trackerRef.current = null;
      setSessionState("error");
      setMessage(error instanceof Error ? error.message : "无法开始跟谱。 ");
    }
  };

  const pausePerformance = () => {
    stopAudio();
    setSessionState("paused");
  };

  const deleteScore = async (score: StoredScore) => {
    if (!window.confirm(`确定删除《${score.title}》及其本地教学数据吗？`)) return;
    try {
      await removeScore(score.id);
      await refreshLibrary();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法删除乐谱。 ");
    }
  };

  const handleTouchStart = (event: TouchEvent<HTMLElement>) => {
    touchStartXRef.current = event.changedTouches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (event: TouchEvent<HTMLElement>) => {
    if (touchStartXRef.current === null) return;
    const delta = event.changedTouches[0].clientX - touchStartXRef.current;
    touchStartXRef.current = null;
    if (Math.abs(delta) < 55) return;
    manualTurn(delta < 0 ? 1 : -1);
  };

  if (!selectedScore) {
    return (
      <main className="library-shell">
        <header className="library-header">
          <Brand />
          <div className="header-actions">
            {!isStandalone && (
              <button className="quiet-button" onClick={() => setShowInstallHelp(true)}>
                安装到主屏幕
              </button>
            )}
            <button
              className="primary-button"
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
            >
              {importing ? "正在读取…" : "导入 PDF"}
            </button>
          </div>
        </header>

        <section className="library-hero">
          <div>
            <p className="eyebrow">双手留给演奏</p>
            <h1>教它一次，下一次让乐谱自己翻页。</h1>
            <p className="hero-copy">
              乐谱、教学特征和翻页记录只留在这台设备。现场声音不会录音，也不会上传。
            </p>
          </div>
          <ol className="how-it-works" aria-label="使用步骤">
            <li><span>01</span><strong>导入</strong><small>选择自己的 PDF 乐谱</small></li>
            <li><span>02</span><strong>教学</strong><small>完整演奏并照常翻页</small></li>
            <li><span>03</span><strong>演奏</strong><small>本地聆听并自动跟随</small></li>
          </ol>
        </section>

        <section className="library-section">
          <div className="section-heading">
            <div>
              <p className="eyebrow">本地乐谱库</p>
              <h2>{scores.length > 0 ? `${scores.length} 份乐谱` : "从第一份乐谱开始"}</h2>
            </div>
            <span className="privacy-chip"><i /> 仅此设备</span>
          </div>

          {loadingLibrary ? (
            <div className="empty-card">正在读取本地乐谱库…</div>
          ) : scores.length === 0 ? (
            <button className="empty-card empty-action" onClick={() => fileInputRef.current?.click()}>
              <span className="empty-mark">PDF</span>
              <strong>选择一份至少两页的乐谱</strong>
              <small>文件会保存在浏览器的设备存储中</small>
            </button>
          ) : (
            <div className="score-grid">
              {scores.map((score) => (
                <article className="score-card" key={score.id}>
                  <button className="score-open" onClick={() => openScore(score.id)}>
                    <span className="score-cover"><b>♪</b><small>{score.pageCount} 页</small></span>
                    <span className="score-info">
                      <strong>{score.title}</strong>
                      <small>{score.profile ? "已完成教学" : "等待教学"}</small>
                    </span>
                    <span className={score.profile ? "learned-dot learned" : "learned-dot"} />
                  </button>
                  <button
                    className="delete-button"
                    aria-label={`删除 ${score.title}`}
                    onClick={() => void deleteScore(score)}
                  >
                    删除
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>

        <input
          ref={fileInputRef}
          className="visually-hidden"
          type="file"
          accept="application/pdf,.pdf"
          onChange={(event) => void importPdf(event)}
        />
        {message && <Toast message={message} onClose={() => setMessage(null)} />}
        {showInstallHelp && <InstallHelp onClose={() => setShowInstallHelp(false)} />}
      </main>
    );
  }

  return (
    <main className="reader-shell">
      <header className="reader-header">
        <button className="back-button" onClick={closeScore} aria-label="返回乐谱库">‹</button>
        <div className="reader-title">
          <strong>{selectedScore.title}</strong>
          <small>{selectedScore.pageCount} 页 · 本地保存</small>
        </div>
        <nav className="mode-switcher" aria-label="阅读模式">
          <button className={readerMode === "read" ? "active" : ""} onClick={() => changeMode("read")}>阅读</button>
          <button className={readerMode === "teach" ? "active" : ""} onClick={() => changeMode("teach")}>教学</button>
          <button
            className={readerMode === "perform" ? "active" : ""}
            onClick={() => changeMode("perform")}
            disabled={!selectedScore.profile}
            title={selectedScore.profile ? "" : "完成教学后可用"}
          >演奏</button>
        </nav>
      </header>

      <section className="score-stage" onTouchStart={handleTouchStart} onTouchEnd={handleTouchEnd}>
        <ScoreCanvas score={selectedScore} pageIndex={pageIndex} />
        <button className="edge-turn edge-left" aria-label="上一页" onClick={() => manualTurn(-1)} />
        <button className="edge-turn edge-right" aria-label="下一页" onClick={() => manualTurn(1)} />
        <div className="stage-topline">
          <StatusPill mode={readerMode} state={sessionState} confidence={confidence} />
          <span className="page-counter">{pageIndex + 1} / {selectedScore.pageCount}</span>
        </div>
      </section>

      <footer className="reader-controls">
        <div className="control-copy">
          <p className="eyebrow">{readerMode === "read" ? "手动阅读" : readerMode === "teach" ? "教学模式" : "演奏模式"}</p>
          <strong>{controlTitle(readerMode, sessionState)}</strong>
          <small>{controlDetail(readerMode, sessionState, featureCount, listeningMode, selectedScore.profile)}</small>
        </div>
        {readerMode !== "read" && (
          <div className="listening-mode" aria-label="教学或演奏环境">
            <span>环境</span>
            <button
              className={listeningMode === "solo" ? "active" : ""}
              onClick={() => setListeningMode("solo")}
              disabled={readerMode === "perform" || sessionState === "teaching"}
              aria-pressed={listeningMode === "solo"}
              title={readerMode === "perform" ? "演奏时沿用教学时选择的模式" : "独奏：保留更多细节"}
            >独奏</button>
            <button
              className={listeningMode === "ensemble" ? "active" : ""}
              onClick={() => setListeningMode("ensemble")}
              disabled={readerMode === "perform" || sessionState === "teaching"}
              aria-pressed={listeningMode === "ensemble"}
              title={readerMode === "perform" ? "演奏时沿用教学时选择的模式" : "合奏：加强弱声抑制与时间平滑"}
            >合奏</button>
          </div>
        )}
        <div className="control-actions">
          {readerMode === "read" && (
            <button className="primary-button" onClick={() => changeMode(selectedScore.profile ? "perform" : "teach")}>
              {selectedScore.profile ? "开始演奏" : "开始教学"}
            </button>
          )}
          {readerMode === "teach" && sessionState !== "teaching" && (
            <button className="record-button" onClick={() => void startTeaching()}><i />开始教学</button>
          )}
          {readerMode === "teach" && sessionState === "teaching" && (
            <button className="primary-button" onClick={() => void finishTeaching()}>完成并保存</button>
          )}
          {readerMode === "perform" && ["idle", "error"].includes(sessionState) && (
            <button className="primary-button" onClick={() => void startPerformance(true)}>开始聆听</button>
          )}
          {readerMode === "perform" && sessionState === "paused" && (
            <button className="primary-button" onClick={() => void startPerformance(false)}>继续</button>
          )}
          {readerMode === "perform" && ["listening", "automatic", "manual"].includes(sessionState) && (
            <button className="quiet-button dark" onClick={pausePerformance}>暂停</button>
          )}
        </div>
      </footer>

      {message && <Toast message={message} onClose={() => setMessage(null)} />}
    </main>
  );
}

function ScoreCanvas({ score, pageIndex }: { score: StoredScore; pageIndex: number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [size, setSize] = useState({ width: 800, height: 1000 });
  const renderKey = `${score.id}:${pageIndex}`;
  const [renderedKey, setRenderedKey] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{ key: string; message: string } | null>(null);
  const error =
    errorState?.key === score.id || errorState?.key === renderKey
      ? errorState.message
      : null;
  const loading = renderedKey !== renderKey;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;

    void import("pdfjs-dist")
      .then(async (pdfjs) => {
        pdfjs.GlobalWorkerOptions.workerSrc = publicAssetUrl("pdf.worker.min.mjs");
        loadingTask = pdfjs.getDocument({ data: new Uint8Array(score.pdfData.slice(0)) });
        const loadedDocument = await loadingTask.promise;
        if (!cancelled) setDocument(loadedDocument);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setErrorState({
            key: score.id,
            message: reason instanceof Error ? reason.message : "PDF 无法打开。 ",
          });
        }
      });

    return () => {
      cancelled = true;
      if (loadingTask) void loadingTask.destroy();
    };
  }, [score.id, score.pdfData]);

  useEffect(() => {
    if (!document || !canvasRef.current) return;
    let renderTask: RenderTask | null = null;
    let cancelled = false;

    void document.getPage(pageIndex + 1).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const baseViewport = page.getViewport({ scale: 1 });
      const availableWidth = Math.max(200, size.width - 36);
      const availableHeight = Math.max(260, size.height - 36);
      const cssScale = Math.min(
        availableWidth / baseViewport.width,
        availableHeight / baseViewport.height,
      );
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: cssScale * pixelRatio });
      const canvas = canvasRef.current;
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) return;

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width / pixelRatio)}px`;
      canvas.style.height = `${Math.floor(viewport.height / pixelRatio)}px`;
      renderTask = page.render({ canvas, canvasContext: context, viewport });
      void renderTask.promise
        .then(() => !cancelled && setRenderedKey(renderKey))
        .catch((reason: unknown) => {
          if (!cancelled && !(reason instanceof Error && reason.name === "RenderingCancelledException")) {
            setErrorState({ key: renderKey, message: "这一页渲染失败。 " });
          }
        });
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [document, pageIndex, renderKey, size]);

  return (
    <div className="pdf-container" ref={containerRef}>
      <canvas ref={canvasRef} aria-label={`第 ${pageIndex + 1} 页乐谱`} />
      {loading && !error && <div className="pdf-loading">正在排好这一页…</div>}
      {error && <div className="pdf-error">{error}</div>}
    </div>
  );
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
      <span><strong>OpenScoreTurn</strong><small>本地自动翻谱</small></span>
    </div>
  );
}

function StatusPill({ mode, state, confidence }: { mode: ReaderMode; state: SessionState; confidence: number }) {
  let label = "手动";
  let tone = "neutral";
  if (mode === "teach") {
    label = state === "teaching" ? "正在学习" : "等待教学";
    tone = state === "teaching" ? "recording" : "neutral";
  }
  if (mode === "perform") {
    if (state === "automatic") { label = `自动 ${Math.round(confidence * 100)}%`; tone = "auto"; }
    else if (state === "manual") { label = "手动定位"; tone = "manual"; }
    else if (state === "paused") label = "已暂停";
    else label = "聆听中";
  }
  return <span className={`status-pill ${tone}`}><i />{label}</span>;
}

function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <div className="toast" role="alert">
      <span>{message}</span>
      <button onClick={onClose} aria-label="关闭提示">×</button>
    </div>
  );
}

function InstallHelp({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop">
      <section className="install-sheet" role="dialog" aria-modal="true" aria-labelledby="install-title">
        <span className="sheet-handle" />
        <p className="eyebrow">iPad / iPhone</p>
        <h2 id="install-title">放到主屏幕，像 App 一样打开</h2>
        <ol>
          <li><span>1</span>用 Safari 打开这个地址</li>
          <li><span>2</span>点工具栏里的“分享”</li>
          <li><span>3</span>选择“添加到主屏幕”，并开启“作为网页 App 打开”</li>
        </ol>
        <p>安装后，首次导入 PDF 和首次使用麦克风时需要你授权。乐谱数据仍只存在当前设备。</p>
        <button className="primary-button full" onClick={onClose}>知道了</button>
      </section>
    </div>
  );
}

function controlTitle(mode: ReaderMode, state: SessionState): string {
  if (mode === "read") return "点页边、滑动或踩踏板翻页";
  if (mode === "teach") return state === "teaching" ? "照常演奏，翻页动作会被记录" : "从第一页完整演奏一次";
  if (state === "automatic") return "已经跟上你的演奏";
  if (state === "manual") return "根据刚才的手动翻页重新定位";
  if (state === "paused") return "跟谱暂停，当前位置保留";
  return "准备从第一页开始跟谱";
}

function controlDetail(
  mode: ReaderMode,
  state: SessionState,
  featureCount: number,
  listeningMode: ListeningMode,
  profile?: TrainingProfile,
): string {
  if (mode === "read") return "支持方向键、Page Up / Down 和空格型蓝牙踏板";
  if (mode === "teach") {
    const description = listeningMode === "ensemble" ? "合奏会加强弱声抑制与时间平滑" : "独奏会保留更多音色和双音细节";
    return state === "teaching"
      ? `已采集 ${featureCount} 个本地声音特征；没有保存录音`
      : `开始前选择环境。${description}`;
  }
  if (!profile?.featureLayout) {
    return "这是旧版教学数据；重新教学后可使用 v1.1 多音特征。";
  }
  return "演奏时沿用教学环境。失准时直接点页边或踩踏板重新锚定。";
}
