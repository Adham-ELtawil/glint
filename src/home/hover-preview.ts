export const HOVER_DELAY_MS = 500;
const CLIP_SECONDS = 4;

export function previewKind(filename: string, available: boolean): "native" | "static" {
  return available && /\.(mp4|m4v|webm)$/i.test(filename) ? "native" : "static";
}

export function previewClip(duration: number): { start: number; end: number } | null {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const start = duration * 0.2;
  return { start, end: Math.min(duration, start + CLIP_SECONDS) };
}

export class HoverPreview<T> {
  private current: {
    target: T;
    controller: AbortController;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  enter(target: T, start: (signal: AbortSignal) => void): void {
    if (this.current?.target === target) return;
    this.leave();
    const controller = new AbortController();
    const timer = setTimeout(() => start(controller.signal), HOVER_DELAY_MS);
    this.current = { target, controller, timer };
  }

  leave(target?: T): void {
    const current = this.current;
    if (!current || (target !== undefined && current.target !== target)) return;
    this.current = null;
    clearTimeout(current.timer);
    current.controller.abort();
  }
}
