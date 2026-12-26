import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const sharedStore = new Map();
const storageStore = new Map();

class ElementStub {
  constructor(tag, args) {
    this.tag = tag;
    this.args = args;
    this.kids = [];
    this.calls = [];
    this.idVal = null;
    this.tooltipText = null;
    this.opacityValue = null;
    this.height = null;
    this.width = null;
    this.transitions = [];
    this.overflowHidden = false;
    this.onClick = null;
    this.onHover = null;
    this.onKeyDown = null;
    this.mouseDown = {};
    this.hasHover = false;
    this.sizeValue = null;
    this.textColor = null;
    this.bgColor = null;
    this.textSize = null;
    this.childrenWrapper = false;
    const proxy = new Proxy(this, {
      get(target, prop) {
        if (prop in target || typeof prop === "symbol") return target[prop];
        target.calls.push(String(prop));
        return (...args) => {
          target.calls.push([String(prop), ...args]);
          return proxy;
        };
      },
    });
    this.proxy = proxy;
    return proxy;
  }
  child(child) {
    this.kids.push(child);
    return this.proxy;
  }
  children(list) {
    for (const item of list) this.kids.push(item);
    return this.proxy;
  }
  when(condition, branch) {
    return condition ? branch(this.proxy) : this.proxy;
  }
  map(fn) {
    return fn(this.proxy);
  }
}

const createElement = (tag, args) => {
  const el = new ElementStub(tag, args);
  const assign = (name, value) => {
    el[name] = value;
    return el.proxy;
  };
  const methods = {
    id: (value) => assign("idVal", value),
    tooltip: (text) => assign("tooltipText", text),
    opacity: (value) => assign("opacityValue", value),
    h: (value) => assign("height", value),
    w: (value) => assign("width", value),
    size: (value) => assign("sizeValue", value),
    transition: (prop, policy) => {
      el.transitions.push({ prop, policy });
      el.calls.push(["transition", prop, policy]);
      return el.proxy;
    },
    overflow_hidden: () => assign("overflowHidden", true),
    on_click: (fn) => {
      el.onClick = fn;
      el.calls.push(["on_click"]);
      return el.proxy;
    },
    on_hover: (fn) => {
      el.onHover = fn;
      el.calls.push(["on_hover"]);
      return el.proxy;
    },
    hover: (fn) => {
      el.hasHover = true;
      el.calls.push(["hover"]);
      return el.proxy;
    },
    text_color: (value) => assign("textColor", value),
    bg: (value) => assign("bgColor", value),
    text_size: (value) => assign("textSize", value),
    on_size_change: (fn) => {
      el.onSizeChange = fn;
      return el.proxy;
    },
    on_mouse_down: (...args) => {
      const button = typeof args[0] === "string" ? args[0] : "left";
      const fn = typeof args[0] === "string" ? args[1] : args[0];
      el.mouseDown[button] = fn;
      el.calls.push(["on_mouse_down", button]);
      return el.proxy;
    },
    on_mouse_move: (fn) => el.proxy,
    on_mouse_up: (...args) => {
      const fn = typeof args[0] === "string" ? args[1] : args[0];
      el.calls.push(["on_mouse_up"]);
      return el.proxy;
    },
    on_key_down: (fn) => {
      el.onKeyDown = fn;
      el.calls.push(["on_key_down"]);
      return el.proxy;
    },
    on_key_up: (fn) => el.proxy,
    on_modifiers_changed: (fn) => el.proxy,
  };
  for (const [name, fn] of Object.entries(methods)) {
    Object.defineProperty(el, name, { value: fn, configurable: true });
  }
  return el.proxy;
};

