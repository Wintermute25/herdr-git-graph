import { basename, displayPath, normalize } from "./paths.js";
import { collectMasterAddresses, sortItemsWithMasters } from "./master.js";
import { cleanTitle } from "./agentstate.js";
import { isRemovedFolder, pickFolder } from "./folder.js";

export function spaceFolder(space, allPanes = []) {
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
  return pickFolder(allPanes.filter(pane => tabs.has(pane.tab) && pane.cwd).map(pane => pane.cwd), space.folder);
}

export function normalizeFolder(folder, machine, homeDir = "") {
  if (machine) return normalize(folder);
  return normalize(folder, homeDir) || normalize(homeDir);
}

function configEntry(entry) {
  return entry && typeof entry === "object" && !Array.isArray(entry) ? entry : null;
}

export function overrideFor(project, config = {}, homeDir = "") {
  const names = [];
  if (project.machine) {
    names.push(`${project.machine}:${project.rootPath}`, project.key, project.baseName);
  } else {
    if (project.rootPath) names.push(project.rootPath, displayPath(project.rootPath, homeDir));
    if (project.key) names.push(project.key);
    if (project.baseName) names.push(project.baseName);
  }
  const entries = names.filter(Boolean).map(name => configEntry(config?.[name])).filter(Boolean);
  return entries.length ? Object.assign({}, ...entries.reverse()) : null;
}

export function branchVisible(branch) {
  return Boolean(branch) && branch !== "main" && branch !== "master";
}

function relativeToRoot(cwd, root) {
  if (!root || root === cwd) return "";
  if (root === "/") return cwd;
  if (cwd.startsWith(root + "/")) return cwd.slice(root.length + 1);
  const from = root.split("/").filter(Boolean);
  const to = cwd.split("/").filter(Boolean);
  let same = 0;
  while (same < from.length && same < to.length && from[same] === to[same]) same++;
  return [...Array(from.length - same).fill(".."), ...to.slice(same)].join("/") || ".";
}

export function terminalLabel(pane, projectRootPath, homeDir = "") {
  if (pane?.name) return pane.name;
  const programName = pane?.program?.name || pane?.program?.key || "Terminal";
  if (!pane?.program?.shell) return cleanTitle(pane?.title) || programName;
  const cwd = normalize(pane?.cwd ?? "", homeDir);
  if (!cwd || isRemovedFolder(pane.cwd)) return programName;
  const root = normalize(projectRootPath ?? "", homeDir);
  if (!root || cwd === root) return programName;
  return relativeToRoot(cwd, root) || programName;
}

function paneMaps(allPanes) {
  const paneIndex = new Map(allPanes.map((pane, index) => [pane.pane, index]));
  const paneById = new Map(allPanes.map(pane => [pane.pane, pane]));
  const paneByTerminal = new Map(allPanes.filter(pane => pane.terminal).map(pane => [pane.terminal, pane]));
  return { paneIndex, paneById, paneByTerminal };
}

function itemsForSpace(space, allPanes, spaceAgents, masterSet, maps) {
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
  const tabIndex = new Map((space.tabs ?? []).map((tab, index) => [tab.id, tab.index ?? index]));
  const agentPanes = new Set(spaceAgents.map(agent => agent.pane));
  const agentTerminals = new Set(spaceAgents.map(agent => agent.address));
  const items = [];
  for (const agent of spaceAgents) {
    const pane = maps.paneById.get(agent.pane) ?? maps.paneByTerminal.get(agent.address) ?? null;
    items.push({
      kind: "agent",
      agent,
      branch: pane?.branch || null,
      removed: isRemovedFolder(pane?.cwd),
      master: masterSet?.has(agent.address) ?? false,
      sort: [tabIndex.get(agent.tab) ?? agent.tab_index ?? 0, maps.paneIndex.get(agent.pane) ?? 0],
    });
  }
  for (const pane of allPanes) {
    if (!pane.terminal || !tabs.has(pane.tab)) continue;
    if (agentPanes.has(pane.pane) || agentTerminals.has(pane.terminal)) continue;
    items.push({
      kind: "terminal",
      pane,
      space,
      branch: pane.branch || null,
      removed: isRemovedFolder(pane.cwd),
      master: masterSet?.has(pane.terminal) ?? false,
      sort: [tabIndex.get(pane.tab) ?? 0, maps.paneIndex.get(pane.pane) ?? 0],
    });
  }
  items.sort((a, b) => a.sort[0] - b.sort[0] || a.sort[1] - b.sort[1]);
  return sortItemsWithMasters(items, masterSet);
}

function rootValue(roots, key, fallback) {
  if (typeof roots === "function") return roots(key) ?? fallback;
  if (roots instanceof Map) return roots.get(key) ?? roots.get(fallback) ?? fallback;
  if (roots && typeof roots === "object") return roots[key] ?? roots[fallback] ?? fallback;
  return fallback;
}

export function buildProjects({
  spaces = [],
  panes = [],
  agents = [],
  terminals = [],
  roots = {},
  overrides = {},
  home: homeDir = "",
} = {}) {
  const allPanes = panes ?? [];
  const masterSet = collectMasterAddresses(terminals ?? []);
  const bySpace = new Map();
  for (const agent of agents ?? []) {
    if (!bySpace.has(agent.space)) bySpace.set(agent.space, []);
    bySpace.get(agent.space).push(agent);
  }
  const maps = paneMaps(allPanes);
  const config = typeof overrides === "function" ? {} : overrides ?? {};
  const projects = [];
  for (const space of spaces ?? []) {
    const folder = spaceFolder(space, allPanes);
    const remote = Boolean(space.machine);
    const actual = normalizeFolder(folder, space.machine, homeDir);
    const key = `${space.machine || ""}:${actual}`;
    const rootPath = rootValue(roots, key, actual);
    const baseName =
      folder === "~" || rootPath === "~" || (!remote && normalize(rootPath, homeDir) === normalize(homeDir))
        ? "~"
        : basename(rootPath, remote ? "" : homeDir) || basename(folder, remote ? "" : homeDir) || space.name;
    const items = itemsForSpace(space, allPanes, bySpace.get(space.id) ?? [], masterSet, maps);
    const project = {
      key: space.id,
      machine: space.machine ?? null,
      rootPath,
      folder,
      spaces: [space],
      items,
      primary: space,
      name: "",
      baseName,
      displayPath: remote ? String(rootPath ?? "") : displayPath(rootPath, homeDir),
    };
    const override = typeof overrides === "function" ? overrides(project) : overrideFor(project, config, homeDir);
    project.override = override ?? null;
    project.name = space.named ? space.name : override?.name ? String(override.name) : baseName || space.name;
    projects.push(project);
  }
  return projects;
}
