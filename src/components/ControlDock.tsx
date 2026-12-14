import React from 'react';
import {
  ArrowLeftRight,
  Blend,
  Eye,
  EyeOff,
  Mic,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Split,
  Waves,
  X,
} from 'lucide-react';
import {
  LOOP_DURATION_SECONDS,
  MERGE_DURATION_SECONDS,
  SimulationParams,
  getChoreographyPhase,
} from '../scene/clusterMath';
import type { MergeMode } from '../scene/ClusterStage';

export interface ControlDockProps {
  isPlaying: boolean;
  timeSeconds: number;
  params: SimulationParams;
  leftCount: number;
  rightCount: number;
  mergeMode: MergeMode;
  mergeProgress: number;
  audioActive: boolean;
  audioLevel: number;
  audioPending: boolean;
  audioError: string | null;
  isExpanded: boolean;
  isHidden: boolean;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onParamsChange: (next: Partial<SimulationParams>) => void;
  onPulse: () => void;
  onToggleMerge: () => void;
  onToggleAudio: () => void;
  onDismissAudioError: () => void;
  onReset: () => void;
  onToggleExpanded: () => void;
  onToggleHidden: () => void;
}

const PHASE_LABELS: Record<ReturnType<typeof getChoreographyPhase>, string> = {
  assentamento: 'Assentamento',
  orbita: 'Órbita harmônica',
  pulso: 'Expansão cinética',
};

const SPEED_OPTIONS = [0.5, 1, 1.5, 2] as const;

