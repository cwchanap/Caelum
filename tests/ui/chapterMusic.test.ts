import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAPTER_MUSIC_LOOP_END_SECONDS,
  CHAPTER_MUSIC_LOOP_START_SECONDS,
  CHAPTER_MUSIC_STORAGE_KEY,
  createChapterMusic,
  type ChapterMusicOptions,
} from "../../src/audio/chapterMusic";

const localStorageMap = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    get length() {
      return localStorageMap.size;
    },
    clear: () => localStorageMap.clear(),
    getItem: (key: string) => localStorageMap.get(key) ?? null,
    key: (index: number) => [...localStorageMap.keys()][index] ?? null,
    removeItem: (key: string) => void localStorageMap.delete(key),
    setItem: (key: string, value: string) =>
      void localStorageMap.set(key, String(value)),
  } satisfies Storage,
  configurable: true,
});

class FakeBufferSource {
  buffer: AudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  connected: unknown[] = [];
  connect = vi.fn((node: unknown) => {
    this.connected.push(node);
  });
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

class FakeAudioContext {
  state: AudioContextState = "suspended";
  destination = { kind: "destination" };
  decodeAudioData = vi.fn(async (_data: ArrayBuffer) => this.buffer);
  resume = vi.fn(async () => {
    this.state = "running";
  });
  suspend = vi.fn(async () => {
    this.state = "suspended";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  sources: FakeBufferSource[] = [];
  buffer = { duration: 1 } as AudioBuffer;

  createBufferSource(): FakeBufferSource {
    const source = new FakeBufferSource();
    this.sources.push(source);
    return source;
  }
}

function fakeAudio() {
  const contexts: FakeAudioContext[] = [];
  const fetchAudio = vi.fn(async () => new ArrayBuffer(8));
  const options = (): ChapterMusicOptions => ({
    audioUrl: "chapter.wav",
    createAudioContext: () => {
      const context = new FakeAudioContext();
      contexts.push(context);
      return context as unknown as AudioContext;
    },
    fetchAudio,
  });
  return { contexts, fetchAudio, options };
}

describe("chapterMusic", () => {
  beforeEach(() => localStorageMap.clear());

  it("decodes the bundled file and loops it between the README loop points", async () => {
    const { contexts, fetchAudio, options } = fakeAudio();
    const music = createChapterMusic(options());
    music.setActive(true);

    await vi.waitFor(() => expect(contexts[0]?.sources).toHaveLength(1));
    const context = contexts[0]!;
    expect(fetchAudio).toHaveBeenCalledWith("chapter.wav");
    expect(context.decodeAudioData).toHaveBeenCalledTimes(1);
    const source = context.sources[0]!;
    expect(source.loop).toBe(true);
    expect(source.loopStart).toBe(CHAPTER_MUSIC_LOOP_START_SECONDS);
    expect(source.loopEnd).toBe(CHAPTER_MUSIC_LOOP_END_SECONDS);
    expect(source.buffer).toBe(context.buffer);
    expect(source.connect).toHaveBeenCalledWith(context.destination);
    expect(source.start).toHaveBeenCalledWith(
      0,
      CHAPTER_MUSIC_LOOP_START_SECONDS,
    );
    expect(context.resume).toHaveBeenCalled();

    music.setActive(false);
    expect(source.stop).toHaveBeenCalledTimes(1);
    music.setActive(true);
    await vi.waitFor(() => expect(context.sources).toHaveLength(2));
    expect(context.decodeAudioData).toHaveBeenCalledTimes(1);
    music.dispose();
  });

  it("keeps the README loop points in step with the module constants", () => {
    const readSource = (path: string): string =>
      readFileSync(new URL(path, import.meta.url), "utf8");
    const readme = readSource("../../src/assets/audio/README.md");
    const start = readme.match(/`loopStart` to \*\*([\d.]+) s\*\*/);
    const end = readme.match(/`loopEnd` to \*\*([\d.]+) s\*\*/);
    expect(start).not.toBeNull();
    expect(end).not.toBeNull();
    expect(Number(start?.[1])).toBe(CHAPTER_MUSIC_LOOP_START_SECONDS);
    expect(Number(end?.[1])).toBe(CHAPTER_MUSIC_LOOP_END_SECONDS);
    expect(readme).toContain("west-end-loop.mp3");
  });

  it("remembers an off choice across a reload and starts again when toggled on", async () => {
    const first = fakeAudio();
    const firstMusic = createChapterMusic(first.options());
    firstMusic.setActive(true);
    await vi.waitFor(() => expect(first.contexts[0]?.sources).toHaveLength(1));
    firstMusic.setEnabled(false);
    expect(firstMusic.isEnabled()).toBe(false);
    expect(localStorageMap.get(CHAPTER_MUSIC_STORAGE_KEY)).toBe("false");
    expect(first.contexts[0]?.sources[0]?.stop).toHaveBeenCalled();

    const reloaded = fakeAudio();
    const reloadedMusic = createChapterMusic(reloaded.options());
    expect(reloadedMusic.isEnabled()).toBe(false);
    reloadedMusic.setActive(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(reloaded.contexts).toHaveLength(0);

    expect(reloadedMusic.toggle()).toBe(true);
    await vi.waitFor(() =>
      expect(reloaded.contexts[0]?.sources).toHaveLength(1),
    );
    expect(localStorageMap.get(CHAPTER_MUSIC_STORAGE_KEY)).toBe("true");
    expect(reloadedMusic.isEnabled()).toBe(true);
    firstMusic.dispose();
    reloadedMusic.dispose();
  });

  it("primes the AudioContext inside the opening click before the city is active", async () => {
    const { contexts, options } = fakeAudio();
    const music = createChapterMusic(options());
    music.prime();
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.resume).toHaveBeenCalledTimes(1);
    expect(contexts[0]?.sources).toHaveLength(0);

    music.setActive(true);
    await vi.waitFor(() => expect(contexts[0]?.sources).toHaveLength(1));
    expect(contexts).toHaveLength(1);
    music.dispose();
  });

  it("stays silent and reports no error when the audio cannot be decoded or played", async () => {
    const { options, fetchAudio } = fakeAudio();
    const originalOptions = options();
    const context = new FakeAudioContext();
    context.decodeAudioData.mockRejectedValue(new Error("bad audio"));
    const failing = createChapterMusic({
      ...originalOptions,
      createAudioContext: () => context as unknown as AudioContext,
    });
    failing.setActive(true);
    await vi.waitFor(() => expect(context.decodeAudioData).toHaveBeenCalled());
    await Promise.resolve();
    expect(context.sources).toHaveLength(0);
    failing.dispose();

    const noContext = createChapterMusic({
      ...originalOptions,
      createAudioContext: () => null,
    });
    expect(() => {
      noContext.setActive(true);
      noContext.dispose();
    }).not.toThrow();
    expect(fetchAudio).toHaveBeenCalledTimes(1);
  });

  it("stays silent when fetching the audio file fails", async () => {
    const { options, fetchAudio } = fakeAudio();
    fetchAudio.mockRejectedValue(new Error("network down"));
    const context = new FakeAudioContext();
    const music = createChapterMusic({
      ...options(),
      createAudioContext: () => context as unknown as AudioContext,
    });
    music.setActive(true);
    await vi.waitFor(() => expect(fetchAudio).toHaveBeenCalled());
    await Promise.resolve();
    expect(context.sources).toHaveLength(0);
    music.dispose();
  });

  it("retries a transient fetch failure when music is activated again", async () => {
    const { options, fetchAudio } = fakeAudio();
    fetchAudio.mockRejectedValueOnce(new Error("network down"));
    const context = new FakeAudioContext();
    const music = createChapterMusic({
      ...options(),
      createAudioContext: () => context as unknown as AudioContext,
    });
    music.setActive(true);
    await vi.waitFor(() => expect(fetchAudio).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(context.sources).toHaveLength(0);

    music.setActive(false);
    music.setActive(true);
    await vi.waitFor(() => expect(context.sources).toHaveLength(1));
    expect(fetchAudio).toHaveBeenCalledTimes(2);
    music.dispose();
  });
});
