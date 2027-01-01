// Chapter music: Web Audio loop between the README loop points. Preference is
// best-effort device convenience like ui/lastPlayedCity.ts, never game state.
import chapterLoopUrl from "../assets/audio/west-end-loop.mp3";

export const CHAPTER_MUSIC_LOOP_START_SECONDS = 1;
export const CHAPTER_MUSIC_LOOP_END_SECONDS = 101;
export const CHAPTER_MUSIC_STORAGE_KEY = "caelum.chapterMusicEnabled";

type AudioContextConstructor = new () => AudioContext;

export interface ChapterMusicOptions {
  audioUrl?: string;
  loopStartSeconds?: number;
  loopEndSeconds?: number;
  /** Test seam for a fake AudioContext; production uses the browser global. */
  createAudioContext?: () => AudioContext | null;
  /** Test seam for the bundled audio fetch; production uses global fetch. */
  fetchAudio?: (url: string) => Promise<ArrayBuffer>;
}

export interface ChapterMusic {
  /** Host tells the module whether a chapter's city is on screen. */
  setActive: (active: boolean) => void;
  /** Create/resume audio inside the click that opens a chapter city so the
   *  browser's autoplay gesture still covers the later async activation. */
  prime: () => void;
  isEnabled: () => boolean;
  setEnabled: (enabled: boolean) => void;
  toggle: () => boolean;
  dispose: () => void;
}

function readMusicEnabled(): boolean {
  try {
    return (
      globalThis.localStorage.getItem(CHAPTER_MUSIC_STORAGE_KEY) !== "false"
    );
  } catch {
    return true;
  }
}

function writeMusicEnabled(enabled: boolean): void {
  try {
    globalThis.localStorage.setItem(CHAPTER_MUSIC_STORAGE_KEY, String(enabled));
  } catch {
    // Storage unavailable: the in-memory choice still drives this session.
  }
}

function defaultCreateAudioContext(): AudioContext | null {
  const scope = globalThis as typeof globalThis & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  const Constructor = scope.AudioContext ?? scope.webkitAudioContext;
  if (Constructor === undefined) return null;
  try {
    return new Constructor();
  } catch {
    return null;
  }
}

async function defaultFetchAudio(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Chapter music fetch failed: ${response.status}`);
  }
  return response.arrayBuffer();
}

export function createChapterMusic(
  options: ChapterMusicOptions = {},
): ChapterMusic {
  const audioUrl = options.audioUrl ?? chapterLoopUrl;
  const loopStart =
    options.loopStartSeconds ?? CHAPTER_MUSIC_LOOP_START_SECONDS;
  const loopEnd = options.loopEndSeconds ?? CHAPTER_MUSIC_LOOP_END_SECONDS;
  const createAudioContext =
    options.createAudioContext ?? defaultCreateAudioContext;
  const fetchAudio = options.fetchAudio ?? defaultFetchAudio;

  let enabled = readMusicEnabled();
  let active = false;
  let disposed = false;
  let context: AudioContext | null = null;
  let decodedBuffer: AudioBuffer | null = null;
  let loadPromise: Promise<AudioBuffer | null> | null = null;
  let source: AudioBufferSourceNode | null = null;
  let playbackToken = 0;

  function stopSource(): void {
    const current = source;
    source = null;
    if (current === null) return;
    try {
      current.stop();
    } catch {
      // Source already ended or was never started.
    }
    try {
      current.disconnect();
    } catch {
      // Already disconnected.
    }
  }

  function stopPlayback(): void {
    playbackToken += 1;
    stopSource();
    if (context !== null && context.state === "running") {
      try {
        void Promise.resolve(context.suspend()).catch(() => {});
      } catch {
        // A closed or suspended context stays silent.
      }
    }
  }

  function loadBuffer(audioContext: AudioContext): Promise<AudioBuffer | null> {
    if (decodedBuffer !== null) return Promise.resolve(decodedBuffer);
    if (loadPromise !== null) return loadPromise;
    loadPromise = (async () => {
      try {
        const data = await fetchAudio(audioUrl);
        const buffer = await audioContext.decodeAudioData(data);
        decodedBuffer = buffer;
        return buffer;
      } catch {
        // Fetch, decode or playback failure leaves the game silent. The next
        // activation may retry: a transient network or decode failure is not a
        // permanent negative cache.
        loadPromise = null;
        return null;
      }
    })();
    return loadPromise;
  }

  function ensureContext(): AudioContext | null {
    if (context === null) {
      context = createAudioContext();
    }
    return context;
  }

  function prime(): void {
    if (!enabled || disposed) return;
    const audioContext = ensureContext();
    if (audioContext === null || audioContext.state === "running") return;
    try {
      void Promise.resolve(audioContext.resume()).catch(() => {});
    } catch {
      // A blocked or unavailable context simply leaves the game silent.
    }
  }

  async function play(): Promise<void> {
    if (!enabled || !active || disposed) return;
    const token = ++playbackToken;
    if (source !== null) return;
    const audioContext = ensureContext();
    if (audioContext === null) return;
    if (audioContext.state !== "running") {
      try {
        await audioContext.resume();
      } catch {
        return;
      }
      if (token !== playbackToken || !enabled || !active || disposed) return;
    }
    const buffer = await loadBuffer(audioContext);
    if (
      buffer === null ||
      token !== playbackToken ||
      !enabled ||
      !active ||
      disposed
    ) {
      return;
    }
    try {
      const next = audioContext.createBufferSource();
      next.buffer = buffer;
      next.loop = true;
      next.loopStart = loopStart;
      next.loopEnd = loopEnd;
      next.connect(audioContext.destination);
      next.start(0, loopStart);
      source = next;
    } catch {
      stopSource();
    }
  }

  function setActive(next: boolean): void {
    if (next === active) return;
    active = next;
    if (active) {
      void play();
    } else {
      stopPlayback();
    }
  }

  function setEnabled(next: boolean): void {
    if (next === enabled) return;
    enabled = next;
    writeMusicEnabled(enabled);
    if (!enabled) {
      stopPlayback();
    } else if (active) {
      void play();
    }
  }

  return {
    setActive,
    prime,
    isEnabled: () => enabled,
    setEnabled,
    toggle: () => {
      setEnabled(!enabled);
      return enabled;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      active = false;
      stopPlayback();
      const closing = context;
      context = null;
      if (closing !== null) {
        try {
          void Promise.resolve(closing.close()).catch(() => {});
        } catch {
          // Already closed.
        }
      }
    },
  };
}
