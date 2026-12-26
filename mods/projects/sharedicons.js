import { hash } from "./paths.js";
import { overrideFor } from "./model.js";
import {
  MAX_ICON_BYTES,
  iconExtension,
  iconInConfig,
  iconKey,
  isCustomIconPath,
  parseConfigText,
  resetChosenIcon,
  withIcon,
  withoutIcon,
} from "./icons.js";
import { rasterizeSvgCommands, writeBase64Local } from "./logos.js";

const SHARED_KEY = "projects.sharedIcons";
const REFRESH_MS = 60000;
const CHUNK_BYTES = 96 * 1024;
const ARGS_BYTES = 1024 * 1024;

const READ_SCRIPT = [
  'app_home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}',
  'printf "%s\\n" "$HOME"',
  'printf "%s\\n" "$app_home"',
  'if [ -f "$app_home/projects.json" ]; then',
  '  base64 < "$app_home/projects.json" | tr -d "\\r\\n"',
  'fi',
  'printf "\\n"',
].join("\n");

const FETCH_SCRIPT = [
  'app_home=$1; icon=$2; max=$3',
  'src="$app_home/$icon"',
  'if [ ! -f "$src" ]; then printf "missing"; exit 4; fi',
  'size=$(wc -c < "$src" | tr -d "[:space:]")',
  'if [ -z "$size" ]; then printf "missing"; exit 4; fi',
  'if [ "$size" -gt "$max" ]; then printf "too_big"; exit 3; fi',
  'printf "ok\\n"',
  'base64 "$src" | tr -d "\\r\\n"',
].join("\n");

const UPLOAD_SCRIPT = [
  'app_home=$1; temp_name=$2; first=$3; shift 3',
  'dir="$app_home/data/projects-logos"',
  'mkdir -p "$dir" || { printf "write_failed"; exit 5; }',
  'tmp="$dir/$temp_name"',
  'if [ "$first" = "1" ]; then : > "$tmp" || { printf "write_failed"; exit 5; }; fi',
  'for part in "$@"; do',
  '  printf "%s" "$part" >> "$tmp" || { rm -f -- "$tmp"; printf "write_failed"; exit 5; }',
  'done',
  'printf "ok"',
].join("\n");

const CLEANUP_SCRIPT = [
  'app_home=$1; temp_name=$2',
  'rm -f -- "$app_home/data/projects-logos/$temp_name" >/dev/null 2>&1',
  'true',
].join("\n");

const COMMIT_SCRIPT = [
  'app_home=$1; temp_name=$2; icon_rel=$3; old_b64=$4; new_b64=$5; old_icon=$6',
  'dir="$app_home/data/projects-logos"',
  'tmp_b64="$dir/$temp_name"',
  'tmp_img="$dir/.tmp-$temp_name"',
  'config="$app_home/projects.json"',
  'tmp_cfg="$app_home/.projects.json.tmp-$$"',
  'cleanup() { rm -f -- "$tmp_b64" "$tmp_img" "$tmp_cfg"; }',
  'trap cleanup EXIT HUP INT TERM',
  'if [ ! -f "$tmp_b64" ]; then printf "failed"; exit 5; fi',
  'cur_b64=""',
  'if [ -f "$config" ]; then cur_b64=$(base64 < "$config" | tr -d "\\r\\n"); fi',
  'if [ "$cur_b64" != "$old_b64" ]; then printf "stale"; exit 0; fi',
  'printf "%s" "$new_b64" | base64 -d > "$tmp_cfg" || { printf "failed"; exit 5; }',
  'base64 -d < "$tmp_b64" > "$tmp_img" || { printf "failed"; exit 5; }',
  'mv -f -- "$tmp_img" "$app_home/$icon_rel" || { printf "failed"; exit 5; }',
  'if ! mv -f -- "$tmp_cfg" "$config"; then rm -f -- "$app_home/$icon_rel"; printf "failed"; exit 5; fi',
  'if [ -n "$old_icon" ]; then rm -f -- "$app_home/$old_icon"; fi',
  'printf "ok"',
].join("\n");

