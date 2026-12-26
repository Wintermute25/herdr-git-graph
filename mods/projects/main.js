import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  spaces,
  panes,
  agents,
  terminals,
  machines,
  home,
  appHome,
  run,
  exec,
  hc,
  readTextFile,
  writeTextFile,
  checking,
  theme,
  shared,
  openOverlay,
  props,
  setAgentOrder,
  window,
  layout,
} from "herdr";
import { agentTitle, agentTooltip, duration, mostUrgent } from "./agentstate.js";
import { agentMark, hoverAgent, hoveredAgent, programIcon } from "./agentview.js";
import { MASTER_SKILL, toggleMasterRole } from "./master.js";
import { appRelative, hash } from "./paths.js";
import { branchVisible, buildProjects, normalizeFolder, spaceFolder, terminalLabel } from "./model.js";
import { machineGroups } from "./machines.js";
import { Lookups } from "./lookups.js";
import { SharedIcons } from "./sharedicons.js";
import { parseConfigText } from "./icons.js";
import { loginRow, machineHeader, newSpaceRow } from "./machineview.js";
import { rail } from "./rail.js";
import ProjectIconMenu, { ICON_REQUEST_KEY, isProjectMenu, runIconRequest } from "./iconmenu.js";
import { spaceFolder as newTabFolder } from "./target.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
const FOLDED_KEY = "projects.folded";
const MACHINE_FOLDED_KEY = "projects.machinesFolded";
const DURATION_MS = 30000;
const HOVER_DWELL_MS = 70;
const CLOSING_MS = 160;

function createMailbox() {
  const items = [];
  const waiters = [];
  return {
    next() {
      if (items.length) return Promise.resolve(items.shift());
      return new Promise(resolve => waiters.push(resolve));
    },
    push(fn) {
      const resolve = waiters.shift();
      if (resolve) resolve(fn);
      else items.push(fn);
    },
  };
}

function isWindowsHost() {
  return window()?.platform === "windows" || /^[A-Za-z]:[\\/]/.test(String(appHome() || ""));
}

function loadSet(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}

function projectTooltip(project) {
  return `${project.name} · ${project.machine ?? "This computer"}\n${project.displayPath}`;
}

export default class Projects extends View {
  init(_props, cx) {
    const currentProps = props() ?? _props;
    if (isProjectMenu(currentProps)) {
      this.menu = new ProjectIconMenu();
      this.menu.init(currentProps, cx);
      return;
    }
    this.copyId = `${Date.now()}-${Math.random()}`;
    this.iconRequest = null;
    this.mailbox = createMailbox();
    cx.spawn(async taskCx => {
      for (;;) {
        const fn = await this.mailbox.next();
        try {
          fn(taskCx);
        } catch {}
      }
    });
    this.masterSkill = false;
    this.config = null;
    this.configLoaded = false;
    this.configCounter = shared("projects.config") ?? 0;
    this.folded = loadSet(FOLDED_KEY);
    this.machinesFolded = loadSet(MACHINE_FOLDED_KEY);
    this.closing = new Set();
    this.closingTimers = new Map();
    this.coreMachines = [];
    this.hoveredRow = null;
    this.hoveredAddress = null;
    this.hoverPending = null;
    this.hoverTimer = null;
    this.copiedLogin = null;
    this.durationRows = [];
    this.durationLabels = "";
    this.timer = null;
    this.machinePollTimer = null;
    this.configPollTimer = null;
    this.visible = window()?.visible !== false;
    this.machinesSig = JSON.stringify(machines());
    this.lookups = new Lookups({
      exec,
      readTextFile,
      writeTextFile,
      home,
      appHome,
      isWindowsHost,
      storage: globalThis.localStorage,
      checking,
      spawn: fn => this.spawn(fn),
      after: (ms, fn) => this.after(ms, fn),
      notify: () => this.notify(),
      machineLayout: () => machines(),
    });
    this.sharedIcons = new SharedIcons({
      exec,
      readTextFile,
      writeTextFile,
      storage: globalThis.localStorage,
      spawn: fn => this.spawn(fn),
      after: (ms, fn) => this.after(ms, fn),
      notify: () => this.notify(),
      checking,
      appHome,
      isWindowsHost,
    });
    this.sharedIcons.setVisible(this.visible);
    if (!checking()) {
      this.loadConfig();
      this.findMasterSkill();
      this.refreshMachines();
      if (this.visible) this.arm(cx);
    }
  }

