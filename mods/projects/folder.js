const REMOVED = / \(deleted\)$/;
const TRASH = /^(.+?)[\\/]\.git[\\/]wt[\\/]trash[\\/]/;

export function isRemovedFolder(path) {
  const value = String(path ?? "");
  return REMOVED.test(value) || TRASH.test(value);
}

export function liveFolder(path) {
  const value = String(path ?? "");
  const repo = TRASH.exec(value);
  if (repo) return repo[1];
  return REMOVED.test(value) ? "" : value;
}

export function pickFolder(paths, fallback = "") {
  for (const path of [...paths, fallback]) {
    const live = liveFolder(path);
    if (live) return live;
  }
  return String(paths.find(Boolean) ?? "").replace(REMOVED, "");
}
