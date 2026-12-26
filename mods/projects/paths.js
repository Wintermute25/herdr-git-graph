export function joinPath(base, relative) {
  if (!base) return String(relative ?? "");
  return `${String(base).replace(/\/+$/, "")}/${String(relative ?? "").replace(/^\/+/, "")}`;
}

function cleanParts(value, absolute) {
  const parts = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts.at(-1) !== "..") parts.pop();
      else if (!absolute) parts.push("..");
    } else parts.push(part);
  }
  return parts;
}

export function normalize(path, homeDir = "") {
  if (!path) return "";
  let value = String(path).replace(/\\/g, "/");
  if (value === "~" || value.startsWith("~/")) {
    if (!homeDir) {
      const rest = value === "~" ? "" : value.slice(2);
      const parts = cleanParts(rest, true);
      return parts.length ? `~/${parts.join("/")}` : "~";
    }
    value = value === "~" ? String(homeDir).replace(/\\/g, "/") : joinPath(String(homeDir).replace(/\\/g, "/"), value.slice(2));
  }
  if (/^[A-Za-z]:\//.test(value)) {
    const drive = value.slice(0, 2);
    const parts = cleanParts(value.slice(2), true);
    return `${drive}/${parts.join("/")}`;
  }
  const absolute = value.startsWith("/");
  const parts = cleanParts(value, absolute);
  const result = parts.join("/");
  return absolute ? `/${result}`.replace(/\/+$/, "") || "/" : result || ".";
}

export function basename(path, homeDir = "") {
  const value = normalize(path, homeDir);
  if (value === "/" || value === ".") return value;
  return value.split("/").at(-1) || value;
}

export function parentOf(path, homeDir = "") {
  const value = normalize(path, homeDir);
  if (value === "/" || value === "." || value === "~") return value;
  const index = value.lastIndexOf("/");
  if (index <= 0) return "/";
  return value.slice(0, index);
}

export function resolveFrom(value, folder, homeDir = "") {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.startsWith("~")) return normalize(text, homeDir);
  if (text.startsWith("/") || /^[A-Za-z]:[\\/]/.test(text)) return normalize(text, homeDir);
  return normalize(joinPath(folder, text), homeDir);
}

export function displayPath(path, homeDir = "") {
  const value = normalize(path, homeDir);
  if (!homeDir) return value;
  const base = normalize(homeDir);
  if (value === base) return "~";
  if (value.startsWith(base + "/")) return `~${value.slice(base.length)}`;
  return value;
}

export function hash(text) {
  let value = 0;
  for (const char of String(text)) value = (value * 31 + (char.codePointAt(0) ?? 0)) | 0;
  return Math.abs(value);
}

export function projectRoot(common, homeDir = "") {
  const value = normalize(common, homeDir);
  return basename(value, homeDir) === ".git" ? parentOf(value, homeDir) : value;
}

export function appRelative(path, appDir) {
  const value = normalize(path);
  if (!value.startsWith("/")) return value;
  const target = value.split("/").filter(Boolean);
  const base = normalize(appDir).split("/").filter(Boolean);
  let same = 0;
  while (same < target.length && same < base.length && target[same] === base[same]) same++;
  return [...Array(base.length - same).fill(".."), ...target.slice(same)].join("/") || ".";
}
