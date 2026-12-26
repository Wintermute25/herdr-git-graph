import { hash } from "./paths.js";
import { rasterizeSvgCommands } from "./logos.js";

export const ICON_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "svg", "ico"];
export const MAX_ICON_BYTES = 5 * 1024 * 1024;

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

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function iconKey(rootPath, machine = null) {
  return machine ? `${machine}:${rootPath}` : String(rootPath ?? "");
}

export function iconExtension(path) {
  const value = String(path ?? "");
  const dot = value.lastIndexOf(".");
  if (dot < 0 || dot === value.length - 1) return "";
  const ext = value.slice(dot + 1).toLowerCase();
  return ICON_EXTENSIONS.includes(ext) ? ext : "";
}

export function customIconBase(key, now) {
  return `custom-${hash(key)}-${now}`;
}

export function isCustomIconPath(path) {
  return typeof path === "string" &&
    /^data\/projects-logos\/custom-\d+-\d+\.(png|jpg|jpeg|webp|gif|svg|ico)$/.test(path);
}

export function parseConfigText(text) {
  if (text === null || text === undefined || text === "") return { ok: true, config: {} };
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, config: null };
    return { ok: true, config: parsed };
  } catch {
    return { ok: false, config: null };
  }
}

function configEntry(config, key) {
  const entry = config?.[key];
  return entry && typeof entry === "object" && !Array.isArray(entry) ? entry : null;
}

export function iconInConfig(config, key) {
  const entry = configEntry(config, key);
  return typeof entry?.icon === "string" ? entry.icon : null;
}

export function withIcon(config, key, icon) {
  const next = { ...(config ?? {}) };
  const entry = configEntry(config, key);
  next[key] = { ...(entry ?? {}), icon };
  return next;
}

export function withoutIcon(config, key) {
  const next = { ...(config ?? {}) };
  const entry = configEntry(config, key);
  if (!entry) return { config: next, removed: null };
  const removed = typeof entry.icon === "string" ? entry.icon : null;
  const copy = { ...entry };
  delete copy.icon;
  if (Object.keys(copy).length) next[key] = copy;
  else delete next[key];
  return { config: next, removed };
}

function copyScript() {
  return [
    'src=$1; dst=$2; max=$3',
    'if [ ! -f "$src" ]; then printf "missing"; exit 4; fi',
    'size=$(wc -c < "$src" | tr -d "[:space:]")',
    'if [ "$size" -gt "$max" ]; then printf "too_big"; exit 3; fi',
    'mkdir -p "$(dirname "$dst")" || { printf "copy_failed"; exit 5; }',
    'cp -f "$src" "$dst" || { printf "copy_failed"; exit 5; }',
    'printf "ok"',
  ].join("\n");
}

function svgCopyScript() {
  return [
    'src=$1; dst_png=$2; dst_svg=$3; max=$4',
    'if [ ! -f "$src" ]; then printf "missing"; exit 4; fi',
    'size=$(wc -c < "$src" | tr -d "[:space:]")',
    'if [ "$size" -gt "$max" ]; then printf "too_big"; exit 3; fi',
    'mkdir -p "$(dirname "$dst_png")" || { printf "copy_failed"; exit 5; }',
    ...rasterizeSvgCommands("src", "dst_png"),
    'if [ "$ok" = 1 ]; then rm -f "$dst_svg"; printf "png"; else rm -f "$dst_png"; cp -f "$src" "$dst_svg" && printf "svg" || { printf "copy_failed"; exit 5; }; fi',
  ].join("\n");
}

function windowsCopyScript(sourcePath, dst, max) {
  return [
    `$src=${psQuote(sourcePath)}; $dst=${psQuote(dst)}; $max=${max}`,
    "if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { Write-Output 'missing'; exit 4 }",
    "if ((Get-Item -LiteralPath $src).Length -gt $max) { Write-Output 'too_big'; exit 3 }",
    "New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($dst)) | Out-Null",
    "try { Copy-Item -LiteralPath $src -Destination $dst -Force -ErrorAction Stop; Write-Output 'ok' } catch { Write-Output 'copy_failed'; exit 5 }",
  ].join("\n");
}

async function runCopy({ src, dst, max, script, win, exec, args }) {
  if (win) {
    const result = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15000 });
    return String(result?.stdout ?? "").trim();
  }
  const result = await exec("sh", ["-c", script, "sh", ...args], { timeout: 20000 });
  return String(result?.stdout ?? "").trim();
}

function copyStatus(status) {
  if (status === "too_big") return "too_big";
  if (status === "missing") return "missing";
  return "copy_failed";
}

