import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  appHome,
  closeOverlay,
  exec,
  notify,
  pickFiles,
  props,
  readTextFile,
  setShared,
  shared,
  theme,
  window,
  writeTextFile,
} from "herdr";
import { resetChosenIcon, saveChosenIcon } from "./icons.js";
import { resetRemoteIcon, saveRemoteIcon } from "./sharedicons.js";

export const ICON_REQUEST_KEY = "projects.iconRequest";

function isWindowsHost() {
  return window()?.platform === "windows" || /^[A-Za-z]:[\\/]/.test(String(appHome() || ""));
}

export function isProjectMenu(value) {
  return value?.menu === "project";
}

function bump() {
  const current = Number(shared("projects.config")) || 0;
  setShared("projects.config", current + 1);
}

function notifySaveFailure(result) {
  if (result.status === "too_big") {
    notify({ title: "Icon is too large", body: "Choose an image under 5 MB.", level: "warning" });
  } else if (result.status === "bad_type") {
    notify({ title: "Unsupported icon type", body: "Use png, jpg, jpeg, webp, gif, svg or ico.", level: "warning" });
  } else if (result.status === "invalid_config") {
    notify({ title: "projects.json is not valid JSON", body: "The icon was not changed.", level: "error" });
  } else {
    notify({ title: "Could not save the icon", body: "The icon was not changed.", level: "error" });
  }
}

function notifyResetFailure(result) {
  if (result.status === "invalid_config") {
    notify({ title: "projects.json is not valid JSON", body: "The icon was not changed.", level: "error" });
  } else {
    notify({ title: "Could not remove the icon", body: "The icon was not changed.", level: "error" });
  }
}

export async function chooseIcon({ rootPath, machine = null }) {
  let files;
  try {
    files = await pickFiles({ prompt: "Use as icon" });
  } catch {
    notify({ title: "Could not open the file picker", body: "The icon was not changed.", level: "error" });
    return;
  }
  if (!files || !files.length) return;
  if (!machine) {
    let result;
    try {
      result = await saveChosenIcon({
        sourcePath: files[0],
        rootPath,
        machine,
        appHome: appHome(),
        isWindowsHost: isWindowsHost(),
        exec,
        readTextFile,
        writeTextFile,
        now: Date.now(),
      });
    } catch {
      result = { status: "copy_failed", changed: false };
    }
    if (result.status === "saved") {
      bump();
      return;
    }
    notifySaveFailure(result);
    return;
  }
  let result;
  try {
    result = await saveRemoteIcon({
      sourcePath: files[0],
      rootPath,
      machine,
      appHome: appHome(),
      isWindowsHost: isWindowsHost(),
      exec,
      readTextFile,
      writeTextFile,
      now: Date.now(),
    });
  } catch {
    result = { status: "write_failed", changed: false };
  }
  if (result.status === "saved") {
    bump();
    return;
  }
  if (result.status === "too_big" || result.status === "bad_type" || result.status === "invalid_config") {
    notifySaveFailure(result);
    return;
  }
  let local;
  try {
    local = await saveChosenIcon({
      sourcePath: files[0],
      rootPath,
      machine,
      appHome: appHome(),
      isWindowsHost: isWindowsHost(),
      exec,
      readTextFile,
      writeTextFile,
      now: Date.now(),
    });
  } catch {
    local = { status: "copy_failed", changed: false };
  }
  if (local.status === "saved") {
    bump();
    notify({
      title: "Icon saved only on this computer",
      body: `Could not save it on ${machine}.`,
      level: "warning",
    });
    return;
  }
  notifySaveFailure(local);
}

export async function resetIcon({ rootPath, machine = null }) {
  if (!machine) {
    let result;
    try {
      result = await resetChosenIcon({
        rootPath,
        machine,
        appHome: appHome(),
        isWindowsHost: isWindowsHost(),
        exec,
        readTextFile,
        writeTextFile,
      });
    } catch {
      result = { status: "write_failed", changed: false };
    }
    if (result.status === "reset") {
      bump();
      return;
    }
    if (result.status !== "not_set") notifyResetFailure(result);
    return;
  }
  let result;
  try {
    result = await resetRemoteIcon({
      rootPath,
      machine,
      appHome: appHome(),
      isWindowsHost: isWindowsHost(),
      exec,
      readTextFile,
      writeTextFile,
    });
  } catch {
    result = { status: "write_failed", changed: false, ownerStatus: "write_failed", localStatus: "write_failed" };
  }
  const ownerFailed = result.ownerStatus !== "reset" && result.ownerStatus !== "not_set";
  if (ownerFailed) {
    if (result.changed) bump();
    notify({
      title: "Could not remove the icon",
      body: `It is still set on ${machine}.`,
      level: "warning",
    });
    return;
  }
  if (result.status === "invalid_config" || result.localStatus === "invalid_config") {
    if (result.changed) bump();
    notifyResetFailure({ status: "invalid_config" });
    return;
  }
  if (result.status === "reset") {
    bump();
    return;
  }
  if (result.status === "not_set") return;
  notifyResetFailure(result);
}

export function runIconRequest(request) {
  return request.action === "reset" ? resetIcon(request) : chooseIcon(request);
}

export default class ProjectIconMenu {
  init(initProps, cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const current = props() ?? initProps ?? {};
    this.hasIcon = Boolean(current.hasIcon);
  }

  items() {
    const list = [{ label: "Choose icon…", icon: "files", action: "choose" }];
    if (this.hasIcon) list.push({ label: "Use automatic icon", icon: "square-pen", action: "reset" });
    return list;
  }

  choose(index) {
    const item = this.items()[index];
    if (!item) return;
    const { owner, rootPath, machine = null, overlay } = props() ?? {};
    const nonce = `${Date.now()}-${Math.random()}`;
    setShared(ICON_REQUEST_KEY, { owner, nonce, action: item.action, rootPath, machine });
    closeOverlay(overlay);
  }

  render(cx) {
    const t = theme();
    const list = this.items();
    return v_flex()
      .id("project-menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((event, keyCx) => {
        if (event.key === "down") this.at = (this.at + 1) % list.length;
        else if (event.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (event.key === "enter") this.choose(this.at);
        else if (event.key === "escape") closeOverlay(props()?.overlay);
        else return;
        keyCx.notify();
      })
      .children(
        list.map((item, index) =>
          v_flex().child(
            h_flex()
              .id(`project-menu-item-${index}`)
              .h(31)
              .px(8)
              .gap(9)
              .rounded(7)
              .items_center()
              .justify_between()
              .text_color(t.foreground)
              .when(index === this.at, el => el.bg(t.selected))
              .hover(style => style.bg(t.hover))
              .on_click(() => this.choose(index))
              .child(svg(`mods/workspace-chrome/${item.icon}.svg`).size(14).flex_none().text_color(t.muted))
              .child(div().flex_1().child(item.label)),
          ),
        ),
      );
  }
}
