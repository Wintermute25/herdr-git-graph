import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run } from "herdr";

export function machineHeader(view, group, t, cx, folded) {
  const key = group.machine ?? "local";
  const connected = group.connected;
  const icon = `mods/workspace-chrome/${group.machine ? "server" : "monitor"}.svg`;
  return h_flex()
    .id(`machine-${key}`)
    .h(26)
    .flex_none()
    .px(6)
    .gap(7)
    .rounded(6)
    .items_center()
    .text_size(11)
    .text_color(t.dim)
    .cursor_pointer()
    .hover(style => style.bg(t.hover))
    .when(Boolean(group.why), el => el.tooltip(group.why))
    .on_click((_event, clickCx) => {
      clickCx?.stop_propagation?.();
      view.toggleMachineFold(group.machine, clickCx ?? cx);
    })
    .child(svg(icon).size(13).flex_none())
    .child(div().flex_1().min_w(0).truncate().child(group.title))
    .when(Boolean(group.stateText), el => el.child(div().flex_none().child(group.stateText)))
    .when(connected, el =>
      el.child(
        div()
          .id(`machine-add-${key}`)
          .size(18)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(4)
          .cursor_pointer()
          .hover(style => style.bg(t.hover).text_color(t.foreground))
          .tooltip(`New space on ${group.title}`)
          .on_click((event, clickCx) => {
            clickCx?.stop_propagation?.();
            event?.stop_propagation?.();
            run("space.new", { machine: group.machine ?? "" });
          })
          .child(svg("mods/workspace-chrome/plus.svg").size(12)),
      ),
    )
    .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
    .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none());
}

export function loginRow(view, group, t) {
  const command = `hc machine login ${group.machine}`;
  return v_flex()
    .px(8)
    .pb(6)
    .gap(3)
    .flex_none()
    .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
    .child(
      h_flex()
        .gap(5)
        .items_center()
        .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(11).text_color(t.muted).child(command))
        .child(
          div()
            .id(`machine-login-copy-${group.machine}`)
            .flex_none()
            .px(5)
            .py(2)
            .rounded(4)
            .text_size(11)
            .text_color(t.foreground)
            .bg(t.raised)
            .cursor_pointer()
            .hover(style => style.bg(t.hover))
            .on_click((event, clickCx) => {
              clickCx?.stop_propagation?.();
              event?.stop_propagation?.();
              clickCx?.write_to_clipboard?.(command);
              view.copiedLogin = command;
              clickCx?.notify?.();
            })
            .child(view.copiedLogin === command ? "Copied" : "Copy"),
        ),
    );
}

export function newSpaceRow(group, t) {
  return h_flex()
    .id(`machine-new-${group.machine ?? "local"}`)
    .h(28)
    .flex_none()
    .px(6)
    .gap(7)
    .items_center()
    .rounded(7)
    .text_size(12)
    .text_color(t.dim)
    .cursor_pointer()
    .hover(style => style.bg(t.hover).text_color(t.foreground))
    .on_click(() => run("space.new", { machine: group.machine ?? "" }))
    .child(svg("mods/workspace-chrome/plus.svg").size(12))
    .child("New space");
}