export const ControlDock: React.FC<ControlDockProps> = ({
  isPlaying,
  timeSeconds,
  params,
  leftCount,
  rightCount,
  mergeMode,
  mergeProgress,
  audioActive,
  audioLevel,
  audioPending,
  audioError,
  isExpanded,
  isHidden,
  onTogglePlay,
  onSeek,
  onParamsChange,
  onPulse,
  onToggleMerge,
  onToggleAudio,
  onDismissAudioError,
  onReset,
  onToggleExpanded,
  onToggleHidden,
}) => {
  const phaseLabel = PHASE_LABELS[getChoreographyPhase(timeSeconds)];
  const remainingMergeSec = Math.max(0.1, (1 - mergeProgress) * MERGE_DURATION_SECONDS);
  const isMergingOrMerged = mergeMode === 'merging' || mergeMode === 'merged';
  const mergeLabel =
    mergeMode === 'merging'
      ? `Fundindo · ${remainingMergeSec.toFixed(1)}s`
      : mergeMode === 'merged'
        ? 'Separar'
        : mergeMode === 'separating'
          ? 'Separando...'
          : 'Fundir';

  if (isHidden) {
    return (
      <div className="fixed bottom-4 right-4 z-20">
        <button
          type="button"
          onClick={onToggleHidden}
          aria-label="Mostrar barra inferior"
          title="Mostrar barra inferior (H)"
          className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-xl bg-[#fffaf6]/85 border border-[#2a2220]/12 text-xs font-medium text-[#2a2220] opacity-65 hover:opacity-100 hover:bg-[#fffaf6] transition-all whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef]"
        >
          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Mostrar barra</span>
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label="Controles do protótipo cinético"
      className="fixed bottom-4 sm:bottom-5 left-1/2 -translate-x-1/2 z-20 w-[min(980px,calc(100vw-24px))]"
    >
      {/* Subtle inline notice if microphone permission is denied or unavailable */}
      {audioError && (
        <div
          role="status"
          className="mb-2.5 px-3.5 py-2 rounded-xl bg-[#fffaf6]/95 border border-[#2a2220]/12 shadow-sm flex items-center justify-between gap-3 text-xs text-[#2a2220]"
        >
          <span>{audioError}</span>
          <button
            type="button"
            onClick={onDismissAudioError}
            aria-label="Fechar aviso de microfone"
            className="p-1 rounded-md text-[#6e5f59] hover:text-[#2a2220] hover:bg-[#2a2220]/6 transition-colors"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
      {/* Expandable parameter tray */}
      {isExpanded && (
        <div
          id="studio-parameters-panel"
          className="mb-2.5 p-4 rounded-2xl bg-[#fffaf6]/95 border border-[#2a2220]/11 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3.5 border-b border-[#2a2220]/8">
            <div className="flex items-center gap-2 text-xs text-[#6e5f59]">
              <span className="font-medium text-[#2a2220]">Parâmetros da escultura</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {leftCount} / {rightCount} esferas
              </span>
              <span aria-hidden="true">·</span>
              <span>{phaseLabel}</span>
            </div>
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-[#6e5f59] hover:text-[#2a2220] hover:bg-[#2a2220]/6 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef]"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Restaurar padrão</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Speed segmented buttons */}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[#2a2220]">Velocidade</span>
              <div
                role="group"
                aria-label="Velocidade da animação"
                className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-[#2a2220]/6"
              >
                {SPEED_OPTIONS.map((spd) => {
                  const active = Math.abs(params.speed - spd) < 0.05;
                  return (
                    <button
                      key={spd}
                      type="button"
                      onClick={() => onParamsChange({ speed: spd })}
                      aria-pressed={active}
                      className={`min-h-[30px] text-xs font-mono-tabular rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#3399ef] ${
                        active
                          ? 'bg-[#2a2220] text-[#fffaf6] font-medium'
                          : 'text-[#6e5f59] hover:text-[#2a2220]'
                      }`}
                    >
                      {spd}×
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Density */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-density" className="font-medium text-[#2a2220]">
                  Densidade
                </label>
                <span className="font-mono-tabular text-[#6e5f59]">
                  {Math.round(params.density * 100)}%
                </span>
              </div>
              <input
                id="slider-density"
                type="range"
                min={0.6}
                max={1.4}
                step={0.05}
                value={params.density}
                onChange={(e) => onParamsChange({ density: parseFloat(e.target.value) })}
                className="studio-slider w-full mt-1.5"
              />
            </div>

            {/* Organic expansion / spacing */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-elongation" className="font-medium text-[#2a2220]">
                  Expansão
                </label>
                <span className="font-mono-tabular text-[#6e5f59]">
                  {Math.round(params.elongation * 100)}%
                </span>
              </div>
              <input
                id="slider-elongation"
                type="range"
                min={0.0}
                max={1.6}
                step={0.05}
                value={params.elongation}
                onChange={(e) => onParamsChange({ elongation: parseFloat(e.target.value) })}
                className="studio-slider w-full mt-1.5"
              />
            </div>

            {/* Turbulence */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-turbulence" className="font-medium text-[#2a2220]">
                  Turbulência
                </label>
                <span className="font-mono-tabular text-[#6e5f59]">
                  {Math.round(params.turbulence * 100)}%
                </span>
              </div>
              <input
                id="slider-turbulence"
                type="range"
                min={0.0}
                max={2.0}
                step={0.05}
                value={params.turbulence}
                onChange={(e) => onParamsChange({ turbulence: parseFloat(e.target.value) })}
                className="studio-slider w-full mt-1.5"
              />
            </div>
          </div>

          {/* Click-recoil elasticity & microphone sensitivity sliders */}
          <div className="pt-3 mt-3.5 border-t border-[#2a2220]/8 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-recoil-elasticity" className="font-medium text-[#2a2220]">
                  Recuo ao clicar (viscosidade ↔ elasticidade)
                </label>
                <span
                  data-testid="recoil-elasticity-readout"
                  className="font-mono-tabular text-[#6e5f59]"
                >
                  {params.recoilElasticity < 0.34
                    ? 'Viscoso'
                    : params.recoilElasticity > 0.66
                      ? 'Elástico'
                      : 'Orgânico'}{' '}
                  · {Math.round(params.recoilElasticity * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-3 mt-0.5">
                <span className="text-[11px] text-[#6e5f59] whitespace-nowrap select-none">
                  Viscoso
                </span>
                <input
                  id="slider-recoil-elasticity"
                  type="range"
                  min={0.0}
                  max={1.0}
                  step={0.05}
                  value={params.recoilElasticity}
                  onChange={(e) => onParamsChange({ recoilElasticity: parseFloat(e.target.value) })}
                  className="studio-slider w-full"
                />
                <span className="text-[11px] text-[#6e5f59] whitespace-nowrap select-none">
                  Elástico
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-audio-sensitivity" className="font-medium text-[#2a2220]">
                  Sensibilidade do microfone
                </label>
                <span
                  data-testid="audio-sensitivity-readout"
                  className="font-mono-tabular text-[#6e5f59]"
                >
                  {Math.round(params.audioSensitivity * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-3 mt-0.5">
                <span className="text-[11px] text-[#6e5f59] whitespace-nowrap select-none">
                  Suave
                </span>
                <input
                  id="slider-audio-sensitivity"
                  type="range"
                  min={0.4}
                  max={2.0}
                  step={0.05}
                  value={params.audioSensitivity}
                  onChange={(e) => onParamsChange({ audioSensitivity: parseFloat(e.target.value) })}
                  className="studio-slider w-full"
                />
                <span className="text-[11px] text-[#6e5f59] whitespace-nowrap select-none">
                  Intenso
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Primary compact control dock */}
      <div className="flex items-center gap-2 sm:gap-3 px-2.5 sm:px-3.5 py-2 rounded-2xl bg-[#fffaf6]/92 border border-[#2a2220]/11 shadow-sm">
        {/* Play / Pause */}
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={isPlaying ? 'Pausar animação' : 'Reproduzir animação'}
          className="inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] px-2.5 sm:px-3 rounded-xl bg-[#2a2220] text-[#fffaf6] text-xs font-medium hover:bg-[#3e3330] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef]"
        >
          {isPlaying ? (
            <Pause className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">{isPlaying ? 'Pausar' : 'Reproduzir'}</span>
        </button>

        {/* Timeline scrubber */}
        <div className="flex items-center gap-2.5 flex-1 min-w-0">
          <label htmlFor="timeline-scrubber" className="sr-only">
            Linha do tempo do ciclo de 16,5 segundos
          </label>
          <input
            id="timeline-scrubber"
            type="range"
            min={0}
            max={LOOP_DURATION_SECONDS}
            step={0.05}
            value={timeSeconds}
            onChange={(e) => onSeek(parseFloat(e.target.value))}
            className="studio-slider w-full min-w-[60px]"
          />
          <span
            data-testid="timeline-readout"
            className="hidden md:inline font-mono-tabular text-xs text-[#6e5f59] whitespace-nowrap shrink-0"
          >
            {timeSeconds.toFixed(1)}s / {LOOP_DURATION_SECONDS.toFixed(1)}s
          </span>
        </div>

        <div className="h-5 w-px bg-[#2a2220]/10 shrink-0" aria-hidden="true" />

        {/* 7-second organic fusion / separation trigger */}
        <button
          type="button"
          onClick={onToggleMerge}
          aria-pressed={isMergingOrMerged}
          aria-label={
            mergeMode === 'merged'
              ? 'Separar esferas fundidas'
              : mergeMode === 'merging'
                ? 'Fusão em andamento, clique para separar'
                : 'Fundir as duas esferas em 7 segundos'
          }
          title={
            mergeMode === 'merged'
              ? 'Separar as duas esferas (F)'
              : 'Fundir as duas esferas durante 7 segundos (F)'
          }
          data-testid="merge-button"
          className={`inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] px-2.5 sm:px-3 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef] ${
            isMergingOrMerged
              ? 'bg-[#2a2220] text-[#fffaf6] hover:bg-[#3e3330]'
              : 'text-[#2a2220] hover:bg-[#2a2220]/7'
          }`}
        >
          {mergeMode === 'merged' ? (
            <Split className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Blend className="w-4 h-4" aria-hidden="true" />
          )}
          <span className="font-mono-tabular">{mergeLabel}</span>
        </button>

        {/* Microphone sound-reactive mode toggle */}
        <button
          type="button"
          onClick={onToggleAudio}
          disabled={audioPending}
          aria-pressed={audioActive}
          aria-label={
            audioActive
              ? 'Desativar modo reativo ao microfone'
              : 'Ativar modo reativo ao microfone'
          }
          title={
            audioActive
              ? 'Desativar modo reativo ao som (M)'
              : 'Ativar modo reativo ao microfone (M)'
          }
          data-testid="audio-button"
          className={`inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] px-2.5 sm:px-3 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef] ${
            audioActive
              ? 'bg-[#2a2220] text-[#fffaf6] hover:bg-[#3e3330]'
              : 'text-[#2a2220] hover:bg-[#2a2220]/7'
          } ${audioPending ? 'opacity-60 cursor-wait' : ''}`}
        >
          <Mic className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">{audioPending ? 'Ouvindo...' : 'Som'}</span>
          {audioActive && (
            <span className="inline-flex items-end gap-[2px] h-3 ml-0.5" aria-hidden="true">
              <span
                className="w-[2px] rounded-full bg-[#f7e131] transition-all duration-75"
                style={{ height: `${Math.round(3 + Math.min(1, audioLevel * 1.15) * 9)}px` }}
              />
              <span
                className="w-[2px] rounded-full bg-[#f66ab2] transition-all duration-75"
                style={{ height: `${Math.round(4 + Math.min(1, audioLevel * 1.35) * 8)}px` }}
              />
              <span
                className="w-[2px] rounded-full bg-[#5cd8be] transition-all duration-75"
                style={{ height: `${Math.round(3 + Math.min(1, audioLevel * 0.95) * 9)}px` }}
              />
            </span>
          )}
        </button>

        {/* Tactile Pulse trigger */}
        <button
          type="button"
          onClick={onPulse}
          aria-label="Disparar pulso cinético"
          title="Disparar pulso cinético"
          className="inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] px-2.5 rounded-xl text-xs font-medium text-[#2a2220] hover:bg-[#2a2220]/7 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef]"
        >
          <Waves className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">Pulso</span>
        </button>

        {/* Swap Left/Right depth spectrum */}
        <button
          type="button"
          onClick={() => onParamsChange({ invertedSpectrum: !params.invertedSpectrum })}
          aria-pressed={params.invertedSpectrum}
          aria-label="Inverter espectro de profundidade"
          title="Inverter espectro entre clusters"
          className={`inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef] ${
            params.invertedSpectrum
              ? 'bg-[#2a2220] text-[#fffaf6]'
              : 'text-[#2a2220] hover:bg-[#2a2220]/7'
          }`}
        >
          <ArrowLeftRight className="w-4 h-4" aria-hidden="true" />
          <span className="hidden md:inline">Inverter</span>
        </button>

        {/* Expand parameters */}
        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={isExpanded}
          aria-controls="studio-parameters-panel"
          aria-label="Ajustes da escultura"
          title="Ajustes da escultura"
          className={`inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef] ${
            isExpanded
              ? 'bg-[#2a2220]/10 text-[#2a2220]'
              : 'text-[#2a2220] hover:bg-[#2a2220]/7'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">Ajustes</span>
        </button>

        {/* Explicitly labeled hide bottom bar button */}
        <button
          type="button"
          onClick={onToggleHidden}
          aria-label="Ocultar barra inferior"
          title="Ocultar barra inferior (H)"
          className="inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] px-2.5 rounded-xl text-xs font-medium text-[#6e5f59] hover:text-[#2a2220] hover:bg-[#2a2220]/7 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3399ef]"
        >
          <EyeOff className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">Ocultar</span>
        </button>
      </div>
    </aside>
  );
};
