import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(
  /\r\n/g,
  "\n",
);

describe("styles", () => {
  it("lets the hidden attribute win over component display rules", () => {
    // Toasts, pills and menus set `display: flex` on their class and rely on
    // `hidden` alone to disappear (an empty home toast once showed as a white box).
    expect(css).toMatch(/(^|\n)\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  });
});

function block(selector: string): string {
  const pattern = new RegExp(`\\${selector} \\{([^}]*)\\}`, "g");
  return [...css.matchAll(pattern)].map((match) => match[1]).join("\n");
}

describe("editor deleted parts", () => {
  it("covers the full strip height with the same 70% black wash", () => {
    const dim = block(".edit-dim");
    expect(dim).toContain("top: 0;");
    expect(dim).toContain("bottom: 0;");
    expect(dim).toContain("background: rgba(0, 0, 0, 0.7);");
    const cut = block(".edit-cut");
    expect(cut).toContain("top: 32px;");
    expect(cut).toContain("bottom: 8px;");
    expect(cut).toContain("background: rgba(0, 0, 0, 0.7);");
  });

  it("adds a red tint and a thin red line to deleted middles", () => {
    expect(block(".edit-cut-deleted")).toContain("rgba(255, 60, 60, 0.22)");
    expect(block(".edit-cut-deleted")).toContain("rgba(0, 0, 0, 0.7)");
    const line = block(".edit-cut-deleted::after");
    expect(line).toContain("height: 2px;");
    expect(line).toContain("background: rgba(255, 80, 80, 0.95);");
    expect(block(".edit-cut-label")).toContain("color: #fff;");
  });

  it("keeps split marks as 2 px white lines above the washes", () => {
    const tick = block(".edit-tick");
    expect(tick).toContain("width: 2px;");
    expect(tick).toContain("background: #fff;");
    expect(tick).toContain("top: 32px;");
    expect(tick).toContain("bottom: 8px;");
    expect(block(".edit-markers")).toContain("z-index: 2;");
    expect(block(".edit-cuts")).toContain("z-index: 1;");
  });
});

describe("editor handle time labels", () => {
  it("puts the labels in a lane above the filmstrip and the handles", () => {
    expect(block(".edit-timeline")).toContain("height: 100px;");
    expect(block(".edit-strip")).toContain("inset: 32px 0 8px;");
    const tip = block(".edit-tip");
    expect(tip).toContain("top: 4px;");
    expect(tip).toContain("transform: translateX(-50%);");
    expect(tip).not.toContain("bottom:");
    const handle = block(".edit-handle");
    expect(handle).toContain("top: 28px;");
    expect(handle).toContain("bottom: 4px;");
  });

  it("keeps dimming over the full filmstrip height", () => {
    const dim = block(".edit-dim");
    expect(dim).toContain("top: 0;");
    expect(dim).toContain("bottom: 0;");
  });
});

describe("editor filmstrip loading", () => {
  it("shows a moving shimmer that never blocks the strip", () => {
    const loading = block(".edit-strip-loading");
    expect(loading).toContain("animation: shimmer 1.3s linear infinite;");
    expect(loading).toContain("pointer-events: none;");
  });
});

describe("editor tool actions", () => {
  it("gives all tools the same normal style with a hover style, never a white active pill", () => {
    const tool = block(".edit-tool");
    expect(tool).toContain("background: rgba(255, 255, 255, 0.08);");
    expect(tool).toContain("color: #fff;");
    expect(block(".edit-tool:hover")).toContain("background: rgba(255, 255, 255, 0.16);");
    expect(block(".edit-tool.is-active")).toBe("");
    expect(css).not.toContain(".edit-tool.is-active");
  });
});

describe("editor preview layout", () => {
  it("fits the video slot between the measured Edit header and panel", () => {
    const slot = block(".player.is-editing .video-slot");
    expect(slot).toContain("top: var(--edit-header-height, 56px);");
    expect(slot).toContain("bottom: var(--edit-panel-height, 0px);");
    expect(slot).toContain("left: 0;");
    expect(slot).toContain("right: 0;");
    expect(slot).toContain("width: 100%;");
    expect(slot).toContain("height: auto;");
  });

  it("keeps the whole frame visible inside the shrunken slot, never cropped", () => {
    const video = block(".player.is-editing .video");
    expect(video).toContain("inset: 0;");
    expect(video).toContain("width: 100%;");
    expect(video).toContain("height: 100%;");
    expect(video).toContain("object-fit: contain;");
    // The filmstrip thumbnails keep their own fit; only the preview is contain.
    expect(block(".edit-frames img")).toContain("object-fit: cover;");
  });

  it("leaves the normal full-player video rule untouched outside Edit", () => {
    expect(css).toContain(
      ".video-slot,\n.video {\n  inset: 0;\n  width: 100%;\n  height: 100%;\n}",
    );
  });

  it("keeps the stage time and captions inside the visible picture in Edit", () => {
    expect(block(".player.is-editing .edit-stage-time")).toContain(
      "bottom: calc(var(--edit-panel-height, 0px) + 12px);",
    );
    expect(css).toContain(
      ".player.is-editing video::-webkit-media-text-track-container {\n  transform: none;\n}",
    );
  });
});
