import { detectLogo as defaultDetectLogo } from "./logos.js";
import { normalize, projectRoot, resolveFrom } from "./paths.js";

const BACKOFF_MS = [5000, 15000, 60000];
const SLOW_RETRY_MS = 300000;
const LOGO_RETRY_MS = 600000;
const LOGO_KEY = "projects.logos";
const NOTIFY_BATCH_MS = 50;
const PER_MACHINE = 4;

function machineKey(machine) {
  return machine ?? null;
}

export class Lookups {
  constructor(options = {}) {
    this.exec = options.exec;
    this.detectLogo = options.detectLogo ?? defaultDetectLogo;
    this.after = options.after ?? ((ms, fn) => setTimeout(fn, ms));
    this.spawn = options.spawn ?? (fn => fn());
    this.notify = options.notify ?? (() => {});
    this.machineLayout = options.machineLayout ?? (() => []);
    this.storage = options.storage ?? null;
    this.checking = options.checking ?? (() => false);
    this.home = options.home ?? (() => "");
    this.appHome = options.appHome ?? (() => "");
    this.isWindowsHost = options.isWindowsHost ?? (() => false);
    this.readTextFile = options.readTextFile;
    this.writeTextFile = options.writeTextFile;
    this.rootEntries = new Map();
    this.logoEntries = new Map();
    this.queue = [];
    this.queued = new Set();
    this.active = new Set();
    this.running = new Map();
    this.pumpScheduled = false;
    this.pumpAgain = false;
    this.notifyTimer = null;
    this.pendingNotify = false;
    this.persistedLogos = this.loadPersistedLogos();
    this.readySnapshot = this.mapReady(this.machineLayout() ?? []);
  }

  cacheKey(path, machine) {
    return `${machine || ""}:${path}`;
  }

  loadPersistedLogos() {
    if (!this.storage) return {};
    try {
      const raw = this.storage.getItem(LOGO_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const result = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") result[key] = value;
      }
      return result;
    } catch {
      return {};
    }
  }

  savePersistedLogos() {
    if (this.checking() || !this.storage) return;
    try {
      this.storage.setItem(LOGO_KEY, JSON.stringify(this.persistedLogos));
    } catch {}
  }

  mapReady(layouts) {
    const map = new Map();
    for (const entry of Array.isArray(layouts) ? layouts : []) {
      if (!entry) continue;
      map.set(machineKey(entry.name), entry.layout === "ready");
    }
    return map;
  }

  isReady(machine) {
    const layouts = this.machineLayout() ?? [];
    const name = machineKey(machine);
    for (const entry of Array.isArray(layouts) ? layouts : []) {
      if (entry && machineKey(entry.name) === name) return entry.layout === "ready";
    }
    return true;
  }

  provisionalRoot(folder, machine) {
    const match = /[\\/]worktrees[\\/]([^\\/]+)[\\/][^\\/]+$/.exec(folder);
    if (match) return folder.replace(/[\\/]worktrees[\\/]([^\\/]+)[\\/][^\\/]+$/, `/code/${match[1]}`);
    return folder;
  }

  requestRoot(entry) {
    if (entry.status !== "idle") return;
    if (!this.isReady(entry.machine)) {
      entry.status = "waiting";
      return;
    }
    entry.status = "queued";
    this.enqueue("root", entry);
  }

  requestLogo(entry) {
    if (entry.status !== "idle" && entry.status !== "verify") return;
    if (!this.isReady(entry.machine)) {
      entry.status = "waiting";
      return;
    }
    entry.status = "queued";
    this.enqueue("logo", entry);
  }

  wantRoot(folder, machine = null) {
    const key = this.cacheKey(folder, machine);
    let entry = this.rootEntries.get(key);
    if (!entry) {
      const skipped = !folder || folder === "~" || folder.startsWith("~/") ||
        (!machine && folder === normalize(this.home(), this.home()));
      entry = {
        key,
        folder,
        machine: machineKey(machine),
        root: this.provisionalRoot(folder, machine),
        status: skipped ? "final" : "idle",
        attempts: 0,
        timer: null,
        cancelled: false,
      };
      this.rootEntries.set(key, entry);
    }
    if (entry.status === "idle") this.requestRoot(entry);
    return entry.root;
  }

  root(folder, machine = null) {
    const entry = this.rootEntries.get(this.cacheKey(folder, machine));
    return entry ? entry.root : folder;
  }

