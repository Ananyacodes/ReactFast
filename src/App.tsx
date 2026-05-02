import type { CSSProperties } from 'react';
import { useMemo, useState } from 'react';
import type { CameraState, CuePrompt, DrillId, TrialResult } from './reflexLab';
import { useReflexLab } from './reflexLab';

const DRILLS: Array<{
  id: DrillId;
  title: string;
  description: string;
  benefit: string;
}> = [
  {
    id: 'left-right',
    title: 'Left / Right Tap',
    description: 'React to shapes appearing on either side of the frame.',
    benefit: 'Builds spatial awareness.',
  },
  {
    id: 'color-match',
    title: 'Color Match',
    description: 'Tap only on the target color and ignore the distractor.',
    benefit: 'Develops decision speed.',
  },
  {
    id: 'go-no-go',
    title: 'Go / No-Go',
    description: 'Respond to the go cue and freeze instantly on the stop cue.',
    benefit: 'Trains impulse control.',
  },
  {
    id: 'red-green',
    title: 'Red Light / Green Light',
    description: 'Move on green, stay completely still on red.',
    benefit: 'Perfect for athletes.',
  },
];

function EyeIcon() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <path d="M4 32s9.5-16 28-16 28 16 28 16-9.5 16-28 16S4 32 4 32Z" fill="none" stroke="currentColor" strokeWidth="3" />
      <circle cx="32" cy="32" r="8" fill="none" stroke="currentColor" strokeWidth="3" />
    </svg>
  );
}

function TargetIcon() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="23" fill="none" stroke="currentColor" strokeWidth="3" />
      <circle cx="32" cy="32" r="12" fill="none" stroke="currentColor" strokeWidth="3" />
      <circle cx="32" cy="32" r="4" fill="currentColor" />
      <path d="M32 4v10M32 50v10M4 32h10M50 32h10" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function BoltIcon() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <path d="M34 4 12 36h16l-2 24 26-38H36l-2-18Z" fill="none" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
    </svg>
  );
}

function formatNumber(value: number) {
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 1,
  }).format(value);
}

function formatReactionTime(value: number | null) {
  if (value === null) {
    return '—';
  }

  return `${Math.round(value)} ms`;
}

function safeFileStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function escapeCsvCell(value: string | number | null | undefined) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }

  return text;
}

function summarizeResults(results: TrialResult[]) {
  const reactionHits = results.filter((result) => result.status === 'hit');
  const successfulControl = results.filter((result) => result.status === 'hold');
  const falseAlarms = results.filter((result) => result.status === 'false-alarm');
  const misses = results.filter((result) => result.status === 'miss');
  const reactionAverage = reactionHits.length
    ? reactionHits.reduce((total, result) => total + (result.reactionTime ?? 0), 0) / reactionHits.length
    : null;
  const fastest = reactionHits.length
    ? Math.min(...reactionHits.map((result) => result.reactionTime ?? Number.POSITIVE_INFINITY))
    : null;

  return {
    reactionAverage,
    fastest,
    successRate: results.length
      ? Math.round(((reactionHits.length + successfulControl.length) / results.length) * 100)
      : 0,
    falseAlarms: falseAlarms.length,
    misses: misses.length,
  };
}

function CameraStatusLabel({ cameraState, cameraError }: { cameraState: CameraState; cameraError: string | null }) {
  if (cameraState === 'requesting') {
    return <span>Requesting webcam permission</span>;
  }

  if (cameraState === 'ready') {
    return <span>Webcam online</span>;
  }

  if (cameraState === 'error') {
    return <span>{cameraError ?? 'Camera unavailable'}</span>;
  }

  return <span>Camera idle</span>;
}

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function buildCsv(results: TrialResult[], drill: DrillId, summary: ReturnType<typeof summarizeResults>) {
  const header = [
    'session_drill',
    'generated_at',
    'trial_id',
    'cue_label',
    'cue_tag',
    'expects_motion',
    'status',
    'reaction_time_ms',
    'motion_score',
    'timestamp',
    'average_reaction_ms',
    'fastest_reaction_ms',
    'success_rate_percent',
    'false_alarms',
    'misses',
  ];

  const generatedAt = new Date().toISOString();
  const rows = results.map((result) => [
    drill,
    generatedAt,
    result.id,
    result.prompt.label,
    result.prompt.tag,
    result.prompt.expectsMotion,
    result.status,
    result.reactionTime ?? '',
    result.motionScore.toFixed(2),
    new Date(result.timestamp).toISOString(),
    summary.reactionAverage === null ? '' : summary.reactionAverage.toFixed(2),
    summary.fastest === null ? '' : summary.fastest.toFixed(2),
    summary.successRate,
    summary.falseAlarms,
    summary.misses,
  ]);

  return [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}

function buildJson(results: TrialResult[], drill: DrillId, summary: ReturnType<typeof summarizeResults>) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      drill,
      summary,
      results,
    },
    null,
    2
  );
}

