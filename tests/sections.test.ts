import { describe, expect, it } from "vitest";
import { LibraryVideo } from "../src/home/library";
import { HomeSection } from "../src/ui/home";
import { splitByChild } from "../src/home/sections";

function createVideo(
  filename: string,
  subfolder: string,
): LibraryVideo {
  return {
    path: `${filename}`,
    filename,
    subfolder,
    size: 1024,
    modifiedMs: 0,
  } as LibraryVideo;
}

export const multipleVideos: LibraryVideo[] = [
  createVideo("a.mp4", ""),
  createVideo("b.mp4", "Animations"),
  createVideo("c.mp4", "Animations/Season 1"),
  createVideo("d.mp4", "Movies"),
  createVideo("e.mp4", "Movies/Action"),
];

describe("splitByChild", () => {
  const section = { videos: multipleVideos } as HomeSection;

  it("keeps root videos in the root section", () => {
    const result = splitByChild(section);
    const root = result.find((group) => group.child === null);
    expect(root?.videos.map((video) => video.filename)).toEqual(["a.mp4"]);
  });

  it("groups videos by their first subfolder", () => {
    const result = splitByChild(section);
    expect(result.map((group) => group.child)).toEqual([
      null,
      "Animations",
      "Movies",
    ]);
  });

  it("includes nested videos in their first-level parent group", () => {
    const result = splitByChild(section);
    const Animations = result.find((group) => group.child === "Animations");
    const movies = result.find((group) => group.child === "Movies");
    expect(Animations?.videos.map((video) => video.filename)).toEqual([
      "b.mp4",
      "c.mp4",
    ]);
    expect(movies?.videos.map((video) => video.filename)).toEqual([
      "d.mp4",
      "e.mp4",
    ]);
  });

  it("does not create separate sections for nested folders", () => {
    const result = splitByChild(section);
    expect(result.some(
      (group) => group.child === "Animations/Season 1",
    )).toBe(false);
    expect(result.some(
      (group) => group.child === "Movies/Action",
    )).toBe(false);
  });

  it("keeps all fixture videos without losing or duplicating them", () => {
    const result = splitByChild(section);
    const actual = result.flatMap((group) => group.videos);
    expect(actual).toHaveLength(multipleVideos.length);
    expect(actual.map((video) => video.filename).sort()).toEqual(
      multipleVideos.map((video) => video.filename).sort(),
    );
  });
});