const CONFIG_SCRIPT = [
  'app_home=$1; old_b64=$2; new_b64=$3; old_icon=$4',
  'config="$app_home/projects.json"',
  'tmp="$app_home/.projects.json.tmp-$$"',
  'cleanup() { rm -f -- "$tmp"; }',
  'trap cleanup EXIT HUP INT TERM',
  'cur_b64=""',
  'if [ -f "$config" ]; then cur_b64=$(base64 < "$config" | tr -d "\\r\\n"); fi',
  'if [ "$cur_b64" != "$old_b64" ]; then printf "stale"; exit 0; fi',
  'printf "%s" "$new_b64" | base64 -d > "$tmp" || { printf "failed"; exit 5; }',
  'mv -f -- "$tmp" "$config" || { printf "failed"; exit 5; }',
  'if [ -n "$old_icon" ]; then rm -f -- "$app_home/$old_icon"; fi',
  'printf "ok"',
].join("\n");

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function joinHostPath(win, ...parts) {
  const sep = win ? "\\" : "/";
  return parts
    .filter(Boolean)
    .map((part, index) => {
      const value = String(part).replace(/[\\/]+/g, sep);
      return index === 0 ? value.replace(/[\\/]+$/, "") : value.replace(/^[\\/]+|[\\/]+$/g, "");
    })
    .join(sep);
}

function utf8Bytes(text) {
  const value = String(text ?? "");
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(value).length;
  if (typeof Buffer !== "undefined") return Buffer.byteLength(value, "utf8");
  return unescape(encodeURIComponent(value)).length;
}

function encodeBase64Text(text) {
  const value = String(text ?? "");
  if (typeof Buffer !== "undefined") return Buffer.from(value, "utf8").toString("base64");
  if (typeof btoa === "function") {
    const bytes = new TextEncoder().encode(value);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }
  throw new Error("base64 unavailable");
}