  wantLogo(root, machine = null) {
    if (!root) return null;
    const key = this.cacheKey(root, machine);
    let entry = this.logoEntries.get(key);
    if (!entry) {
      const persisted = typeof this.persistedLogos[key] === "string" ? this.persistedLogos[key] : null;
      entry = {
        key,
        root,
        machine: machineKey(machine),
        path: persisted,
        status: persisted ? "verify" : "idle",
        attempts: 0,
        timer: null,
        verified: false,
        cancelled: false,
      };
      this.logoEntries.set(key, entry);
    }
    if (entry.status === "idle" || entry.status === "verify") this.requestLogo(entry);
    return entry.path ?? null;
  }

  logo(root, machine = null) {
    if (!root) return null;
    const entry = this.logoEntries.get(this.cacheKey(root, machine));
    if (entry) return entry.path ?? null;
    const persisted = this.persistedLogos[this.cacheKey(root, machine)];
    return typeof persisted === "string" ? persisted : null;
  }

  setMachines(layouts = []) {
    const next = this.mapReady(layouts);
    const retry = new Set();
    const keys = new Set([...this.readySnapshot.keys(), ...next.keys()]);
    for (const machine of keys) {
      if (next.get(machine) === true && this.readySnapshot.get(machine) === false) retry.add(machine);
    }
    this.readySnapshot = next;
    if (!retry.size) return;
    let queued = false;
    for (const entry of this.rootEntries.values()) {
      if (!retry.has(entry.machine)) continue;
      if (entry.status !== "waiting" && entry.status !== "backoff") continue;
      this.cancelTimer(entry);
      entry.status = "idle";
      entry.attempts = 0;
      this.requestRoot(entry);
      if (entry.status === "queued") queued = true;
    }
    for (const entry of this.logoEntries.values()) {
      if (!retry.has(entry.machine)) continue;
      if (entry.status !== "waiting" && entry.status !== "backoff") continue;
      this.cancelTimer(entry);
      entry.attempts = 0;
      entry.status = entry.path && !entry.verified ? "verify" : "idle";
      this.requestLogo(entry);
      if (entry.status === "queued") queued = true;
    }
    if (queued) this.pump();
  }

  enqueue(type, entry) {
    const id = `${type}:${entry.key}`;
    if (this.queued.has(id)) return;
    this.queued.add(id);
    this.queue.push({ id, type, entry });
  }

  removeJob(job) {
    this.queued.delete(job.id);
    const index = this.queue.indexOf(job);
    if (index >= 0) this.queue.splice(index, 1);
  }

  pump() {
    if (this.checking()) return;
    if (this.pumpScheduled) {
      this.pumpAgain = true;
      return;
    }
    this.pumpScheduled = true;
    this.spawn(async () => {
      try {
        this.pumpScheduled = false;
        await this.drain();
        if (this.pumpAgain || this.queue.some(job => this.isReady(job.entry.machine))) {
          this.pumpAgain = false;
          this.pump();
        }
      } catch {
        this.pumpScheduled = false;
      }
    });
  }

  async drain() {
    for (;;) {
      for (const job of [...this.queue]) {
        if (job.entry.cancelled) {
          this.removeJob(job);
          continue;
        }
        if (!this.isReady(job.entry.machine)) {
          this.removeJob(job);
          if (job.entry.status === "queued") job.entry.status = "waiting";
          continue;
        }
        const key = machineKey(job.entry.machine);
        if ((this.running.get(key) ?? 0) >= PER_MACHINE) continue;
        this.removeJob(job);
        job.entry.status = "running";
        this.running.set(key, (this.running.get(key) ?? 0) + 1);
        const base = Promise.resolve().then(() => this.runJob(job));
        const tracked = base.catch(() => {}).finally(() => {
          const count = (this.running.get(key) ?? 1) - 1;
          if (count > 0) this.running.set(key, count);
          else this.running.delete(key);
          this.active.delete(tracked);
        });
        this.active.add(tracked);
      }
      if (!this.active.size) break;
      await Promise.race([...this.active]);
    }
  }

  async runJob(job) {
    const entry = job.entry;
    const before = this.signature();
    try {
      if (this.checking()) {
        entry.status = job.type === "logo" && entry.path && !entry.verified ? "verify" : "idle";
        return;
      }
      if (job.type === "root") await this.runRoot(entry);
      else await this.runLogo(entry);
    } catch {
      if (!entry.cancelled) this.scheduleBackoff(job.type, entry);
    }
    if (!entry.cancelled && this.signature() !== before) this.scheduleNotify();
  }