  post(fn) {
    this.mailbox.push(fn);
  }

  spawn(fn) {
    this.post(cx => { cx.spawn(fn); });
  }

  notify() {
    this.post(cx => cx.notify());
  }

  after(ms, fn) {
    const handle = {
      cancelled: false,
      inner: null,
      cancel() {
        handle.cancelled = true;
        try {
          handle.inner?.cancel?.();
        } catch {}
        handle.inner = null;
      },
    };
    this.post(cx => {
      if (handle.cancelled || checking()) return;
      handle.inner = cx.timer.after(ms, timerCx => {
        handle.inner = null;
        if (handle.cancelled || checking()) return;
        fn(timerCx);
      });
    });
    return handle;
  }

  arm(cx) {
    if (checking()) return;
    this.stopTimer();
    if (window()?.visible === false) {
      this.visible = false;
      this.sharedIcons?.setVisible(false);
      this.stopConfigPoll();
      return;
    }
    this.visible = true;
    this.sharedIcons?.setVisible(true);
    this.timer = cx.timer.every(DURATION_MS, timerCx => this.tick(timerCx));
    this.scheduleMachinePoll(this.pollInterval());
    this.scheduleConfigPoll();
  }

  stopTimer() {
    if (!this.timer) return;
    this.timer.cancel();
    this.timer = null;
  }

  stopMachinePoll() {
    if (!this.machinePollTimer) return;
    this.machinePollTimer.cancel?.();
    this.machinePollTimer = null;
  }

  stopConfigPoll() {
    if (!this.configPollTimer) return;
    this.configPollTimer.cancel?.();
    this.configPollTimer = null;
  }

  scheduleConfigPoll(delay = 60000) {
    this.stopConfigPoll();
    if (checking()) return;
    if (window()?.visible === false) return;
    const handle = this.after(delay, () => {
      if (this.configPollTimer === handle) this.configPollTimer = null;
      this.pollConfig();
    });
    this.configPollTimer = handle;
  }

  pollConfig() {
    if (checking()) return;
    if (window()?.visible === false) {
      this.visible = false;
      this.stopTimer();
      this.stopMachinePoll();
      this.stopConfigPoll();
      this.sharedIcons?.setVisible(false);
      return;
    }
    this.loadConfig(true);
    this.scheduleConfigPoll();
  }

  pollInterval() {
    const remote = this.coreMachines.some(machine => machine?.name) || spaces().some(space => space.machine);
    return remote ? 15000 : 60000;
  }

  scheduleMachinePoll(delay) {
    this.stopMachinePoll();
    if (checking()) return;
    if (window()?.visible === false) return;
    const handle = this.after(delay, () => {
      if (this.machinePollTimer === handle) this.machinePollTimer = null;
      this.pollMachines();
    });
    this.machinePollTimer = handle;
  }

  pollMachines() {
    if (checking()) return;
    if (window()?.visible === false) {
      this.visible = false;
      this.stopTimer();
      this.stopMachinePoll();
      this.stopConfigPoll();
      this.sharedIcons?.setVisible(false);
      return;
    }
    this.refreshMachines();
    this.scheduleMachinePoll(this.pollInterval());
  }

  refreshMachines() {
    if (checking()) return;
    this.spawn(async () => {
      await Promise.resolve();
      if (checking()) return;
      let next = this.coreMachines;
      try {
        const result = await hc(["machine", "ls", "--json"]);
        if (result && result.code === 0) {
          const parsed = JSON.parse(result.stdout);
          next = (parsed.machines ?? []).filter(machine => machine && !machine.temporary);
        }
      } catch {}
      if (checking()) return;
      if (JSON.stringify(next) !== JSON.stringify(this.coreMachines)) {
        this.coreMachines = next;
        this.notify();
        if (this.visible) this.scheduleMachinePoll(this.pollInterval());
      }
    });
  }

  currentDurationLabels(now) {
    return this.durationRows.map(row => duration(now - row.since)).join("|");
  }

