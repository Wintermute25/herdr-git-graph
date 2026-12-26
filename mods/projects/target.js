export function spaceFolder(space, allPanes) {
  if (!space) return "";
  const tabs = space.tabs ?? [];
  const tabIds = new Set(tabs.map(tab => tab.id));
  const activeTab = tabs.find(tab => tab.active)?.id;
  const own = allPanes.filter(pane => pane.cwd && tabIds.has(pane.tab));
  const shown = own.filter(pane => pane.tab === activeTab);
  const pane = shown.find(item => item.focused) ?? shown[0] ?? own[0];
  return pane?.cwd || space.folder || "";
}
