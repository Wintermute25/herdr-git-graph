import { hash } from "./paths.js";

export const CANDIDATES = [
  "favicon.svg",
  "icon.svg",
  "apple-touch-icon.png",
  "icon.png",
  "favicon.png",
  "public/favicon.svg",
  "public/icon.svg",
  "public/apple-touch-icon.png",
  "public/icon.png",
  "public/favicon.png",
  "assets/icon.svg",
  "assets/icon.png",
  "src/assets/icon.svg",
  "src/app/icon.svg",
  "app/icon.svg",
  "app/icon.png",
  "site/public/favicon.svg",
  "site/dist/favicon.svg",
  "site/dist/apple-touch-icon.png",
  "web/public/favicon.svg",
  "static/favicon.svg",
  "logo.svg",
  "logo.png",
  "public/logo.svg",
  "public/logo.png",
  "assets/logo.svg",
  "assets/logo.png",
  "src/assets/logo.svg",
  "site/public/logo.svg",
  "site/dist/logo.svg",
  "web/public/logo.svg",
  "static/logo.svg",
];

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

async function ensureDirLocal({ win, exec, cacheDir }) {
  if (win) await exec("cmd", ["/c", "if", "not", "exist", cacheDir, "mkdir", cacheDir], { timeout: 10000 });
  else await exec("mkdir", ["-p", cacheDir], { timeout: 10000 });
}

export async function writeBase64Local({ win, exec, readTextFile, writeTextFile, cacheDir, dstPath, b64 }) {
  await ensureDirLocal({ win, exec, cacheDir });
  const tmpPath = `${dstPath}.b64`;
  let existing = null;
  try {
    existing = await readTextFile(tmpPath);
  } catch {}
  await writeTextFile(tmpPath, b64, existing);
  const result = win
    ? await exec(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `[IO.File]::WriteAllBytes(${psQuote(dstPath)}, [Convert]::FromBase64String([IO.File]::ReadAllText(${psQuote(tmpPath)}))); Remove-Item -LiteralPath ${psQuote(tmpPath)} -Force -ErrorAction SilentlyContinue`,
        ],
        { timeout: 15000 },
      )
    : await exec("sh", ["-c", 'base64 -d "$1" > "$2" && rm -f "$1"', "sh", tmpPath, dstPath], { timeout: 15000 });
  return result.code === 0;
}

function remoteScript() {
  return [
    'root=$1; shift 1',
    'found=""',
    'for f in "$@"; do if [ -f "$root/$f" ]; then found="$root/$f"; break; fi; done',
    'if [ -z "$found" ] && [ "$root" != "$HOME" ]; then',
    '  matches=$(find "$root" -maxdepth 4 \\( -name node_modules -o -name .git -o -name .next -o -name dist -o -name build -o -name target -o -name .venv -o -name vendor \\) -prune -o -type f \\( -name favicon.svg -o -name app-icon.svg -o -name icon.svg -o -name apple-touch-icon.png -o -name icon.png -o -name favicon.png -o -name logo.svg -o -name logo.png \\) -print 2>/dev/null)',
    '  for name in favicon.svg app-icon.svg icon.svg apple-touch-icon.png icon.png favicon.png logo.svg logo.png; do',
    '    while IFS= read -r m; do',
    '      case "$m" in */"$name") found="$m"; break 2 ;; esac',
    '    done <<EOF',
    '$matches',
    'EOF',
    '  done',
    'fi',
    'if [ -n "$found" ]; then',
    '  ext=$(printf "%s" "${found##*.}" | tr "A-Z" "a-z")',
    '  if [ "$ext" = "svg" ]; then',
    '    tmp=$(mktemp)',
    '    b64=""',
    '    if command -v rsvg-convert >/dev/null 2>&1; then',
    '      if rsvg-convert -w 64 -h 64 --keep-aspect-ratio "$found" -o "$tmp" >/dev/null 2>&1 && [ -s "$tmp" ]; then b64=$(base64 "$tmp" | tr -d "\\r\\n"); fi',
    '    fi',
    '    rm -f "$tmp"',
    '    if [ -z "$b64" ] && command -v resvg >/dev/null 2>&1; then',
    '      tmp=$(mktemp)',
    '      if resvg -w 64 -h 64 "$found" "$tmp" >/dev/null 2>&1 && [ -s "$tmp" ]; then b64=$(base64 "$tmp" | tr -d "\\r\\n"); fi',
    '      rm -f "$tmp"',
    '    fi',
    '    if [ -n "$b64" ]; then printf "png\\n%s" "$b64"; else printf "svg\\n%s" "$(base64 "$found" | tr -d "\\r\\n")"; fi',
    '  else',
    '    printf "%s\\n%s" "$ext" "$(base64 "$found" | tr -d "\\r\\n")"',
    '  fi',
    'fi',
  ].join("\n");
}

export function rasterizeSvgCommands(sourceVar, dstVar) {
  const source = `"$${sourceVar}"`;
  const dst = `"$${dstVar}"`;
  return [
    'ok=0',
    'if command -v rsvg-convert >/dev/null 2>&1; then',
    `  if rsvg-convert -w 64 -h 64 --keep-aspect-ratio ${source} -o ${dst} >/dev/null 2>&1 && [ -s ${dst} ]; then ok=1; fi`,
    'fi',
    'if [ "$ok" = 0 ] && command -v resvg >/dev/null 2>&1; then',
    `  if resvg -w 64 -h 64 ${source} ${dst} >/dev/null 2>&1 && [ -s ${dst} ]; then ok=1; fi`,
    'fi',
  ];
}