function validBase64(value) {
  const text = String(value ?? "");
  if (text.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return false;
  const pad = text.indexOf("=");
  return pad < 0 || pad >= text.length - 2;
}

function decodeBase64Text(value) {
  const text = String(value ?? "");
  if (!text) return "";
  if (!validBase64(text)) return null;
  try {
    if (typeof Buffer !== "undefined") return Buffer.from(text, "base64").toString("utf8");
    if (typeof atob === "function") {
      const binary = atob(text);
      const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
  } catch {
    return null;
  }
  return null;
}

function parseOwnerOutput(result) {
  if (!result || result.code !== 0) return null;
  const text = String(result.stdout ?? "");
  const first = text.indexOf("\n");
  if (first < 0) return null;
  const second = text.indexOf("\n", first + 1);
  if (second < 0) return null;
  const home = text.slice(0, first).replace(/\r$/, "");
  const appHome = text.slice(first + 1, second).replace(/\r$/, "");
  const configB64 = text.slice(second + 1).replace(/\s+/g, "");
  if (configB64 && !validBase64(configB64)) return null;
  const configText = decodeBase64Text(configB64);
  if (configText === null) return null;
  return { home, appHome, configB64, configText };
}

function acceptOwnerIcon(icon) {
  if (typeof icon !== "string" || !icon) return null;
  if (icon.startsWith("/") || /^[A-Za-z]:[\\/]/.test(icon)) return null;
  if (icon.includes("\\") || /[\u0000-\u001f\u007f-\u009f]/.test(icon)) return null;
  if (icon.split("/").includes("..")) return null;
  const ext = iconExtension(icon);
  return ext || null;
}

function isOwnSharedPath(path, machine, rootPath) {
  if (typeof path !== "string") return false;
  const prefix = `data/projects-logos/shared-${hash(`${machine}:${rootPath}`)}-`;
  if (!path.startsWith(prefix)) return false;
  return /^data\/projects-logos\/shared-\d+-\d+\.(png|jpg|jpeg|webp|gif|svg|ico)$/.test(path);
}

async function readOwner(machine, exec) {
  let result;
  try {
    result = await exec("sh", ["-c", READ_SCRIPT, "sh"], { on: machine, timeout: 15000 });
  } catch {
    return null;
  }
  return parseOwnerOutput(result);
}

function prepareScript() {
  return [
    'src=$1; max=$2',
    'if [ ! -f "$src" ]; then printf "missing"; exit 4; fi',
    'size=$(wc -c < "$src" | tr -d "[:space:]")',
    'if [ -z "$size" ]; then printf "missing"; exit 4; fi',
    'if [ "$size" -gt "$max" ]; then printf "too_big"; exit 3; fi',
    'png=$(mktemp) || { printf "copy_failed"; exit 5; }',
    'trap \'rm -f -- "$png"\' EXIT HUP INT TERM',
    ...rasterizeSvgCommands("src", "png"),
    'if [ "$ok" = 1 ]; then printf "png\\n"; base64 "$png" | tr -d "\\r\\n"; exit 0; fi',
    'printf "svg\\n"; base64 "$src" | tr -d "\\r\\n"',
  ].join("\n");
}

function prepareBytesScript() {
  return [
    'src=$1; max=$2',
    'if [ ! -f "$src" ]; then printf "missing"; exit 4; fi',
    'size=$(wc -c < "$src" | tr -d "[:space:]")',
    'if [ -z "$size" ]; then printf "missing"; exit 4; fi',
    'if [ "$size" -gt "$max" ]; then printf "too_big"; exit 3; fi',
    'printf "ok\\n"',
    'base64 "$src" | tr -d "\\r\\n"',
  ].join("\n");
}

function parsePrepared(result, ext) {
  if (!result) return { status: "copy_failed" };
  const text = String(result.stdout ?? "").trim();
  const breakAt = text.indexOf("\n");
  const head = (breakAt < 0 ? text : text.slice(0, breakAt)).trim();
  const b64 = (breakAt < 0 ? "" : text.slice(breakAt + 1)).replace(/\s+/g, "");
  if (head === "missing" || head === "too_big" || head === "copy_failed") return { status: head };
  if (result.code !== 0) return { status: "copy_failed" };
  if (head !== "ok" && head !== "png" && head !== "svg") return { status: "copy_failed" };
  if (b64 && !validBase64(b64)) return { status: "copy_failed" };
  const chosen = head === "ok" ? ext : head;
  if (!chosen) return { status: "copy_failed" };
  return { status: "ok", ext: chosen, b64 };
}

async function prepareIconB64({ sourcePath, ext, isWindowsHost, exec }) {
  if (isWindowsHost) {
    const script = [
      `$src=${psQuote(sourcePath)}; $max=${MAX_ICON_BYTES}`,
      "if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { Write-Output 'missing'; exit 4 }",
      "if ((Get-Item -LiteralPath $src).Length -gt $max) { Write-Output 'too_big'; exit 3 }",
      "Write-Output 'ok'",
      "Write-Output ([Convert]::ToBase64String([IO.File]::ReadAllBytes($src)))",
    ].join("\n");
    let result;
    try {
      result = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15000 });
    } catch {
      return { status: "copy_failed" };
    }
    const lines = String(result?.stdout ?? "").trim().split(/\r?\n/);
    const head = (lines.shift() ?? "").trim();
    const b64 = lines.join("").replace(/\s+/g, "");
    if (head === "missing" || head === "too_big") return { status: head };
    if (!result || result.code !== 0 || head !== "ok") return { status: "copy_failed" };
    if (b64 && !validBase64(b64)) return { status: "copy_failed" };
    return { status: "ok", ext, b64 };
  }
  const script = ext === "svg" ? prepareScript() : prepareBytesScript();
  let result;
  try {
    result = await exec("sh", ["-c", script, "sh", sourcePath, String(MAX_ICON_BYTES)], { timeout: 15000 });
  } catch {
    return { status: "copy_failed" };
  }
  return parsePrepared(result, ext);
}

function makeArgBatches(b64, script, baseArgs) {
  const fixed = ["-c", script, "sh", ...baseArgs];
  let fixedBytes = 0;
  for (const value of fixed) fixedBytes += utf8Bytes(value);
  const chunks = [];
  for (let i = 0; i < b64.length; i += CHUNK_BYTES) chunks.push(b64.slice(i, i + CHUNK_BYTES));
  const batches = [];
  let current = [];
  let used = fixedBytes;
  for (const chunk of chunks) {
    const size = utf8Bytes(chunk);
    if (current.length && used + size > ARGS_BYTES) {
      batches.push(current);
      current = [];
      used = fixedBytes;
    }
    if (!current.length && fixedBytes + size > ARGS_BYTES) {
      return null;
    }
    current.push(chunk);
    used += size;
  }
  if (current.length || !chunks.length) batches.push(current);
  return batches;
}

