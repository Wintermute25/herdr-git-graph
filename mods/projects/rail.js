import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run } from "herdr";
import { hash } from "./paths.js";

function railSeparator(group, t) {
  return v_flex()
    .id(`project-rail-separator-${group.machine ?? "local"}`)
    .w(28)
    .flex_none()
    .items_center()
    .gap(2)
    .child(div().w(20).h(1).flex_none().bg(t.border))
    .child(svg(`mods/workspace-chrome/${group.machine ? "server" : "monitor"}.svg`).size(11).flex_none().text_color(t.dim));
}

function railTile(view, project, t, offline, hasHeaders) {
  const active = project.spaces.some(space => space.active);
  const status = offline ? null : view.projectStatus(project);
  const tip = hasHeaders ? `${project.name} · ${project.machine ?? "This computer"}` : project.name;
  return h_flex()
    .id(`project-rail-${hash(project.key)}`)
    .w(36)
    .h(34)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(8)
    .cursor_pointer()
    .when(offline, el => el.opacity(0.5))
    .when(active, el => el.bg(t.selected))
    .when(!active, el => el.hover(style => style.bg(t.hover)))
    .tooltip(tip)
    .on_mouse_down("right", (event, cx) => {
      cx?.stop_propagation?.();
      event?.stop_propagation?.();
      view.openProjectMenu(project);
    })
    .on_click(() => run("space.select", { id: project.primary.id }))
    .child(
      div()
        .relative()
        .flex_none()
        .child(view.logo(project, 28, t))
        .when(Boolean(status), el =>
          el.child(div().absolute().right(-1).bottom(-1).size(7).rounded(4).border_1().border_color(t.chrome).bg(t[status] ?? t.dim)),
        ),
    );
}

export function rail(view, t, groups, hasHeaders, offlineOf) {
  const tiles = [];
  for (const group of groups) {
    if (!group.projects.length) continue;
    if (tiles.length) tiles.push(railSeparator(group, t));
    for (const project of group.projects) tiles.push(railTile(view, project, t, offlineOf(project), hasHeaders));
  }
  return v_flex()
    .size_full()
    .min_h(0)
    .bg(t.chrome)
    .text_size(13)
    .child(
      h_flex()
        .h(31)
        .flex_none()
        .items_center()
        .justify_center()
        .when(!hasHeaders, el =>
          el.child(
            div()
              .id("projects-new-rail")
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
        ),
    )
    .child(
      v_flex()
        .id("projects-rail")
        .flex_1()
        .min_h(0)
        .py(2)
        .gap(3)
        .items_center()
        .overflow_y_scrollbar()
        .mode("always")
        .children(tiles),
    );
}
