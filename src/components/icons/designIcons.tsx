import type { ReactNode } from "react";
import type { IconDraw } from "./customIcons";

function file(children: ReactNode) {
  return (
    <g stroke="currentColor" strokeWidth="2.1" strokeLinejoin="miter">
      <path d="M4 2h11l5 5v15H4zM15 2v5h5" />
      {children}
    </g>
  );
}
function letter() {
  return <path d="M8 18l4-9 4 9M9.5 15h5" stroke="currentColor" strokeWidth="1.8" />;
}
function drop() {
  return (
    <path
      d="M12 8c-.7 2.1-3.5 4.6-3.5 7a3.5 3.5 0 0 0 7 0c0-2.4-2.8-4.9-3.5-7z"
      fill="currentColor"
      stroke="none"
    />
  );
}

export const designIcons = {
  beautify: () => (
    <g stroke="currentColor" strokeWidth="2.2">
      <path d="M3 5l3-2 15 16-3 2zM13 16l3-2M15 5h6M18 2v6M3 14h5M5.5 11.5v5" />
    </g>
  ),
  color: () => (
    <path
      d="M2 3h20v18H2zM6 8h2M11 8h2M16 8h2M6 12h2M11 12h2M16 12h2M6 16h4M14 16h4"
      stroke="currentColor"
      strokeWidth="2.5"
    />
  ),
  connectorStyle: () => (
    <g fill="currentColor">
      <path d="M5 5h8v14h6" fill="none" stroke="currentColor" strokeWidth="2.6" />
      <circle cx="5" cy="5" r="3.2" />
      <circle cx="19" cy="19" r="3.2" />
    </g>
  ),
  textStyle: () => <path d="M4 20h16M12 4v11M6 7V4h12v3" stroke="currentColor" strokeWidth="3" />,
  bgGrid: () => (
    <path
      d="M6 2v20M12 2v20M18 2v20M2 6h20M2 12h20M2 18h20"
      stroke="currentColor"
      strokeWidth="2.2"
    />
  ),
  bgSolid: () => (
    <g stroke="currentColor" strokeWidth="2.1">
      <path d="M4 2h16v20H4zM9 7l7 7-4 4-6-6 4-4M16 16l1.2 2h-2.4z" />
    </g>
  ),
  bgColor: () => file(drop()),
  bgImage: () => (
    <g stroke="currentColor" strokeWidth="2.2">
      <path d="M6 22H3V2h11l5 5v3M14 2v5h5M9 13h13v9H9z" />
      <path d="M10 21l5-5 2 2 3-3 2 2v4z" fill="currentColor" stroke="none" />
    </g>
  ),
  borderTitle: () => (
    <path d="M2 22h20M2 17h20M12 3v10M4 6V3h16v3" stroke="currentColor" strokeWidth="2.3" />
  ),
  watermark: () => (
    <g stroke="currentColor" strokeWidth="2">
      <path d="M4 2h11l5 5v11l-4 4H4zM15 2v5h5M16 22v-4h4" />
      <path d="M8 16l3.5-7 3.5 7M9 14h5" strokeWidth="1.6" />
    </g>
  ),
  autoExpand: () => file(<path d="M8 12V8h4M8 8l3 3m5 3v4h-4m4 0-3-3" strokeWidth="1.8" />),
  fitToDrawing: () => file(letter()),
  orientation: () => (
    <path d="M5 22H1V3h10v9M6 14h17v8H6zM15 4q6 1 6 7" stroke="currentColor" strokeWidth="2.1" />
  ),
  pageSize: () =>
    file(<path d="M6.5 18l2.5-7 2.5 7M8 16h2M16.5 18v-7l-3.8 5H18" strokeWidth="1.3" />),
  jumper: () => (
    <path d="M2 16h4a6 6 0 0 1 12 0h4M12 4v15" stroke="currentColor" strokeWidth="2" />
  ),
  unit: () => (
    <g stroke="currentColor" strokeWidth="2.4">
      <path d="M2 20L12 3l10 17z" />
      <path d="M10 16l2-4 2 4z" fill="currentColor" stroke="none" />
    </g>
  ),
} satisfies Record<string, IconDraw>;