async function cleanupOwnerTemp({ exec, machine, appHome, tempName }) {
  try {
    await exec("sh", ["-c", CLEANUP_SCRIPT, "sh", appHome, tempName], { on: machine, timeout: 10000 });
  } catch {}
}

async function uploadOwnerImage({ exec, machine, appHome, tempName, b64 }) {
  const baseArgs = [appHome, tempName, "1"];
  const batches = makeArgBatches(b64, UPLOAD_SCRIPT, baseArgs);
  if (!batches) return false;
  for (let index = 0; index < batches.length; index++) {
    const first = index === 0 ? "1" : "0";
    const args = ["-c", UPLOAD_SCRIPT, "sh", appHome, tempName, first, ...batches[index]];
    let result;
    try {
      result = await exec("sh", args, { on: machine, timeout: 15000 });
    } catch {
      await cleanupOwnerTemp({ exec, machine, appHome, tempName });
      return false;
    }
    const out = String(result?.stdout ?? "").trim();
    if (!result || result.code !== 0 || out !== "ok") {
      await cleanupOwnerTemp({ exec, machine, appHome, tempName });
      return false;
    }
  }
  return true;
}

async function commitOwnerIcon({ exec, machine, appHome, tempName, iconRel, oldB64, newB64, oldIcon }) {
  const args = ["-c", COMMIT_SCRIPT, "sh", appHome, tempName, iconRel, oldB64, newB64, oldIcon];
  let result;
  try {
    result = await exec("sh", args, { on: machine, timeout: 20000 });
  } catch {
    await cleanupOwnerTemp({ exec, machine, appHome, tempName });
    return "failed";
  }
  const out = String(result?.stdout ?? "").trim();
  if (out === "stale") return "stale";
  if (out === "ok" && result.code === 0) return "ok";
  if (!out || result.code === 127) await cleanupOwnerTemp({ exec, machine, appHome, tempName });
  return "failed";
}

async function commitOwnerConfig({ exec, machine, appHome, oldB64, newB64, oldIcon }) {
  const args = ["-c", CONFIG_SCRIPT, "sh", appHome, oldB64, newB64, oldIcon];
  let result;
  try {
    result = await exec("sh", args, { on: machine, timeout: 15000 });
  } catch {
    return "failed";
  }
  const out = String(result?.stdout ?? "").trim();
  if (out === "stale") return "stale";
  if (out === "ok" && result.code === 0) return "ok";
  return "failed";
}

export async function saveRemoteIcon({
  sourcePath,
  rootPath,
  machine,
  appHome = "",
  isWindowsHost = false,
  exec,
  readTextFile,
  writeTextFile,
  now = Date.now(),
} = {}) {
  const ext = iconExtension(sourcePath);
  if (!ext) return { status: "bad_type", changed: false };
  const prepared = await prepareIconB64({ sourcePath, ext, isWindowsHost, exec });
  if (prepared.status !== "ok") return { status: prepared.status, changed: false };
  const tempName = `.shared-upload-${hash(`${machine}:${rootPath}`)}-${now}-${Math.random().toString(36).slice(2)}.b64`;
  const ownerIcon = `data/projects-logos/custom-${hash(rootPath)}-${now}.${prepared.ext}`;
  let lastFailure = "write_failed";
  for (let attempt = 0; attempt < 2; attempt++) {
    const owner = await readOwner(machine, exec);
    if (!owner) return { status: "write_failed", changed: false, key: iconKey(rootPath, machine) };
    const parsed = parseConfigText(owner.configText);
    if (!parsed.ok) return { status: "invalid_config", changed: false, key: iconKey(rootPath, machine) };
    const previousIcon = iconInConfig(parsed.config, rootPath);
    const nextConfig = withIcon(parsed.config, rootPath, ownerIcon);
    const newB64 = encodeBase64Text(`${JSON.stringify(nextConfig, null, 2)}\n`);
    const uploaded = await uploadOwnerImage({
      exec,
      machine,
      appHome: owner.appHome,
      tempName,
      b64: prepared.b64,
    });
    if (!uploaded) return { status: "write_failed", changed: false, key: iconKey(rootPath, machine) };
    const oldOwnerIcon = previousIcon && previousIcon !== ownerIcon && isCustomIconPath(previousIcon) ? previousIcon : "";
    const committed = await commitOwnerIcon({
      exec,
      machine,
      appHome: owner.appHome,
      tempName,
      iconRel: ownerIcon,
      oldB64: owner.configB64,
      newB64,
      oldIcon: oldOwnerIcon,
    });
    if (committed === "stale") {
      lastFailure = "stale";
      continue;
    }
    if (committed !== "ok") return { status: "write_failed", changed: false, key: iconKey(rootPath, machine) };
    try {
      await resetChosenIcon({
        rootPath,
        machine,
        appHome,
        isWindowsHost,
        exec,
        readTextFile,
        writeTextFile,
      });
    } catch {}
    return {
      status: "saved",
      changed: true,
      key: iconKey(rootPath, machine),
      icon: ownerIcon,
    };
  }
  return { status: lastFailure, changed: false, key: iconKey(rootPath, machine) };
}