globalThis.herdrStub = {
  exec: (command, args, options = {}) => new Promise(resolve => {
    if (options.on) {
      resolve({ code: 127, stdout: "", stderr: "remote machine unavailable" });
      return;
    }
    execFile(command, args, { cwd: options.cwd, timeout: options.timeout, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr });
    });
  }),
  readTextFile: async path => existsSync(path) ? readFileSync(path, "utf8") : null,
  writeTextFile: async () => null,
  openOverlay: options => {
    globalThis.herdrStub.overlays.push(options);
    globalThis.herdrStub.dialogs.push(options.props);
    return "overlay-1";
  },
  closeOverlay: id => {
    globalThis.herdrStub.closed.push(id);
    return null;
  },
  pickFiles: async () => null,
  props: () => globalThis.herdrStub.propsValue ?? null,
  overlays: [],
  closed: [],
  dialogs: [],
  propsValue: null,
  notify: options => globalThis.herdrStub.notices.push(options),
  notices: [],
  hc: async () => ({ code: 0, stdout: "{}", stderr: "" }),
  spaces: () => [],
  panes: () => [],
  agents: () => [],
  terminals: () => [],
  machines: () => [],
  layout: () => null,
  setAgentOrder: () => null,
  checking: () => false,
  theme: () => ({
    background: "#000000", surface: "#111111", canvas: "#121212", chrome: "#131313", popover: "#141414",
    raised: "#151515", hover: "#161616", selected: "#171717", border: "#181818", input: "#191919",
    foreground: "#eeeeee", muted: "#cccccc", dim: "#999999", accent: "#3399ff", accent_foreground: "#ffffff",
    solid: "#eeeeee", solid_foreground: "#111111", selection: "#224466", working: "#ffaa00",
    blocked: "#ff4444", done: "#44ff44", idle: "#888888", unknown: "#777777",
    ansi0: "#000000", ansi1: "#aa0000", ansi2: "#00aa00", ansi3: "#aa8800", ansi4: "#0000aa",
    ansi5: "#aa00aa", ansi6: "#00aaaa", ansi7: "#aaaaaa", ansi8: "#555555", ansi9: "#ff5555",
    ansi10: "#55ff55", ansi11: "#ffff55", ansi12: "#5555ff", ansi13: "#ff55ff", ansi14: "#55ffff",
    ansi15: "#ffffff",
  }),
  run: () => null,
  appHome: () => "",
  home: () => "/home/test",
  shared: key => sharedStore.has(key) ? sharedStore.get(key) : null,
  setShared: (key, value) => {
    globalThis.herdrStub.sharedCalls.push([key, value]);
    sharedStore.set(key, value);
    return null;
  },
  sharedCalls: [],
  window: () => ({ platform: "linux", visible: true, titlebar: "system", buttons: true, maximized: false, fullscreen: false, active: true }),
  createElement,
  reset() {
    sharedStore.clear();
    storageStore.clear();
    this.sharedCalls = [];
    this.dialogs = [];
    this.overlays = [];
    this.closed = [];
    this.propsValue = null;
    this.notices = [];
    this.pickFiles = async () => null;
    this.spaces = () => [];
    this.panes = () => [];
    this.agents = () => [];
    this.terminals = () => [];
    this.machines = () => [];
    this.layout = () => null;
    this.checking = () => false;
    this.hc = async () => ({ code: 0, stdout: "{}", stderr: "" });
    this.readTextFile = async path => existsSync(path) ? readFileSync(path, "utf8") : null;
    this.writeTextFile = async () => null;
    this.exec = (command, args, options = {}) => new Promise(resolve => {
      if (options.on) {
        resolve({ code: 127, stdout: "", stderr: "remote machine unavailable" });
        return;
      }
      execFile(command, args, { cwd: options.cwd, timeout: options.timeout, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr });
      });
    });
  },
};

globalThis.localStorage = {
  getItem: key => storageStore.has(key) ? storageStore.get(key) : null,
  setItem: (key, value) => storageStore.set(key, String(value)),
  removeItem: key => storageStore.delete(key),
  clear: () => storageStore.clear(),
};

const names = {
  "gpui-kit": ["View", "div", "svg", "image", "h_flex", "v_flex"],
  "gpui-base": ["ScrollHandle", "div", "svg", "image", "h_flex", "v_flex"],
  herdr: [
    "theme", "run", "appHome", "shared", "setShared", "writeTextFile", "window", "exec", "readTextFile",
    "openOverlay", "closeOverlay", "pickFiles", "props", "notify", "spaces", "panes", "agents", "terminals",
    "machines", "layout", "setAgentOrder", "checking", "home", "hc",
  ],
};
const stub = name => [
  "const none = () => undefined;",
  "export class View {}",
  "export class ScrollHandle {}",
  ...names[name].map(item => {
    if (item === "div" || item === "h_flex" || item === "v_flex" || item === "svg" || item === "image") {
      return `export const ${item} = (...args) => globalThis.herdrStub.createElement("${item}", args);`;
    }
    if (item === "View" || item === "ScrollHandle") return "";
    return `export const ${item} = (...args) => globalThis.herdrStub.${item}(...args);`;
  }),
].join("\n");
registerHooks({
  resolve: (specifier, context, next) => names[specifier]
    ? { url: `data:text/javascript,${encodeURIComponent(stub(specifier))}`, shortCircuit: true }
    : next(specifier, context),
});
