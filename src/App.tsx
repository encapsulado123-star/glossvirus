import { useCallback, useEffect, useRef, useState } from 'react';
import { ControlDock } from './components/ControlDock';
import { ClusterStage, MergeMode } from './scene/ClusterStage';
import {
  DEFAULT_SIMULATION_PARAMS,
  SimulationParams,
} from './scene/clusterMath';

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<ClusterStage | null>(null);

  const [isPlaying, setIsPlaying] = useState(true);
  const [timeSeconds, setTimeSeconds] = useState(0);
  const [leftCount, setLeftCount] = useState(48);
  const [rightCount, setRightCount] = useState(54);
  const [mergeMode, setMergeMode] = useState<MergeMode>('separated');
  const [mergeProgress, setMergeProgress] = useState(0);
  const [audioActive, setAudioActive] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [audioPending, setAudioPending] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [params, setParams] = useState<SimulationParams>(DEFAULT_SIMULATION_PARAMS);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isHidden, setIsHidden] = useState(false);
  const [webglError, setWebglError] = useState(false);

  // Mount Three.js stage strictly once so React HUD updates never tear down the WebGL context
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let stage: ClusterStage | null = null;
    try {
      stage = new ClusterStage(container, {
        onTimeUpdate: (snapshot) => {
          setTimeSeconds(snapshot.timeSeconds);
          setIsPlaying(snapshot.isPlaying);
          setLeftCount(snapshot.leftCount);
          setRightCount(snapshot.rightCount);
          setMergeMode(snapshot.mergeMode);
          setMergeProgress(snapshot.mergeProgress);
          setAudioActive(snapshot.audioActive);
          setAudioLevel(snapshot.audioLevel);
        },
        onContextLost: () => {
          setWebglError(true);
        },
      });
      stageRef.current = stage;
    } catch {
      setWebglError(true);
    }

    return () => {
      stage?.dispose();
      stageRef.current = null;
    };
  }, []);

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      const next = !prev;
      stageRef.current?.setPlaying(next);
      return next;
    });
  }, []);

  const handleSeek = useCallback((seconds: number) => {
    setTimeSeconds(seconds);
    stageRef.current?.setLoopTime(seconds);
  }, []);

  const handleParamsChange = useCallback((patch: Partial<SimulationParams>) => {
    setParams((prev) => {
      const next = { ...prev, ...patch };
      stageRef.current?.setParams(patch);
      return next;
    });
  }, []);

  const handlePulse = useCallback(() => {
    stageRef.current?.triggerPulse('both');
  }, []);

  const handleToggleMerge = useCallback(() => {
    stageRef.current?.toggleMerge();
  }, []);

  const handleToggleAudio = useCallback(async () => {
    const stage = stageRef.current;
    if (!stage || audioPending) return;
    setAudioError(null);
    setAudioPending(true);
    try {
      const res = await stage.setAudioReactive(!audioActive);
      setAudioActive(res.active);
      if (res.error) {
        setAudioError(res.error);
      }
    } finally {
      setAudioPending(false);
    }
  }, [audioActive, audioPending]);

  const handleReset = useCallback(() => {
    setParams(DEFAULT_SIMULATION_PARAMS);
    setIsPlaying(true);
    setTimeSeconds(0);
    setMergeMode('separated');
    setMergeProgress(0);
    stageRef.current?.resetViewAndParams();
  }, []);

  // Keyboard shortcuts: Space (play/pause), F (fundir/separar), M (microfone), H (hide/show dock), I (invert), R (reset)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === 'f' || e.key === 'F') {
        handleToggleMerge();
      } else if (e.key === 'm' || e.key === 'M') {
        void handleToggleAudio();
      } else if (e.key === 'h' || e.key === 'H') {
        setIsHidden((prev) => !prev);
      } else if (e.key === 'i' || e.key === 'I') {
        handleParamsChange({ invertedSpectrum: !params.invertedSpectrum });
      } else if (e.key === 'r' || e.key === 'R') {
        handleReset();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleTogglePlay,
    handleToggleMerge,
    handleToggleAudio,
    handleParamsChange,
    handleReset,
    params.invertedSpectrum,
  ]);

  return (
    <main
      data-state={isPlaying ? 'playing' : 'paused'}
      data-inverted={params.invertedSpectrum ? 'true' : 'false'}
      data-merge-mode={mergeMode}
      data-audio-active={audioActive ? 'true' : 'false'}
      className="relative w-screen h-screen overflow-hidden bg-[#f7e8df] select-none"
    >
      <h1 className="sr-only">Escultura Cinética Dual em 3D</h1>

      {/* Isolated WebGL mount container */}
      <div
        ref={mountRef}
        className="absolute inset-0 w-full h-full"
        aria-label="Cena 3D interativa com dois clusters orgânicos independentes. Passe ou arraste sobre cada esfera isoladamente para girar, e clique em qualquer minibola para fazê-la recuar e se espremer."
      />

      {webglError && (
        <div
          role="alert"
          className="absolute inset-0 flex items-center justify-center p-6 bg-[#f7e8df]"
        >
          <div className="max-w-sm p-6 rounded-2xl bg-[#fffaf6] border border-[#2a2220]/12 text-center shadow-sm">
            <h2 className="text-base font-semibold text-[#2a2220] mb-2">
              WebGL indisponível
            </h2>
            <p className="text-sm text-[#6e5f59] mb-4">
              Não foi possível inicializar o renderizador 3D neste navegador. Recarregue a página para tentar novamente.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-[#2a2220] text-[#fffaf6] text-xs font-medium hover:bg-[#3e3330] transition-colors"
            >
              Recarregar
            </button>
          </div>
        </div>
      )}

      {!webglError && (
        <ControlDock
          isPlaying={isPlaying}
          timeSeconds={timeSeconds}
          params={params}
          leftCount={leftCount}
          rightCount={rightCount}
          mergeMode={mergeMode}
          mergeProgress={mergeProgress}
          audioActive={audioActive}
          audioLevel={audioLevel}
          audioPending={audioPending}
          audioError={audioError}
          isExpanded={isExpanded}
          isHidden={isHidden}
          onTogglePlay={handleTogglePlay}
          onSeek={handleSeek}
          onParamsChange={handleParamsChange}
          onPulse={handlePulse}
          onToggleMerge={handleToggleMerge}
          onToggleAudio={handleToggleAudio}
          onDismissAudioError={() => setAudioError(null)}
          onReset={handleReset}
          onToggleExpanded={() => setIsExpanded((prev) => !prev)}
          onToggleHidden={() => setIsHidden((prev) => !prev)}
        />
      )}
    </main>
  );
}
