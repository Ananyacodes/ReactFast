import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';

export type DrillId = 'left-right' | 'color-match' | 'go-no-go' | 'red-green';

export type SessionPhase = 'idle' | 'waiting' | 'active' | 'complete';
export type CameraState = 'idle' | 'requesting' | 'ready' | 'error';
export type TrialStatus = 'hit' | 'miss' | 'false-alarm' | 'hold';

export interface CuePrompt {
  label: string;
  instruction: string;
  expectsMotion: boolean;
  accent: string;
  tag: string;
}

export interface TrialResult {
  id: number;
  drill: DrillId;
  prompt: CuePrompt;
  status: TrialStatus;
  reactionTime: number | null;
  motionScore: number;
  timestamp: number;
}

export interface UseReflexLabResult {
  videoRef: RefObject<HTMLVideoElement>;
  canvasRef: RefObject<HTMLCanvasElement>;
  cameraState: CameraState;
  cameraError: string | null;
  sessionPhase: SessionPhase;
  currentPrompt: CuePrompt | null;
  motionScore: number;
  results: TrialResult[];
  trialsPerSession: number;
  startSession: () => Promise<void>;
  stopSession: () => void;
  resetSession: () => void;
}

const TRIALS_PER_SESSION = 5;
const FRAME_WIDTH = 72;
const FRAME_HEIGHT = 54;
const WAIT_MIN_MS = 900;
const WAIT_MAX_MS = 2200;
const RESPONSE_WINDOW_MS = 1800;
const MIN_REACTION_MS = 120;
const MOTION_THRESHOLD = 17;
const MOTION_STREAK_REQUIRED = 2;
const AUDIO_VOLUME = 0.08;

const DRILL_COLORS = {
  peach: '#f2b79c',
  mint: '#9ee7cf',
  amber: '#ffd07d',
  coral: '#ff8f7a',
  seafoam: '#8ad2c8',
  red: '#ff7465',
  green: '#87f0ab',
};

