export function machineConnected(state, layout = "ready") {
  if (state === "connected") return layout !== "unavailable";
  if (state === null || state === undefined) return layout === "ready";
  return false;
}

export function machineStateText(state, layout = "ready") {
  if (state === "unreachable") return "offline";
  if (state === "needs_login") return "needs login";
  if (state === "connected") return layout === "unavailable" ? "offline" : null;
  if (state === "connecting" || !state) return layout === "unavailable" ? "offline" : "connecting";
  if (layout === "loading") return "connecting";
  return String(state).replace(/_/g, " ");
}

export function remoteMachineNames({ core = [], projects = [] } = {}) {
  const names = new Set();
  for (const machine of core ?? []) {
    if (machine?.name && !machine.temporary) names.add(machine.name);
  }
  for (const project of projects ?? []) {
    if (project?.machine) names.add(project.machine);
  }
  return [...names].sort((a, b) => String(a).localeCompare(String(b)));
}

function machineInfo(machine, coreByName, layoutByName) {
  if (!machine) {
    const layoutEntry = layoutByName.get(null) ?? layoutByName.get(undefined) ?? layoutByName.get("null");
    return {
      machine: null,
      title: "This computer",
      connected: true,
      state: "connected",
      stateText: null,
      why: null,
      layout: layoutEntry?.layout ?? "ready",
    };
  }
  const entry = coreByName.get(machine) ?? null;
  const layoutEntry = layoutByName.get(machine) ?? null;
  const layout = layoutEntry?.layout ?? (entry ? "unavailable" : "loading");
  const state = entry?.state ?? null;
  const connected = machineConnected(state, layout);
  return {
    machine,
    title: machine,
    connected,
    state,
    stateText: connected ? null : machineStateText(state, layout),
    why: entry?.why ?? null,
    layout,
  };
}

export function machineGroups({ layouts = [], core = [], projects = [] } = {}) {
  const coreByName = new Map();
  for (const machine of core ?? []) {
    if (!machine?.name || machine.temporary) continue;
    coreByName.set(machine.name, machine);
  }
  const layoutByName = new Map();
  for (const machine of layouts ?? []) {
    if (!machine) continue;
    layoutByName.set(machine.name ?? null, machine);
  }
  const remotes = remoteMachineNames({ core, projects });
  const hasHeaders = remotes.length > 0;
  const groups = [];
  const localProjects = (projects ?? []).filter(project => !project.machine);
  if (!hasHeaders && !localProjects.length) return [];
  groups.push({ ...machineInfo(null, coreByName, layoutByName), projects: localProjects });
  for (const machine of remotes) {
    const mine = (projects ?? []).filter(project => project.machine === machine);
    groups.push({ ...machineInfo(machine, coreByName, layoutByName), projects: mine });
  }
  return groups;
}
