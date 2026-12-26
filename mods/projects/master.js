export const MASTER_TEMPLATES = new Set(["master", "master-agy", "master-codex"]);

export const MASTER_SKILL = ".agents/skills/herdr-master/SKILL.md";

export const MASTER_ACTIVATION_PROMPT =
  `Read ~/${MASTER_SKILL} and act as Herdr Master Agent in Support Mode. Run hc label $HC_TERMINAL_ID role=master and confirm ready.`;

export function isMasterTerminal(term) {
  return term?.labels?.role === "master" || MASTER_TEMPLATES.has(term?.template);
}

export function collectMasterAddresses(termList) {
  const addresses = new Set();
  for (const term of termList ?? []) {
    if (!isMasterTerminal(term)) continue;
    const address = term?.address || term?.id;
    if (address) addresses.add(address);
  }
  return addresses;
}

function itemAddress(item) {
  return item?.address || item?.terminal || item?.agent?.address || item?.pane?.terminal || "";
}

export function sortItemsWithMasters(items, masterSet) {
  const masters = [];
  const rest = [];
  for (const item of items ?? []) {
    if (masterSet?.has(itemAddress(item))) masters.push(item);
    else rest.push(item);
  }
  return [...masters, ...rest];
}

export async function toggleMasterRole(hcFn, address, isCurrentlyMaster) {
  if (isCurrentlyMaster) {
    await hcFn(["label", address, "role="]);
    return;
  }
  await hcFn(["label", address, "role=master"]);
  await hcFn(["send", address, MASTER_ACTIVATION_PROMPT]);
}