  tick(cx) {
    if (window()?.visible === false) {
      this.visible = false;
      this.stopTimer();
      this.stopMachinePoll();
      this.stopConfigPoll();
      this.sharedIcons?.setVisible(false);
      return;
    }
    const labels = this.currentDurationLabels(Date.now());
    if (labels !== this.durationLabels) {
      this.durationLabels = labels;
      cx.notify();
    }
  }

  findMasterSkill() {
    this.spawn(async () => {
      await Promise.resolve();
      try {
        this.masterSkill = Boolean(await readTextFile(`${home()}/${MASTER_SKILL}`));
      } catch {}
    });
  }

  loadConfig(force = false) {
    if (checking()) return;
    if (this.configLoaded && !force) return;
    this.configLoaded = true;
    this.spawn(async () => {
      await Promise.resolve();
      let config = null;
      try {
        const text = await readTextFile(`${appHome()}/projects.json`);
        const parsed = parseConfigText(text);
        if (parsed.ok) config = parsed.config;
      } catch {}
      if (checking()) return;
      if (config === null) return;
      if (JSON.stringify(config) !== JSON.stringify(this.config ?? {})) {
        this.config = config;
        this.notify();
      }
    });
  }

  clearHoverTimer() {
    if (!this.hoverTimer) return;
    try {
      this.hoverTimer.cancel?.();
    } catch {}
    this.hoverTimer = null;
  }

  clearActiveHover() {
    if (this.hoveredRow === null) return false;
    const address = this.hoveredAddress;
    this.hoveredRow = null;
    this.hoveredAddress = null;
    if (address) hoverAgent(address, false);
    return true;
  }

  pointerHover(id, address, on, cx) {
    if (checking()) return;
    if (on) {
      if (this.hoverPending === id) return;
      this.clearHoverTimer();
      this.hoverPending = null;
      if (this.hoveredRow !== null && this.hoveredRow !== id) this.clearActiveHover();
      this.hoverPending = id;
      const token = id;
      this.hoverTimer = cx.timer.after(HOVER_DWELL_MS, timerCx => {
        this.hoverTimer = null;
        if (this.hoverPending !== token) return;
        this.hoverPending = null;
        this.hoveredRow = token;
        this.hoveredAddress = address ?? null;
        if (address) hoverAgent(address, true);
        timerCx.notify();
      });
      return;
    }
    if (this.hoverPending === id) {
      this.hoverPending = null;
      this.clearHoverTimer();
      return;
    }
    if (this.hoveredRow === id) {
      this.hoveredRow = null;
      this.hoveredAddress = null;
      if (address) hoverAgent(address, false);
      cx.notify();
    }
  }

  overrideFor(project) {
    return project.override ?? null;
  }

  openProjectMenu(project) {
    const shared = Boolean(
      project.machine && this.sharedIcons.iconFor(project.rootPath, project.machine),
    );
    openOverlay({
      mod: "projects",
      kind: "popup",
      width: 200,
      props: {
        menu: "project",
        owner: this.copyId,
        rootPath: project.rootPath,
        machine: project.machine ?? null,
        hasIcon: Boolean(project.override?.icon || shared),
      },
    });
  }

  takeIconRequest() {
    const request = shared(ICON_REQUEST_KEY);
    if (checking() || request?.owner !== this.copyId || request.nonce === this.iconRequest) return;
    this.iconRequest = request.nonce;
    this.spawn(() => runIconRequest(request));
  }

  logoFor(project) {
    const override = this.overrideFor(project);
    if (override?.icon) return override.icon;
    if (project.machine) {
      const shared = this.sharedIcons.iconFor(project.rootPath, project.machine);
      if (shared) return shared;
    }
    if (!project.rootPath) return null;
    return this.lookups.logo(project.rootPath, project.machine);
  }

  projectColor(project, t) {
    const override = this.overrideFor(project);
    if (override?.color) {
      const color = String(override.color);
      return color.startsWith("#") ? color : t[color] ?? color;
    }
    const colors = shared("space.colors") ?? {};
    const stored = project.primary ? colors[project.primary.id] : null;
    if (stored) {
      const color = String(stored);
      return color.startsWith("#") ? color : t[color] ?? color;
    }
    return t[`ansi${(hash(project.rootPath || project.key) % 6) + 1}`] ?? t.accent;
  }