function DrillPreview({ prompt }: { prompt: CuePrompt | null }) {
  if (!prompt) {
    return (
      <div className="cue-card cue-card--idle">
        <span className="cue-tag">ready</span>
        <strong>Hold your stance</strong>
        <p>Start a session to unlock the first cue.</p>
      </div>
    );
  }

  const style = {
    '--cue-accent': prompt.accent,
  } as CSSProperties;

  return (
    <div className="cue-card cue-card--active" style={style}>
      <span className="cue-tag">{prompt.tag}</span>
      <strong>{prompt.label}</strong>
      <p>{prompt.instruction}</p>
      <span className="cue-dot" />
    </div>
  );
}

export default function App() {
  const [drill, setDrill] = useState<DrillId>('left-right');
  const lab = useReflexLab(drill);

  const drillMeta = DRILLS.find((item) => item.id === drill) ?? DRILLS[0];
  const summary = useMemo(() => summarizeResults(lab.results), [lab.results]);
  const progress = lab.results.length / lab.trialsPerSession;
  const trialNumber = Math.min(lab.results.length + (lab.currentPrompt ? 1 : 0), lab.trialsPerSession);

  const handleExportCsv = () => {
    const content = buildCsv(lab.results, drill, summary);
    downloadTextFile(`reactfast-results-${safeFileStamp()}.csv`, content, 'text/csv');
  };

  const handleExportJson = () => {
    const content = buildJson(lab.results, drill, summary);
    downloadTextFile(`reactfast-results-${safeFileStamp()}.json`, content, 'application/json');
  };

  const startLabel = lab.sessionPhase === 'complete' ? 'Run another session' : 'Start webcam test';
  const cameraStateClass = `status-dot status-dot--${lab.cameraState}`;

  return (
    <main className="app-shell">
      <div className="orb orb--left" />
      <div className="orb orb--right" />

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">ReactFast</p>
          <h1>Computer vision reflex testing built for laptop webcams.</h1>
          <p className="lede">
            Measure how quickly a person reacts to unpredictable cues. ReactFast uses the webcam as a live motion sensor,
            times every response, and turns the session into a clean performance score.
          </p>

          <div className="hero-actions">
            <button type="button" className="button button--primary" onClick={() => void lab.startSession()}>
              {startLabel}
            </button>
            <button type="button" className="button button--secondary" onClick={lab.stopSession}>
              Stop session
            </button>
          </div>

          <div className="hero-stats">
            <article>
              <span>Average response</span>
              <strong>{formatReactionTime(summary.reactionAverage)}</strong>
            </article>
            <article>
              <span>Fastest hit</span>
              <strong>{formatReactionTime(summary.fastest)}</strong>
            </article>
            <article>
              <span>Control score</span>
              <strong>{summary.successRate}%</strong>
            </article>
          </div>
        </div>

        <aside className="lab-panel">
          <div className="panel-top">
            <div className="panel-top__status">
              <span className={cameraStateClass} />
              <CameraStatusLabel cameraState={lab.cameraState} cameraError={lab.cameraError} />
            </div>
            <span className="panel-top__meta">{drillMeta.title}</span>
          </div>

          <div className="video-stage">
            <video ref={lab.videoRef} className="camera-feed" autoPlay playsInline muted />
            <canvas ref={lab.canvasRef} className="motion-canvas" aria-hidden="true" />
            <div className="video-stage__overlay">
              <DrillPreview prompt={lab.currentPrompt} />
            </div>
          </div>

          <div className="metric-row">
            <div className="metric-row__label">
              <span>Live motion score</span>
              <strong>{formatNumber(lab.motionScore)}</strong>
            </div>
            <div className="meter" aria-hidden="true">
              <span style={{ width: `${Math.min(lab.motionScore * 4, 100)}%` }} />
            </div>
          </div>

          <div className="panel-foot">
            <span>Trial {trialNumber} of {lab.trialsPerSession}</span>
            <span>{lab.sessionPhase === 'active' ? 'Cue active' : lab.sessionPhase === 'waiting' ? 'Preparing next cue' : 'Stand by'}</span>
          </div>
        </aside>
      </section>

      <section className="drill-select">
        <div className="section-heading">
          <p className="eyebrow eyebrow--small">Training modes</p>
          <h2>Choose the drill that matches the skill you want to sharpen.</h2>
        </div>

        <div className="drill-switcher" role="tablist" aria-label="Training drills">
          {DRILLS.map((item) => {
            const active = item.id === drill;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? 'drill-switcher__item drill-switcher__item--active' : 'drill-switcher__item'}
                onClick={() => setDrill(item.id)}
              >
                <strong>{item.title}</strong>
                <span>{item.benefit}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="how-section">
        <div className="section-heading section-heading--wide">
          <p className="eyebrow eyebrow--small">How it works</p>
          <h2>Webcam input, stimulus timing, and movement detection in one loop.</h2>
        </div>

        <div className="how-grid">
          <article className="info-card">
            <div className="info-card__icon"><EyeIcon /></div>
            <h3>Camera sees you</h3>
            <p>Frame differencing turns your laptop webcam into a live movement sensor with no extra hardware.</p>
          </article>
          <article className="info-card">
            <div className="info-card__icon"><TargetIcon /></div>
            <h3>Screen challenges you</h3>
            <p>Random cues appear at unpredictable intervals so the test measures reflexes instead of anticipation.</p>
          </article>
          <article className="info-card">
            <div className="info-card__icon"><BoltIcon /></div>
            <h3>Movement is measured</h3>
            <p>Every response is timed to the millisecond and scored against the cue type and response window.</p>
          </article>
        </div>
      </section>

      <section className="drills-section">
        <div className="section-heading section-heading--wide">
          <p className="eyebrow eyebrow--small">Four game-changing drills</p>
          <h2>Built for speed, inhibition, and decision making.</h2>
        </div>

        <div className="drills-grid">
          {DRILLS.map((item) => (
            <article key={item.id} className={item.id === drill ? 'drill-card drill-card--active' : 'drill-card'}>
              <h3>{item.title}</h3>
              <p>{item.description}</p>
              <span>{item.benefit}</span>
            </article>
          ))}
        </div>
      </section>

      <section className="results-section">
        <div className="section-heading section-heading--wide">
          <p className="eyebrow eyebrow--small">Session summary</p>
          <h2>What the current webcam session is telling you.</h2>
        </div>

        <div className="results-toolbar">
          <button type="button" className="button button--secondary" onClick={handleExportCsv} disabled={!lab.results.length}>
            Export CSV
          </button>
          <button type="button" className="button button--secondary" onClick={handleExportJson} disabled={!lab.results.length}>
            Export JSON
          </button>
        </div>

        <div className="results-grid">
          <article className="result-card">
            <span>Successful controls</span>
            <strong>{resultsCount(lab.results, 'hold')}</strong>
            <p>Trials where stillness was the correct response.</p>
          </article>
          <article className="result-card">
            <span>False alarms</span>
            <strong>{summary.falseAlarms}</strong>
            <p>Times the body moved when the drill required stillness.</p>
          </article>
          <article className="result-card">
            <span>Misses</span>
            <strong>{summary.misses}</strong>
            <p>Trials that expired before a valid reaction was detected.</p>
          </article>
          <article className="result-card">
            <span>Progress</span>
            <strong>{Math.round(progress * 100)}%</strong>
            <p>How far this session has moved through the 5-trial set.</p>
          </article>
        </div>

        <div className="result-table">
          {lab.results.length === 0 ? (
            <p className="result-table__empty">No trials recorded yet. Start the webcam test to populate live results.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Trial</th>
                  <th>Drill cue</th>
                  <th>Status</th>
                  <th>Reaction</th>
                  <th>Motion score</th>
                </tr>
              </thead>
              <tbody>
                {lab.results.map((result) => (
                  <tr key={result.id}>
                    <td>{result.id}</td>
                    <td>{result.prompt.label}</td>
                    <td>{result.status.replace('-', ' ')}</td>
                    <td>{formatReactionTime(result.reactionTime)}</td>
                    <td>{formatNumber(result.motionScore)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <footer className="footer-note">
        <p>
          ReactFast keeps processing local to the browser. Grant webcam permission, keep your hands visible, and use a stable
          camera position for the cleanest readings.
        </p>
        <button type="button" className="button button--ghost" onClick={lab.resetSession}>
          Reset session data
        </button>
      </footer>
    </main>
  );
}

function resultsCount(results: TrialResult[], status: TrialResult['status']) {
  return results.filter((result) => result.status === status).length;
}
