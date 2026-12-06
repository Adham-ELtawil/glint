/** Child Section Helper for home-screen cards. */

import { HomeSection } from "../ui/home";
import { LibraryVideo } from "./library";

export interface ChildSections {
  child?: string | null;
  hasChildren?: boolean;
  showRemove?: boolean;
}

export function splitByChild(
  section: HomeSection,
): { child: string | null; videos: LibraryVideo[] }[] {
  const top: LibraryVideo[] = [];
  const groups = new Map<string, LibraryVideo[]>();
  for (const video of section.videos) {
    if (!video.subfolder) top.push(video);
    else {
      const group = groups.get(video.subfolder);
      if (group) group.push(video);
      else groups.set(video.subfolder, [video]);
    }
  }
  const children = [...groups.entries()]
    .sort(([a], [b]) =>
      a.localeCompare(b, undefined, {
        numeric: true,
        sensitivity: "base",
      }),
    )
    .map(([child, videos]) => ({ child, videos }));
  if (top.length === 0) return children;
  return [{ child: null, videos: top }, ...children];
}