  initial(project) {
    if (project.name === "~") return "~";
    return [...String(project.name || "?")][0]?.toUpperCase() ?? "?";
  }

  projectStatus(project) {
    const state = mostUrgent(project.items.filter(item => item.kind === "agent").map(item => item.agent.status));
    return state === "idle" ? null : state;
  }

  logo(project, size, t) {
    const source = this.logoFor(project);
    if (source) {
      const path = String(source);
      if (path.toLowerCase().endsWith(".svg")) return svg(path).size(size).flex_none().text_color(t.foreground);
      return image(appRelative(path, appHome())).w(size).h(size).rounded(size >= 24 ? 7 : 4).flex_none();
    }
    return div()
      .size(size)
      .flex_none()
      .rounded(size >= 24 ? 7 : 5)
      .bg(this.projectColor(project, t))
      .flex()
      .items_center()
      .justify_center()
      .text_size(size >= 24 ? 13 : 10.5)
      .font_bold()
      .text_color(t.accent_foreground)
      .child(this.initial(project));
  }

  glyph(t, size) {
    return div().size(size).flex_none().flex().items_center().justify_center().text_size(size - 3).text_color(t.dim).child("›");
  }

  branchTick(t, top) {
    return div().absolute().left(-9).top(top).w(6).h(1).flex_none().bg(t.border);
  }

  treeLine(t, height, top, last) {
    return div().absolute().left(-9).top(0).w(1).flex_none().bg(t.border).h(last ? top : height + 2);
  }

  needsYou(t) {
    return div().flex_none().px(6).h(17).rounded(5).bg(t.blocked + "26").text_size(10).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
  }

  mini(item, t, offline) {
    const program = item.kind === "agent" ? item.agent.program : item.pane.program;
    const status = offline ? null : item.kind === "agent" ? item.agent.status : null;
    const icon = programIcon(program, 12, t.muted);
    return div()
      .relative()
      .size(12)
      .flex_none()
      .child(icon ?? div().size(12).rounded(3).bg(t.raised).flex().items_center().justify_center().text_size(7).text_color(t.dim).child("•"))
      .when(!offline && (status === "working" || status === "blocked"), el =>
        el.child(div().absolute().right(-1).bottom(-1).size(4).rounded(2).bg(t[status] ?? t.dim)),
      );
  }

  addButton(project, index, t) {
    return div()
      .id(`project-add-${index}`)
      .size(18)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .hover(el => el.bg(t.hover).text_color(t.foreground))
      .tooltip(`New tab in ${project.name}`)
      .on_click((_event, cx) => {
        cx.stop_propagation();
        const folder = newTabFolder(project.primary, panes());
        run("tab.new", { space: project.primary.id, ...(folder ? { folder } : {}) });
      })
      .child(svg("mods/workspace-chrome/plus.svg").size(12));
  }

  chevron(project, index, folded, t) {
    return div()
      .id(`project-fold-${index}`)
      .size(16)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .hover(el => el.bg(t.hover))
      .on_click((_event, cx) => {
        cx.stop_propagation();
        if (folded) {
          this.folded.delete(project.key);
          this.closing.delete(project.key);
          this.clearClosing(project.key);
        } else {
          this.folded.add(project.key);
          this.closing.add(project.key);
          this.scheduleClosing(project.key, cx);
        }
        if (!checking()) {
          try {
            localStorage.setItem(FOLDED_KEY, JSON.stringify([...this.folded]));
          } catch {}
        }
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).text_color(t.dim));
  }

  scheduleClosing(key, cx) {
    this.clearClosing(key);
    const timer = cx.timer.after(CLOSING_MS, timerCx => {
      this.closingTimers.delete(key);
      if (!this.closing.has(key)) return;
      this.closing.delete(key);
      timerCx.notify();
    });
    this.closingTimers.set(key, timer);
  }

  clearClosing(key) {
    const timer = this.closingTimers.get(key);
    if (!timer) return;
    try {
      timer.cancel?.();
    } catch {}
    this.closingTimers.delete(key);
  }

