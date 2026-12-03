/** Child Section Helper for home-screen cards. */

import { HomeSection } from "../ui/home";
import { LibraryVideo } from "./library";

export interface ChildSections {
	child?: string | null;
	hasChildren?: boolean;
}

export function splitByChild(section: HomeSection): { child: string | null; videos: LibraryVideo[] }[] {
  const top: LibraryVideo[] = [];
  const groups = new Map<string, LibraryVideo[]>();
  for (const video of section.videos) {
    const child = video.subfolder.split(/[\\/]/).filter(Boolean)[0];
    if (!child) top.push(video);
    else (groups.get(child) ?? groups.set(child, []).get(child)!).push(video);
  }
  // Sort video order with number, i suggest add option order video library type later.
  const children = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))
    .map(([child, videos]) => ({ child, videos }));
  return [{ child: null, videos: top }, ...children];
}