function localScript() {
  return [
    'root=$1; cache=$2; key=$3; home_dir=$4; shift 4',
    'found=""',
    'for f in "$@"; do if [ -f "$root/$f" ]; then found="$root/$f"; break; fi; done',
    'if [ -z "$found" ] && [ "$root" != "$home_dir" ]; then',
    '  matches=$(find "$root" -maxdepth 4 \\( -name node_modules -o -name .git -o -name .next -o -name dist -o -name build -o -name target -o -name .venv -o -name vendor \\) -prune -o -type f \\( -name favicon.svg -o -name app-icon.svg -o -name icon.svg -o -name apple-touch-icon.png -o -name icon.png -o -name favicon.png -o -name logo.svg -o -name logo.png \\) -print 2>/dev/null)',
    '  for name in favicon.svg app-icon.svg icon.svg apple-touch-icon.png icon.png favicon.png logo.svg logo.png; do',
    '    while IFS= read -r m; do',
    '      case "$m" in */"$name") found="$m"; break 2 ;; esac',
    '    done <<EOF',
    '$matches',
    'EOF',
    '  done',
    'fi',
    'if [ -n "$found" ]; then',
    '  ext="${found##*.}"',
    '  mkdir -p "$cache"',
    '  if [ "$ext" = "svg" ]; then',
    '    dst="$cache/$key.png"',
    '    svg_dst="$cache/$key.svg"',
    '    if [ -s "$dst" ] && [ "$dst" -nt "$found" ]; then printf "data/projects-logos/%s.png" "$key"; exit 0; fi',
    ...rasterizeSvgCommands("found", "dst"),
    '    if [ "$ok" = 1 ]; then printf "data/projects-logos/%s.png" "$key"; else rm -f "$dst"; cp -f "$found" "$svg_dst"; printf "data/projects-logos/%s.svg" "$key"; fi',
    '  else',
    '    dst="$cache/$key.$ext"',
    '    if [ ! -f "$dst" ] || ! cmp -s "$found" "$dst"; then cp -f "$found" "$dst"; fi',
    '    printf "data/projects-logos/%s.%s" "$key" "$ext"',
    '  fi',
    'fi',
  ].join("\n");
}

function windowsScript({ root, cacheDir, fileKey }) {
  return [
    `$root=${psQuote(root)}; $cache=${psQuote(cacheDir)}; $key=${psQuote(fileKey)}; $cands=@(${CANDIDATES.map(psQuote).join(",")})`,
    "$found=$null",
    "foreach ($c in $cands) { $p=Join-Path $root $c; if (Test-Path -LiteralPath $p -PathType Leaf) { $found=$p; break } }",
    "if (-not $found) {",
    "  $skip=@('node_modules','.git','.next','dist','build','target','.venv','vendor')",
    "  $names=@('favicon.svg','app-icon.svg','icon.svg','apple-touch-icon.png','icon.png','favicon.png','logo.svg','logo.png')",
    "  $items=Get-ChildItem -LiteralPath $root -Recurse -Depth 3 -File -ErrorAction SilentlyContinue | Where-Object { $names -contains $_.Name -and -not (($_.FullName -split '[\\\\/]') | Where-Object { $skip -contains $_ }) }",
    "  foreach ($n in $names) { $m=$items | Where-Object { $_.Name -eq $n } | Select-Object -First 1; if ($m) { $found=$m.FullName; break } }",
    "}",
    "if ($found) {",
    "  $ext=[IO.Path]::GetExtension($found).TrimStart('.').ToLowerInvariant()",
    "  if ($ext) {",
    "    New-Item -ItemType Directory -Force -Path $cache | Out-Null",
    "    $dst=Join-Path $cache ($key + '.' + $ext)",
    "    Copy-Item -LiteralPath $found -Destination $dst -Force",
    "    if (Test-Path -LiteralPath $dst -PathType Leaf) { Write-Output ('data/projects-logos/' + $key + '.' + $ext) }",
    "  }",
    "}",
  ].join("\n");
}

export async function detectLogo({
  root,
  machine = null,
  exec,
  readTextFile,
  writeTextFile,
  appHome = "",
  home: homeDir = "",
  isWindowsHost: win = false,
  candidates = CANDIDATES,
} = {}) {
  if (!root) return null;
  const fileKey = String(hash(machine ? `${machine}:${root}` : root));
  const cacheDir = joinHostPath(win, appHome, "data", "projects-logos");
  if (machine) {
    const result = await exec("sh", ["-c", remoteScript(), "sh", root, ...candidates], { cwd: root, on: machine, timeout: 15000 });
    if (!result || result.code !== 0 || !String(result.stdout ?? "").trim()) return null;
    const text = String(result.stdout).trim();
    const nl = text.indexOf("\n");
    const ext = (nl === -1 ? text : text.slice(0, nl)).trim().toLowerCase();
    const b64 = (nl === -1 ? "" : text.slice(nl + 1)).replace(/\s+/g, "");
    if (!/^[a-z0-9]+$/.test(ext) || !b64) return null;
    const dstPath = joinHostPath(win, cacheDir, `${fileKey}.${ext}`);
    const written = await writeBase64Local({ win, exec, readTextFile, writeTextFile, cacheDir, dstPath, b64 });
    return written ? `data/projects-logos/${fileKey}.${ext}` : null;
  }
  if (win) {
    const result = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", windowsScript({ root, cacheDir, fileKey })], { timeout: 15000 });
    if (!result || result.code !== 0) return null;
    const cached = String(result.stdout ?? "").trim();
    return cached || null;
  }
  const result = await exec(
    "sh",
    ["-c", localScript(), "sh", root, cacheDir, fileKey, String(homeDir ?? ""), ...candidates],
    { cwd: root, timeout: 15000 },
  );
  if (!result || result.code !== 0) return null;
  const cached = String(result.stdout ?? "").trim();
  return cached || null;
}