  projectRow(project, index, t, offline) {
    const folded = this.folded.has(project.key);
    const active = project.spaces.some(space => space.active);
    const blocked = !offline && project.items.some(item => item.kind === "agent" && item.agent.status === "blocked");
    const done = !offline && project.items.some(item => item.kind === "agent" && item.agent.status === "done");
    const extras = folded ? Math.max(0, project.items.length - 4) : 0;
    const rowId = `project:${project.key}`;
    return h_flex()
      .id(`project-${index}`)
      .relative()
      .h(34)
      .px(6)
      .py(4)
      .gap(8)
      .rounded(8)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .tooltip(projectTooltip(project))
      .hover(style => style.bg(t.hover))
      .on_hover((on, cx) => this.pointerHover(rowId, null, on, cx))
      .on_mouse_down("right", (event, cx) => {
        cx?.stop_propagation?.();
        event?.stop_propagation?.();
        this.openProjectMenu(project);
      })
      .on_click(() => run("space.select", { id: project.primary.id }))
      .child(this.logo(project, 30, t))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            div()
              .truncate()
              .text_size(13)
              .when(active, el => el.font_semibold().text_color(t.foreground))
              .when(!active, el => el.font_medium().text_color(t.muted))
              .child(project.name),
          ),
      )
      .when(blocked, el => el.child(this.needsYou(t)))
      .when(!blocked && done && folded, el => el.child(div().size(7).flex_none().rounded(4).bg(t.done ?? t.accent)))
      .when(folded && project.items.length > 0, el =>
        el.child(h_flex().flex_none().gap(3).items_center().children(project.items.slice(0, 4).map(item => this.mini(item, t, offline)))),
      )
      .when(folded && extras > 0, el => el.child(div().flex_none().text_size(10).text_color(t.dim).child(`+${extras}`)))
      .when(this.hoveredRow === rowId && !offline, el => el.child(this.addButton(project, index, t)))
      .child(this.chevron(project, index, folded, t));
  }

  itemRow(item, t, now, offline, project, last) {
    const agent = item.kind === "agent" ? item.agent : null;
    const pane = item.kind === "terminal" ? item.pane : null;
    const address = agent ? agent.address : pane.terminal;
    const isMaster = Boolean(item.master);
    const program = agent ? agent.program : pane.program;
    const focused = agent ? agent.focused : pane.focused;
    const homeDir = project.machine ? "" : home();
    const title = agent ? agentTitle(agent) : terminalLabel(pane, project.rootPath, homeDir);
    const showBranch = !item.removed && branchVisible(item.branch);
    const rowHeight = this.itemHeight(item);
    const center = rowHeight / 2;
    const rowId = `item:${project.key}:${address}`;
    const hovered = this.hoveredRow === rowId;
    const showStar = !offline && (isMaster || (hovered && this.masterSkill));
    const showDuration = !offline && !showStar && Boolean(agent?.since);
    if (showDuration) this.durationRows.push({ since: agent.since });
    const icon = programIcon(program, 15, focused ? t.foreground : t.muted);
    return h_flex()
      .id(`project-item-${hash(address)}`)
      .relative()
      .h(rowHeight)
      .flex_none()
      .items_center()
      .gap(8)
      .rounded(8)
      .cursor_pointer()
      .pl(8)
      .pr(8)
      .when(focused, el => el.bg(t.selected))
      .when(isMaster && !offline, el => el.bg(focused ? t.ansi3 + "33" : t.ansi3 + "18"))
      .when(!focused && Boolean(agent) && hoveredAgent() === agent?.address, el => el.bg(t.hover))
      .when(!focused, el => el.hover(style => style.bg(isMaster && !offline ? t.ansi3 + "26" : t.hover)))
      .when(Boolean(agent), el => el.tooltip(agentTooltip(agent, now)))
      .on_hover((on, cx) => this.pointerHover(rowId, agent?.address ?? null, on, cx))
      .on_click(() => {
        if (agent) {
          run("agent.focus", { terminal: agent.address });
          return;
        }
        run("space.select", { id: item.space.id });
        run("tab.select", { id: pane.tab });
        run("pane.focus", { pane: pane.pane });
      })
      .child(this.treeLine(t, rowHeight, center, last))
      .child(this.branchTick(t, center))
      .child(icon ?? this.glyph(t, 15))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            div()
              .truncate()
              .text_size(12.5)
              .when(focused, el => el.font_medium().text_color(t.foreground))
              .when(!focused, el => el.text_color(t.muted))
              .when(isMaster && !offline, el => el.font_medium().text_color(t.ansi3))
              .child(title),
          )
          .when(showBranch, el =>
            el.child(
              h_flex()
                .items_center()
                .gap(4)
                .min_w(0)
                .child(svg("mods/workspace-chrome/branch.svg").size(9.5).flex_none().text_color(t.dim))
                .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(item.branch)),
            ),
          )
          .when(item.removed, el =>
            el.child(div().min_w(0).truncate().text_size(10.5).text_color(t.ansi3).child("folder removed")),
          ),
      )
      .when(showStar || showDuration, el =>
        el.child(
          div()
            .w(22)
            .flex_none()
            .flex()
            .items_center()
            .justify_end()
            .when(showStar, slot =>
              slot.child(
                div()
                  .size(16)
                  .flex_none()
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(4)
                  .cursor_pointer()
                  .text_size(11)
                  .text_color(isMaster ? t.ansi3 : t.dim)
                  .hover(style => style.bg(t.hover).text_color(t.ansi3))
                  .tooltip(isMaster ? "Remove Master role" : "Set as Master")
                  .on_click((_event, clickCx) => {
                    clickCx.stop_propagation();
                    if (checking()) return;
                    toggleMasterRole(hc, address, isMaster).then(() => this.notify()).catch(() => {});
                  })
                  .child(isMaster ? "★" : "☆"),
              ),
            )
            .when(showDuration && !showStar, slot =>
              slot.child(div().flex_none().text_size(10.5).text_color(t.dim).child(duration(now - agent.since))),
            ),
        ),
      )
      .child(agent ? agentMark(offline ? "idle" : agent.status, 13, t) : div().size(5).flex_none().rounded(3).bg(pane.focused ? t.accent : t.dim));
  }

  itemHeight(item) {
    return item.removed || branchVisible(item.branch) ? 38 : 30;
  }

  childrenHeight(project) {
    const items = project.items;
    if (!items.length) return 0;
    return items.reduce((sum, item) => sum + this.itemHeight(item), 0) + (items.length - 1) * 2;
  }

  projectTree(project, t, now, offline) {
    return v_flex()
      .flex_none()
      .ml(20)
      .pl(9)
      .gap(2)
      .children(project.items.map((item, index) => this.itemRow(item, t, now, offline, project, index === project.items.length - 1)));
  }

  projectCard(project, index, t, now, offline) {
    const active = project.spaces.some(space => space.active);
    const expanded = !this.folded.has(project.key);
    const closing = this.closing.has(project.key);
    const height = this.childrenHeight(project);
    return v_flex()
      .flex_none()
      .p(5)
      .gap(4)
      .rounded(11)
      .when(offline, el => el.opacity(0.5))
      .when(active, el => el.bg(t.surface).border_1().border_color(t.border))
      .when(!active, el => el.border_1().border_color(t.chrome))
      .child(this.projectRow(project, index, t, offline))
      .child(
        v_flex()
          .id(`project-children-${hash(project.key)}`)
          .flex_none()
          .overflow_hidden()
          .h(expanded ? height : 0)
          .transition("height", { duration: 140, easing: "ease-out" })
          .when((expanded || closing) && project.items.length > 0, el => el.child(this.projectTree(project, t, now, offline))),
      );
  }

  toggleMachineFold(machine, cx) {
    const key = machine ?? "";
    if (this.machinesFolded.has(key)) this.machinesFolded.delete(key);
    else this.machinesFolded.add(key);
    if (!checking()) {
      try {
        localStorage.setItem(MACHINE_FOLDED_KEY, JSON.stringify([...this.machinesFolded]));
      } catch {}
    }
    cx?.notify?.();
  }

  header(t, hasHeaders) {
    return h_flex()
      .h(31)
      .pl(16)
      .pr(10)
      .items_center()
      .justify_between()
      .flex_none()
      .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Projects"))
      .when(!hasHeaders, el =>
        el.child(
          div()
            .id("projects-new")
            .size(26)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(6)
            .cursor_pointer()
            .hover(style => style.bg(t.hover).text_color(t.foreground))
            .tooltip("New space")
            .on_click(() => run("space.new"))
            .child(svg("mods/workspace-chrome/plus.svg").size(14)),
        ),
      );
  }

  render(cx) {
    if (this.menu) return this.menu.render(cx);
    this.takeIconRequest();
    const t = theme();
    const configCounter = shared("projects.config") ?? 0;
    let sharedForce = false;
    if (configCounter !== this.configCounter) {
      this.configCounter = configCounter;
      this.loadConfig(true);
      this.scheduleConfigPoll();
      sharedForce = true;
    }
    if (!this.visible && window()?.visible !== false && !checking()) {
      this.arm(cx);
      this.refreshMachines();
    }
    const layouts = machines();
    const layoutsSig = JSON.stringify(layouts);
    if (layoutsSig !== this.machinesSig) {
      this.machinesSig = layoutsSig;
      if (!checking()) this.refreshMachines();
    }
    this.lookups.setMachines(layouts);
    const allSpaces = spaces();
    const allPanes = panes();
    const allAgents = agents();
    const allTerminals = terminals();
    const homeDir = home();
    const roots = {};
    const rootKeys = new Set();
    for (const space of allSpaces) {
      const folder = spaceFolder(space, allPanes);
      const actual = normalizeFolder(folder, space.machine, homeDir);
      const key = `${space.machine || ""}:${actual}`;
      rootKeys.add(key);
      roots[key] = this.lookups.wantRoot(actual, space.machine ?? null);
    }
    const projects = buildProjects({
      spaces: allSpaces,
      panes: allPanes,
      agents: allAgents,
      terminals: allTerminals,
      roots,
      overrides: this.config ?? {},
      home: homeDir,
    });
    const logoKeys = new Set();
    for (const project of projects) {
      if (!project.rootPath) continue;
      logoKeys.add(`${project.machine || ""}:${project.rootPath}`);
      this.lookups.wantLogo(project.rootPath, project.machine);
    }
    this.lookups.prune(rootKeys, logoKeys);
    this.lookups.pump();
    const order = projects.flatMap(project =>
      project.items.filter(item => item.kind === "agent").map(item => item.agent.address),
    );
    setAgentOrder(order);
    const groups = machineGroups({ layouts, core: this.coreMachines, projects });
    const hasHeaders = groups.some(group => Boolean(group.machine));
    const connected = new Map(groups.map(group => [group.machine ?? null, group.connected]));
    const offlineOf = project => Boolean(project.machine) && !(connected.get(project.machine) ?? false);
    const sharedConnected = new Set(
      groups.filter(group => group.machine && group.connected).map(group => group.machine),
    );
    const sharedVisible = window()?.visible !== false && this.visible;
    this.sharedIcons.update({
      projects,
      connected: sharedConnected,
      visible: sharedVisible,
      force: sharedForce,
    });
    this.durationRows = [];
    const now = Date.now();
    if (narrow()) {
      this.durationLabels = "";
      return rail(this, t, groups, hasHeaders, offlineOf);
    }
    const cards = [];
    if (!hasHeaders) {
      groups.flatMap(group => group.projects).forEach((project, index) => {
        cards.push(this.projectCard(project, index, t, now, offlineOf(project)));
      });
    } else {
      let index = 0;
      for (const group of groups) {
        const folded = this.machinesFolded.has(group.machine ?? "");
        cards.push(machineHeader(this, group, t, cx, folded));
        if (group.state === "needs_login") cards.push(loginRow(this, group, t));
        if (folded) continue;
        if (group.projects.length) {
          for (const project of group.projects) {
            cards.push(this.projectCard(project, index++, t, now, offlineOf(project)));
          }
        } else if (group.connected) {
          cards.push(newSpaceRow(group, t));
        }
      }
    }
    this.durationLabels = this.currentDurationLabels(now);
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(this.header(t, hasHeaders))
      .child(
        v_flex()
          .id("projects-list")
          .flex_1()
          .min_h(0)
          .px(8)
          .pt(4)
          .pb(14)
          .gap(8)
          .overflow_y_scrollbar()
          .mode("always")
          .children(cards),
      );
  }
}