export async function resetRemoteIcon({
  rootPath,
  machine,
  appHome = "",
  isWindowsHost = false,
  exec,
  readTextFile,
  writeTextFile,
} = {}) {
  let localStatus = "not_set";
  try {
    const local = await resetChosenIcon({
      rootPath,
      machine,
      appHome,
      isWindowsHost,
      exec,
      readTextFile,
      writeTextFile,
    });
    localStatus = local?.status ?? "write_failed";
  } catch {
    localStatus = "write_failed";
  }
  let ownerStatus = "write_failed";
  let removed = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const owner = await readOwner(machine, exec);
    if (!owner) {
      ownerStatus = "write_failed";
      break;
    }
    const parsed = parseConfigText(owner.configText);
    if (!parsed.ok) {
      ownerStatus = "invalid_config";
      break;
    }
    const previous = iconInConfig(parsed.config, rootPath);
    if (!previous) {
      ownerStatus = "not_set";
      break;
    }
    const next = withoutIcon(parsed.config, rootPath);
    const newB64 = encodeBase64Text(`${JSON.stringify(next.config, null, 2)}\n`);
    const oldOwnerIcon = isCustomIconPath(previous) ? previous : "";
    const committed = await commitOwnerConfig({
      exec,
      machine,
      appHome: owner.appHome,
      oldB64: owner.configB64,
      newB64,
      oldIcon: oldOwnerIcon,
    });
    if (committed === "stale") {
      ownerStatus = "stale";
      continue;
    }
    if (committed !== "ok") {
      ownerStatus = "write_failed";
      break;
    }
    ownerStatus = "reset";
    removed = previous;
    break;
  }
  const ownerFailed = ownerStatus !== "reset" && ownerStatus !== "not_set";
  let status = "not_set";
  if (ownerStatus === "invalid_config") status = "invalid_config";
  else if (ownerFailed) status = "owner_failed";
  else if (localStatus === "invalid_config") status = "invalid_config";
  else if (ownerStatus === "reset" || localStatus === "reset") status = "reset";
  else if (localStatus === "write_failed") status = "write_failed";
  return {
    status,
    changed: ownerStatus === "reset" || localStatus === "reset",
    ownerStatus,
    localStatus,
    removed,
    key: iconKey(rootPath, machine),
  };
}

export class SharedIcons {
  constructor(options = {}) {
    this.exec = options.exec;
    this.readTextFile = options.readTextFile;
    this.writeTextFile = options.writeTextFile;
    this.storage = options.storage ?? null;
    this.spawn = options.spawn ?? (fn => fn());
    this.after = options.after ?? ((ms, fn) => {
      const timer = setTimeout(fn, ms);
      return { cancel: () => clearTimeout(timer) };
    });
    this.notify = options.notify ?? (() => {});
    this.checking = options.checking ?? (() => false);
    this.appHome = options.appHome ?? (() => "");
    this.isWindowsHost = options.isWindowsHost ?? (() => false);
    this.entries = this.loadPersisted();
    this.projects = [];
    this.connected = new Set();
    this.wasConnected = new Set();
    this.pendingImmediate = new Set();
    this.forcePending = false;
    this.seen = new Set();
    this.copied = new Set();
    this.inflight = new Set();
    this.visible = true;
    this.timer = null;
  }

  loadPersisted() {
    const map = new Map();
    if (!this.storage) return map;
    try {
      const raw = this.storage.getItem(SHARED_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return map;
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string" && value) map.set(key, value);
      }
    } catch {}
    return map;
  }

