import { pickFolder } from "./folder.js";

export function spaceFolder(space, allPanes) {
  if (!space) return "";
  const tabs = space.tabs ?? [];
  const tabIds = new Set(tabs.map(tab => tab.id));
  const activeTab = tabs.find(tab => tab.active)?.id;
  const own = allPanes.filter(pane => pane.cwd && tabIds.has(pane.tab));
  const shown = own.filter(pane => pane.tab === activeTab);
  const focused = shown.filter(pane => pane.focused);
  return pickFolder([...focused, ...shown, ...own].map(pane => pane.cwd), space.folder);
}
