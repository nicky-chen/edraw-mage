import { allowsStyle, type SelectionCaps } from "./selectionCaps";
import {
  fillOf,
  hasVisibleStroke,
  isVisibleFill,
  matchQuickStyle,
  monoEnd,
  NO_FILL,
  sameFill,
  strokeOf,
} from "./styleOptions";
import type { QuickStyle } from "./types/bindings/QuickStyle";
import type { RenderItem } from "./types/bindings/RenderItem";

type Items = readonly RenderItem[];

function common<T>(items: Items, read: (item: RenderItem) => T) {
  if (!items.length) return null;
  const first = read(items[0]);
  return items.every((item) => read(item) === first) ? first : null;
}

// 每项属性独立找可改的对象。整项不可改时，仍可查看原样式。
function summarize(sel: SelectionCaps) {
  function targets(items: Items, fill = false) {
    const allowed = items.filter((item) => allowsStyle(item, sel.count, fill ? "fill" : "style"));
    return allowed.length ? allowed : items;
  }
  const lines = targets(sel.items);
  const fills = targets(
    sel.items.filter((i) => i.kind === "shape" || i.kind === "text"),
    true,
  );
  const connectors = targets(sel.items.filter((i) => i.kind === "connector"));
  const shadows = targets(sel.items.filter((i) => i.kind === "shape" || i.kind === "image"));
  const fillItem = fills.at(-1) ?? null;
  const lineItem = lines.at(-1) ?? null;
  const fill = fillOf(fillItem) ?? NO_FILL;
  const stroke = strokeOf(lineItem);
  const mixedFill = fills.some((i) => !sameFill(fill, fillOf(i)));
  const mixed = {
    width: common(lines, (i) => i.stroke_width) === null,
    on: common(lines, (i) => i.stroke_width > 0) === null,
    color: common(lines, (i) => i.stroke.toLowerCase()) === null,
    opacity: common(lines, (i) => i.stroke_opacity) === null,
    dash: common(lines, (i) => i.dash ?? "solid") === null,
    radius: common(lines.filter(i => i.kind === "shape" || i.kind === "connector"), i => i.corner_radius ?? 0) === null,
    cap: common(lines, (i) => i.line_cap ?? "round") === null,
    compound: common(lines, (i) => i.compound ?? "single") === null,
    gradientTo: common(lines, (i) => i.stroke_gradient?.to.toLowerCase()) === null,
    gradientAngle: common(lines, (i) => i.stroke_gradient?.angle) === null,
    gradient: common(lines, (i) => {
      if (!i.stroke_gradient) return "solid";
      return i.stroke_gradient.to.toLowerCase() === monoEnd(i.stroke) ? "mono" : "gradient";
    }) === null,
  };
  return {
    lines,
    shadows,
    fillItem,
    lineItem,
    fill,
    stroke,
    mixed,
    mixedFill,
    fillOpacityMixed: common(fills, (i) => i.fill_opacity) === null,
    hasFill: fills.some((i) => i.fill !== null),
    fillColor:
      common(fills, (i) => (isVisibleFill(i) ? i.fill?.toLowerCase() : null)) != null
        ? (fillItem?.fill ?? null)
        : null,
    lineColor:
      common(lines, (i) => (hasVisibleStroke(i) ? i.stroke.toLowerCase() : null)) !== null
        ? (lineItem?.stroke ?? null)
        : null,
    canStyleConnector: connectors.some((item) => allowsStyle(item, sel.count)),
    flowAnimation: common(connectors, (i) => !!i.flow_animation),
    connectorKind: common(connectors, (i) => i.connector_kind),
    avoid: common(connectors, (i) => i.avoid ?? true),
    arrows: connectors.length
      ? {
          begin: common(connectors, (i) => i.begin_arrow ?? "none"),
          end: common(connectors, (i) => i.end_arrow ?? "none"),
          scales: {
            begin: common(connectors, (i) => i.begin_arrow_scale ?? i.arrow_scale ?? 1),
            end: common(connectors, (i) => i.end_arrow_scale ?? i.arrow_scale ?? 1),
          },
        }
      : undefined,
  };
}

const summaries = new WeakMap<SelectionCaps, ReturnType<typeof summarize>>();
export function styleSelection(sel: SelectionCaps) {
  const previous = summaries.get(sel);
  if (previous) return previous;
  const summary = summarize(sel);
  summaries.set(sel, summary);
  return summary;
}

export function selectedQuickStyle(presets: readonly QuickStyle[], sel: SelectionCaps) {
  const { lines } = styleSelection(sel);
  const match = matchQuickStyle(presets, lines.at(-1) ?? null);
  return match && lines.every((item) => matchQuickStyle([match], item)) ? match : null;
}