function randomBetween(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function buildPrompt(drill: DrillId, trialIndex: number): CuePrompt {
  switch (drill) {
    case 'left-right': {
      const leftCue = trialIndex % 2 === 0;
      return {
        label: leftCue ? 'LEFT TAP' : 'RIGHT TAP',
        instruction: leftCue
          ? 'Move the left side of the frame as quickly as possible.'
          : 'Move the right side of the frame as quickly as possible.',
        expectsMotion: true,
        accent: leftCue ? DRILL_COLORS.peach : DRILL_COLORS.amber,
        tag: 'spatial split',
      };
    }
    case 'color-match': {
      const redCue = trialIndex % 2 === 0;
      return {
        label: redCue ? 'RED' : 'GREEN',
        instruction: redCue ? 'React when red appears. Ignore green.' : 'Hold still until the next red cue.',
        expectsMotion: redCue,
        accent: redCue ? DRILL_COLORS.coral : DRILL_COLORS.green,
        tag: redCue ? 'go' : 'no-go',
      };
    }
    case 'go-no-go': {
      const goCue = trialIndex % 2 === 0;
      return {
        label: goCue ? 'O' : 'X',
        instruction: goCue ? 'Tap the cue and break instantly.' : 'Freeze completely and do not move.' ,
        expectsMotion: goCue,
        accent: goCue ? DRILL_COLORS.mint : DRILL_COLORS.coral,
        tag: goCue ? 'react' : 'inhibit',
      };
    }
    case 'red-green': {
      const goCue = trialIndex % 2 === 0;
      return {
        label: goCue ? 'GREEN' : 'RED',
        instruction: goCue ? 'Move on green. Keep your reaction crisp.' : 'Stay locked on red and do not flinch.',
        expectsMotion: goCue,
        accent: goCue ? DRILL_COLORS.green : DRILL_COLORS.red,
        tag: goCue ? 'launch' : 'freeze',
      };
    }
    default:
      return {
        label: 'READY',
        instruction: 'Hold position until the next cue appears.',
        expectsMotion: true,
        accent: DRILL_COLORS.peach,
        tag: 'default',
      };
  }
}

function clearTimer(timerRef: MutableRefObject<number | null>) {
  if (timerRef.current !== null) {
    window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }
}

export function useReflexLab(drill: DrillId): UseReflexLabResult {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const waitTimerRef = useRef<number | null>(null);
  const activeTimerRef = useRef<number | null>(null);
  const previousFrameRef = useRef<Uint8Array | null>(null);
  const promptRef = useRef<CuePrompt | null>(null);
  const phaseRef = useRef<SessionPhase>('idle');
  const sessionRef = useRef(false);
  const startTimeRef = useRef(0);
  const motionStreakRef = useRef(0);
  const noiseFloorRef = useRef(0);
  const lastResultIdRef = useRef(0);

  const [cameraState, setCameraState] = useState<CameraState>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [sessionPhase, setSessionPhase] = useState<SessionPhase>('idle');
  const [currentPrompt, setCurrentPrompt] = useState<CuePrompt | null>(null);
  const [motionScore, setMotionScore] = useState(0);
  const [results, setResults] = useState<TrialResult[]>([]);

  useEffect(() => {
    phaseRef.current = sessionPhase;
  }, [sessionPhase]);

  const ensureAudioContext = useCallback(() => {
    const AudioContextCtor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioContextCtor) {
      return null;
    }

    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContextCtor();
    }

    return audioContextRef.current;
  }, []);

  const playTone = useCallback((frequency: number, durationMs: number, volume = AUDIO_VOLUME, waveType: OscillatorType = 'sine') => {
    const audioContext = ensureAudioContext();
    if (!audioContext) {
      return;
    }

    void audioContext.resume();

    const oscillator = audioContext.createOscillator();
    const gainNode = audioContext.createGain();
    oscillator.type = waveType;
    oscillator.frequency.value = frequency;
    gainNode.gain.value = 0;

    oscillator.connect(gainNode);
    gainNode.connect(audioContext.destination);

    const startAt = audioContext.currentTime;
    gainNode.gain.setValueAtTime(0.0001, startAt);
    gainNode.gain.exponentialRampToValueAtTime(volume, startAt + 0.02);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, startAt + durationMs / 1000);
    oscillator.start(startAt);
    oscillator.stop(startAt + durationMs / 1000 + 0.03);
  }, [ensureAudioContext]);

  const playCueSound = useCallback((prompt: CuePrompt) => {
    playTone(prompt.expectsMotion ? 720 : 420, 90, AUDIO_VOLUME, 'triangle');
    window.setTimeout(() => {
      playTone(prompt.expectsMotion ? 960 : 540, 80, AUDIO_VOLUME, 'triangle');
    }, 110);
  }, [playTone]);

  const playOutcomeSound = useCallback((status: TrialStatus) => {
    switch (status) {
      case 'hit':
        playTone(880, 120, AUDIO_VOLUME + 0.03, 'sine');
        window.setTimeout(() => playTone(1180, 90, AUDIO_VOLUME + 0.01, 'sine'), 90);
        break;
      case 'hold':
        playTone(620, 140, AUDIO_VOLUME, 'sine');
        break;
      case 'false-alarm':
        playTone(240, 180, AUDIO_VOLUME + 0.05, 'square');
        break;
      case 'miss':
        playTone(320, 160, AUDIO_VOLUME, 'triangle');
        window.setTimeout(() => playTone(220, 180, AUDIO_VOLUME, 'triangle'), 140);
        break;
      default:
        break;
    }
  }, [playTone]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraState('idle');
  }, []);

  const clearSessionTimers = useCallback(() => {
    clearTimer(waitTimerRef);
    clearTimer(activeTimerRef);
  }, []);

  const resetSession = useCallback(() => {
    sessionRef.current = false;
    clearSessionTimers();
    setSessionPhase('idle');
    setCurrentPrompt(null);
    setMotionScore(0);
    setResults([]);
    previousFrameRef.current = null;
    promptRef.current = null;
    motionStreakRef.current = 0;
    startTimeRef.current = 0;
    noiseFloorRef.current = 0;
  }, [clearSessionTimers]);

  const finishTrial = useCallback(
    (status: TrialStatus, reactionTime: number | null, score: number) => {
      const prompt = promptRef.current;
      if (!prompt || !sessionRef.current) {
        return;
      }

      clearSessionTimers();

      const nextResult: TrialResult = {
        id: ++lastResultIdRef.current,
        drill,
        prompt,
        status,
        reactionTime,
        motionScore: score,
        timestamp: Date.now(),
      };

      setResults((previous) => [...previous, nextResult]);
      setCurrentPrompt(null);
      promptRef.current = null;
      motionStreakRef.current = 0;
      previousFrameRef.current = null;
      noiseFloorRef.current = 0;

      playOutcomeSound(status);

      const completedCount = lastResultIdRef.current;
      if (completedCount >= TRIALS_PER_SESSION) {
        sessionRef.current = false;
        setSessionPhase('complete');
        return;
      }

      setSessionPhase('waiting');
      waitTimerRef.current = window.setTimeout(() => {
        launchTrial(completedCount);
      }, randomBetween(WAIT_MIN_MS, WAIT_MAX_MS));
    },
    [clearSessionTimers, drill]
  );

  const launchTrial = useCallback(
    (trialIndex: number) => {
      if (!sessionRef.current) {
        return;
      }

      const prompt = buildPrompt(drill, trialIndex);
      promptRef.current = prompt;
      setCurrentPrompt(prompt);
      setSessionPhase('active');
      startTimeRef.current = performance.now();
      motionStreakRef.current = 0;
      previousFrameRef.current = null;
      playCueSound(prompt);

      activeTimerRef.current = window.setTimeout(() => {
        if (!sessionRef.current || promptRef.current !== prompt) {
          return;
        }

        finishTrial(prompt.expectsMotion ? 'miss' : 'hold', null, 0);
      }, RESPONSE_WINDOW_MS);
    },
    [drill, finishTrial]
  );

  const ensureCamera = useCallback(async () => {
    if (streamRef.current) {
      setCameraState('ready');
      return true;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('error');
      setCameraError('This browser does not expose a webcam API.');
      return false;
    }

    setCameraState('requesting');
    setCameraError(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      streamRef.current = stream;
      const video = videoRef.current;

      if (!video) {
        setCameraState('error');
        setCameraError('The camera preview is not mounted.');
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        return false;
      }

      video.srcObject = stream;
      await video.play();
      setCameraState('ready');
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to access the webcam.';
      setCameraState('error');
      setCameraError(message);
      return false;
    }
  }, []);

  const startSession = useCallback(async () => {
    const cameraReady = await ensureCamera();
    if (!cameraReady) {
      return;
    }

    ensureAudioContext();

    clearSessionTimers();
    sessionRef.current = true;
    lastResultIdRef.current = 0;
    setResults([]);
    setCurrentPrompt(null);
    setMotionScore(0);
    setSessionPhase('waiting');
    previousFrameRef.current = null;
    startTimeRef.current = 0;
    motionStreakRef.current = 0;
    noiseFloorRef.current = 0;

    waitTimerRef.current = window.setTimeout(() => {
      launchTrial(0);
    }, randomBetween(WAIT_MIN_MS, WAIT_MAX_MS));
  }, [clearSessionTimers, ensureAudioContext, ensureCamera, launchTrial]);

  const stopSession = useCallback(() => {
    sessionRef.current = false;
    clearSessionTimers();
    setSessionPhase('idle');
    setCurrentPrompt(null);
    setMotionScore(0);
    promptRef.current = null;
    motionStreakRef.current = 0;
    previousFrameRef.current = null;
    noiseFloorRef.current = 0;
  }, [clearSessionTimers]);

  useEffect(() => {
    const tick = () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;

      if (!video || !canvas || cameraState !== 'ready' || video.readyState < 2) {
        rafRef.current = window.requestAnimationFrame(tick);
        return;
      }

      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) {
        rafRef.current = window.requestAnimationFrame(tick);
        return;
      }

      canvas.width = FRAME_WIDTH;
      canvas.height = FRAME_HEIGHT;
      context.drawImage(video, 0, 0, FRAME_WIDTH, FRAME_HEIGHT);
      const { data } = context.getImageData(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
      const currentFrame = new Uint8Array(FRAME_WIDTH * FRAME_HEIGHT);
      let totalDelta = 0;

      for (let index = 0, pixel = 0; index < data.length; index += 4, pixel += 1) {
        const grayscale = Math.round(data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114);
        currentFrame[pixel] = grayscale;
      }

      if (previousFrameRef.current) {
        for (let index = 0; index < currentFrame.length; index += 1) {
          totalDelta += Math.abs(currentFrame[index] - previousFrameRef.current[index]);
        }

        const score = totalDelta / currentFrame.length;
        setMotionScore(score);

        if (phaseRef.current !== 'active') {
          noiseFloorRef.current = noiseFloorRef.current === 0 ? score : noiseFloorRef.current * 0.9 + score * 0.1;
        }

        const threshold = Math.max(MOTION_THRESHOLD, noiseFloorRef.current * 1.8 + 4);

        if (sessionRef.current && phaseRef.current === 'active' && promptRef.current) {
          const elapsed = performance.now() - startTimeRef.current;
          if (elapsed >= MIN_REACTION_MS && score >= threshold) {
            motionStreakRef.current += 1;
            if (motionStreakRef.current >= MOTION_STREAK_REQUIRED) {
              finishTrial(promptRef.current.expectsMotion ? 'hit' : 'false-alarm', elapsed, score);
            }
          } else if (elapsed >= MIN_REACTION_MS) {
            motionStreakRef.current = 0;
          }
        }
      } else {
        setMotionScore(0);
      }

      previousFrameRef.current = currentFrame;
      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, [cameraState, finishTrial]);

  useEffect(() => {
    return () => {
      stopSession();
      clearSessionTimers();
      stopCamera();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, [clearSessionTimers, stopCamera, stopSession]);

  return {
    videoRef,
    canvasRef,
    cameraState,
    cameraError,
    sessionPhase,
    currentPrompt,
    motionScore,
    results,
    trialsPerSession: TRIALS_PER_SESSION,
    startSession,
    stopSession,
    resetSession,
  };
}