  savePersisted() {
    if (!this.storage || this.checking()) return;
    const data = {};
    for (const [key, value] of this.entries) data[key] = value;
    try {
      this.storage.setItem(SHARED_KEY, JSON.stringify(data));
    } catch {}
  }

  iconFor(rootPath, machine) {
    if (!rootPath || !machine) return null;
    return this.entries.get(iconKey(rootPath, machine)) ?? null;
  }

  setVisible(visible) {
    this.visible = Boolean(visible);
    if (!this.visible) {
      this.cancelTimer();
      return;
    }
    if (!this.checking()) this.ensureTimer();
  }

  cancelTimer() {
    if (!this.timer) return;
    try {
      this.timer.cancel?.();
    } catch {}
    this.timer = null;
  }

  resetTimer() {
    this.cancelTimer();
    if (!this.visible || this.checking()) return;
    this.timer = this.after(REFRESH_MS, () => {
      this.timer = null;
      this.periodic();
    }) ?? {};
  }

  ensureTimer() {
    if (this.timer || !this.visible || this.checking()) return;
    this.resetTimer();
  }

  periodic() {
    if (!this.visible || this.checking()) {
      if (this.visible) this.ensureTimer();
      return;
    }
    const launched = this.runQueries({ periodic: true });
    if (!launched) this.resetTimer();
  }

  remoteProjects() {
    const byMachine = new Map();
    for (const project of this.projects ?? []) {
      if (!project?.machine) continue;
      if (!byMachine.has(project.machine)) byMachine.set(project.machine, []);
      byMachine.get(project.machine).push(project);
    }
    return byMachine;
  }

  update({ projects = [], connected = [], visible = true, force = false } = {}) {
    this.projects = Array.isArray(projects) ? projects : [];
    this.connected = connected instanceof Set ? new Set(connected) : new Set(connected ?? []);
    this.visible = Boolean(visible);
    if (!this.visible) {
      this.cancelTimer();
    }
    if (force) this.forcePending = true;
    for (const machine of new Set([...this.connected, ...this.wasConnected])) {
      const nowConnected = this.connected.has(machine);
      const wasConnected = this.wasConnected.has(machine);
      if (nowConnected && !wasConnected) this.pendingImmediate.add(machine);
      if (!nowConnected) this.pendingImmediate.delete(machine);
    }
    this.wasConnected = new Set(this.connected);
    this.refresh();
  }

  refresh() {
    if (!this.visible || this.checking()) return;
    const byMachine = this.remoteProjects();
    const immediate = new Set();
    for (const machine of byMachine.keys()) {
      if (!this.connected.has(machine)) continue;
      const unseen = byMachine.get(machine).some(
        project => project.rootPath && !this.seen.has(iconKey(project.rootPath, machine)),
      );
      if (this.forcePending || this.pendingImmediate.has(machine) || unseen) immediate.add(machine);
    }
    const allImmediate = this.forcePending;
    this.forcePending = false;
    this.runQueries({ immediate, allImmediate });
  }

  runQueries({ periodic = false, immediate = new Set(), allImmediate = false } = {}) {
    if (!this.visible || this.checking()) return false;
    const byMachine = this.remoteProjects();
    let launched = false;
    for (const [machine, projects] of byMachine) {
      if (!this.connected.has(machine)) continue;
      const shouldRun = periodic || allImmediate || immediate.has(machine);
      if (!shouldRun) continue;
      if (this.inflight.has(machine)) {
        if (!periodic) this.pendingImmediate.add(machine);
        continue;
      }
      this.inflight.add(machine);
      this.pendingImmediate.delete(machine);
      for (const project of projects) {
        if (project.rootPath) this.seen.add(iconKey(project.rootPath, machine));
      }
      launched = true;
      this.spawn(async () => {
        try {
          await this.queryMachine(machine, projects);
        } catch {
        } finally {
          this.inflight.delete(machine);
          if (this.pendingImmediate.has(machine)) this.refresh();
        }
      });
    }
    if (launched) {
      this.resetTimer();
    } else if (this.visible && !this.checking()) {
      this.ensureTimer();
    }
    return launched;
  }