  async runRoot(entry) {
    if (this.checking()) {
      entry.status = "idle";
      return;
    }
    const opts = entry.machine ? { cwd: entry.folder, on: entry.machine } : { cwd: entry.folder };
    const result = await this.exec("git", ["rev-parse", "--git-common-dir"], opts);
    if (entry.cancelled) return;
    entry.attempts = 0;
    if (result && result.code === 0) {
      const homeDir = entry.machine ? "" : this.home();
      const common = resolveFrom(result.stdout, entry.folder, homeDir);
      if (common) entry.root = projectRoot(common, homeDir);
    }
    entry.status = "final";
  }

  async runLogo(entry) {
    if (this.checking()) {
      entry.status = entry.path && !entry.verified ? "verify" : "idle";
      return;
    }
    const path = await this.detectLogo({
      root: entry.root,
      machine: entry.machine,
      exec: this.exec,
      readTextFile: this.readTextFile,
      writeTextFile: this.writeTextFile,
      appHome: this.appHome(),
      home: this.home(),
      isWindowsHost: this.isWindowsHost(),
    });
    if (entry.cancelled) return;
    entry.attempts = 0;
    if (path) {
      entry.path = path;
      entry.status = "final";
      entry.verified = true;
      this.persistedLogos[entry.key] = path;
      this.savePersistedLogos();
      return;
    }
    entry.path = null;
    entry.status = "missing";
    entry.verified = true;
    delete this.persistedLogos[entry.key];
    this.savePersistedLogos();
    this.scheduleMissing(entry);
  }

  scheduleBackoff(type, entry) {
    entry.attempts = (entry.attempts ?? 0) + 1;
    const delay = BACKOFF_MS[entry.attempts - 1] ?? SLOW_RETRY_MS;
    entry.status = "backoff";
    this.cancelTimer(entry);
    if (this.checking()) return;
    entry.timer = this.after(delay, () => {
      entry.timer = null;
      if (entry.cancelled || this.checking()) return;
      if (!this.isReady(entry.machine)) {
        entry.status = "waiting";
        return;
      }
      entry.status = "idle";
      if (type === "root") this.requestRoot(entry);
      else this.requestLogo(entry);
      this.pump();
    });
  }

  scheduleMissing(entry) {
    if (this.checking()) return;
    this.cancelTimer(entry);
    entry.timer = this.after(LOGO_RETRY_MS, () => {
      entry.timer = null;
      if (entry.cancelled || this.checking()) return;
      if (!this.isReady(entry.machine)) {
        entry.status = "waiting";
        return;
      }
      entry.status = "idle";
      this.requestLogo(entry);
      this.pump();
    });
  }

  cancelTimer(entry) {
    if (!entry?.timer) return;
    try {
      entry.timer.cancel?.();
    } catch {}
    entry.timer = null;
  }

  signature() {
    const parts = [];
    for (const [key, entry] of this.rootEntries) parts.push(`r:${key}=${entry.root}`);
    for (const [key, entry] of this.logoEntries) parts.push(`l:${key}=${entry.path ?? ""}`);
    parts.sort();
    return parts.join("\n");
  }

  scheduleNotify() {
    if (this.checking()) return;
    this.pendingNotify = true;
    if (this.notifyTimer) return;
    this.notifyTimer = this.after(NOTIFY_BATCH_MS, () => {
      this.notifyTimer = null;
      if (!this.pendingNotify) return;
      this.pendingNotify = false;
      if (this.checking()) return;
      this.notify();
    });
  }

  prune(activeRootKeys, activeLogoKeys) {
    const roots = activeRootKeys instanceof Set ? activeRootKeys : new Set(activeRootKeys ?? []);
    const logos = activeLogoKeys instanceof Set ? activeLogoKeys : new Set(activeLogoKeys ?? []);
    for (const [key, entry] of [...this.rootEntries]) {
      if (roots.has(key)) continue;
      entry.cancelled = true;
      this.cancelTimer(entry);
      this.rootEntries.delete(key);
      this.dropQueued("root", key);
    }
    for (const [key, entry] of [...this.logoEntries]) {
      if (logos.has(key)) continue;
      entry.cancelled = true;
      this.cancelTimer(entry);
      this.logoEntries.delete(key);
      this.dropQueued("logo", key);
    }
  }

  dropQueued(type, key) {
    const id = `${type}:${key}`;
    this.queued.delete(id);
    this.queue = this.queue.filter(job => job.id !== id);
  }
}