export async function removeCustomFile({ icon, appHome = "", isWindowsHost = false, exec }) {
  if (!isCustomIconPath(icon)) return false;
  const absolute = joinHostPath(isWindowsHost, appHome, icon);
  try {
    if (isWindowsHost) {
      await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", `Remove-Item -LiteralPath ${psQuote(absolute)} -Force -ErrorAction SilentlyContinue`], { timeout: 10000 });
    } else {
      await exec("sh", ["-c", 'rm -f "$1"', "sh", absolute], { timeout: 10000 });
    }
    return true;
  } catch {
    return false;
  }
}

export async function saveChosenIcon({
  sourcePath,
  rootPath,
  machine = null,
  appHome = "",
  isWindowsHost = false,
  exec,
  readTextFile,
  writeTextFile,
  now = Date.now(),
} = {}) {
  const ext = iconExtension(sourcePath);
  if (!ext) return { status: "bad_type", changed: false };
  const key = iconKey(rootPath, machine);
  const configPath = joinHostPath(isWindowsHost, appHome, "projects.json");
  let text = null;
  try {
    text = await readTextFile(configPath);
  } catch {}
  const parsed = parseConfigText(text);
  if (!parsed.ok) return { status: "invalid_config", changed: false, key };
  const base = customIconBase(key, now);
  const relBase = `data/projects-logos/${base}`;
  let chosenExt = ext;
  let copied = "";
  if (ext === "svg" && !isWindowsHost) {
    const dstPng = joinHostPath(false, appHome, "data", "projects-logos", `${base}.png`);
    const dstSvg = joinHostPath(false, appHome, "data", "projects-logos", `${base}.svg`);
    try {
      copied = await runCopy({
        src: sourcePath,
        dst: dstPng,
        max: MAX_ICON_BYTES,
        script: svgCopyScript(),
        win: false,
        exec,
        args: [sourcePath, dstPng, dstSvg, String(MAX_ICON_BYTES)],
      });
    } catch {
      copied = "copy_failed";
    }
    if (copied === "png" || copied === "svg") chosenExt = copied;
    else return { status: copyStatus(copied), changed: false, key };
  } else {
    const dst = joinHostPath(isWindowsHost, appHome, "data", "projects-logos", `${base}.${ext}`);
    try {
      copied = isWindowsHost
        ? await runCopy({
            src: sourcePath,
            dst,
            max: MAX_ICON_BYTES,
            script: windowsCopyScript(sourcePath, dst, MAX_ICON_BYTES),
            win: true,
            exec,
            args: [],
          })
        : await runCopy({
            src: sourcePath,
            dst,
            max: MAX_ICON_BYTES,
            script: copyScript(),
            win: false,
            exec,
            args: [sourcePath, dst, String(MAX_ICON_BYTES)],
          });
    } catch {
      copied = "copy_failed";
    }
    if (copied !== "ok") return { status: copyStatus(copied), changed: false, key };
  }
  const icon = `${relBase}.${chosenExt}`;
  const oldIcon = iconInConfig(parsed.config, key);
  const next = withIcon(parsed.config, key, icon);
  try {
    await writeTextFile(configPath, `${JSON.stringify(next, null, 2)}\n`, text);
  } catch {
    await removeCustomFile({ icon, appHome, isWindowsHost, exec });
    return { status: "write_failed", changed: false, key };
  }
  if (oldIcon && oldIcon !== icon) {
    await removeCustomFile({ icon: oldIcon, appHome, isWindowsHost, exec });
  }
  return { status: "saved", changed: true, key, icon };
}

export async function resetChosenIcon({
  rootPath,
  machine = null,
  appHome = "",
  isWindowsHost = false,
  exec,
  readTextFile,
  writeTextFile,
} = {}) {
  const key = iconKey(rootPath, machine);
  const configPath = joinHostPath(isWindowsHost, appHome, "projects.json");
  let text = null;
  try {
    text = await readTextFile(configPath);
  } catch {}
  const parsed = parseConfigText(text);
  if (!parsed.ok) return { status: "invalid_config", changed: false, key };
  if (!iconInConfig(parsed.config, key)) return { status: "not_set", changed: false, key };
  const { config, removed } = withoutIcon(parsed.config, key);
  try {
    await writeTextFile(configPath, `${JSON.stringify(config, null, 2)}\n`, text);
  } catch {
    return { status: "write_failed", changed: false, key };
  }
  if (removed) await removeCustomFile({ icon: removed, appHome, isWindowsHost, exec });
  return { status: "reset", changed: true, key, removed };
}