  async queryMachine(machine, projects) {
    if (this.checking()) return;
    const owner = await readOwner(machine, this.exec);
    if (!owner) return;
    if (this.checking()) return;
    const parsed = parseConfigText(owner.configText);
    if (!parsed.ok) return;
    const ownerConfig = parsed.config;
    const changes = [];
    const deletions = [];
    for (const project of projects) {
      if (!project?.rootPath) continue;
      const key = iconKey(project.rootPath, machine);
      const previous = this.entries.get(key) ?? null;
      const override = overrideFor(
        { machine: null, rootPath: project.rootPath, key: null, baseName: project.baseName },
        ownerConfig,
        owner.home,
      );
      const candidate = override?.icon;
      const ext = acceptOwnerIcon(candidate);
      if (!ext) {
        if (previous) {
          changes.push({ key, value: null });
          if (isOwnSharedPath(previous, machine, project.rootPath)) deletions.push(previous);
        }
        continue;
      }
      const sharedPath = `data/projects-logos/shared-${hash(`${machine}:${project.rootPath}`)}-${hash(candidate)}.${ext}`;
      let resolved = null;
      if (previous === sharedPath && this.copied.has(sharedPath)) {
        resolved = sharedPath;
      } else {
        let result;
        try {
          result = await this.exec(
            "sh",
            ["-c", FETCH_SCRIPT, "sh", owner.appHome, candidate, String(MAX_ICON_BYTES)],
            { on: machine, timeout: 15000 },
          );
        } catch {
          result = null;
        }
        const text = String(result?.stdout ?? "");
        const nl = text.indexOf("\n");
        const head = (nl < 0 ? text : text.slice(0, nl)).trim();
        const b64 = (nl < 0 ? "" : text.slice(nl + 1)).replace(/\s+/g, "");
        const fetched = result && result.code === 0 && head === "ok" && (b64 === "" || validBase64(b64));
        if (fetched) {
          const cacheDir = joinHostPath(this.isWindowsHost(), this.appHome(), "data", "projects-logos");
          const dstPath = joinHostPath(this.isWindowsHost(), this.appHome(), sharedPath);
          let written = false;
          try {
            written = await writeBase64Local({
              win: this.isWindowsHost(),
              exec: this.exec,
              readTextFile: this.readTextFile,
              writeTextFile: this.writeTextFile,
              cacheDir,
              dstPath,
              b64,
            });
          } catch {
            written = false;
          }
          if (written) {
            resolved = sharedPath;
            this.copied.add(sharedPath);
          }
        }
        if (!resolved) resolved = previous;
      }
      if (resolved !== previous) {
        changes.push({ key, value: resolved });
        if (previous && isOwnSharedPath(previous, machine, project.rootPath)) deletions.push(previous);
      }
    }
    if (this.checking()) return;
    if (!changes.length) return;
    for (const { key, value } of changes) {
      if (value) this.entries.set(key, value);
      else this.entries.delete(key);
    }
    this.savePersisted();
    this.notify();
    for (const path of deletions) await this.removeLocalShared(path);
  }

  async removeLocalShared(relative) {
    const win = this.isWindowsHost();
    const absolute = joinHostPath(win, this.appHome(), relative);
    try {
      if (win) {
        await this.exec(
          "powershell",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `Remove-Item -LiteralPath ${psQuote(absolute)} -Force -ErrorAction SilentlyContinue`,
          ],
          { timeout: 10000 },
        );
      } else {
        await this.exec("sh", ["-c", 'rm -f -- "$1"', "sh", absolute], { timeout: 10000 });
      }
    } catch {}
  }

  async saveIcon({ sourcePath, rootPath, machine, now = Date.now() } = {}) {
    return saveRemoteIcon({
      sourcePath,
      rootPath,
      machine,
      appHome: this.appHome(),
      isWindowsHost: this.isWindowsHost(),
      exec: this.exec,
      readTextFile: this.readTextFile,
      writeTextFile: this.writeTextFile,
      now,
    });
  }

  async resetIcon({ rootPath, machine } = {}) {
    return resetRemoteIcon({
      rootPath,
      machine,
      appHome: this.appHome(),
      isWindowsHost: this.isWindowsHost(),
      exec: this.exec,
      readTextFile: this.readTextFile,
      writeTextFile: this.writeTextFile,
    });
  }
}
