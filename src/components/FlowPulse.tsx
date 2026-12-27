import type { FlowOptions } from "@/lib/flowOptions";
import type { FlowSection } from "@/lib/types/bindings/FlowSection";

/** 只画移动的部分。头和尾共享相位和路径，避免为同一条线叠加常亮底色。 */
export function FlowPulse({
  path,
  sections,
  unit,
  reverse,
  width,
  options,
}: {
  path: string;
  sections?: FlowSection[];
  unit: number;
  reverse: boolean;
  width: number;
  options: FlowOptions;
}) {
  const backward = reverse !== (options.direction === "reverse");
  const direction = backward ? "1;0" : "0;1";
  const seconds = { fast: 0.8, normal: 1.6, slow: 3.2 }[options.speed];
  const duration = seconds + "s";
  const count = { sparse: 1, medium: 2, dense: 4 }[options.density];
  const dash = 100 / count;
  const ants = options.style === "ants";
  const color = options.color;
  const tail = ants ? dash / 12 : 12 / count;
  return (
    <g className="flow-pulse" data-flow-style={options.style} pointerEvents="none">
      {(ants || options.style === "trail") &&
        (sections ?? [{ start: 0, end: path.length, offset: 0, length: 100 }]).map(
          ({ start, end, offset, length }) => (
            <path
              key={start}
              className={color ? "flow-direction" : "flow-direction stroke-primary"}
              stroke={color}
              pathLength={length}
              fill="none"
              d={path.slice(start, end)}
              strokeWidth={width}
              strokeLinecap={ants ? "butt" : "round"}
              strokeDasharray={
                ants ? tail + " " + tail : tail + " " + (count === 1 ? 200 : dash - tail)
              }
            >
              <animate
                attributeName="stroke-dashoffset"
                from={offset + (backward ? -100 : tail)}
                to={offset + (backward ? 0 : tail - 100)}
                dur={duration}
                repeatCount="indefinite"
              />
            </path>
          ),
        )}
      {!ants &&
        Array.from({ length: count }, (_, i) => {
          const arrow = options.style === "arrow";
          const motion = (
            <animateMotion
              dur={duration}
              begin={(-seconds * i) / count + "s"}
              repeatCount="indefinite"
              path={path}
              rotate={arrow ? "auto" : undefined}
              calcMode="linear"
              keyTimes="0;1"
              keyPoints={direction}
            />
          );
          return arrow ? (
            <g key={i} data-flow-head="">
              {motion}
              <path
                className={color ? undefined : "fill-primary"}
                fill={color}
                transform={`scale(${unit}) rotate(${backward ? 180 : 0})`}
                d="M4 0 L-4 3 L-2 0 L-4 -3 Z"
              />
            </g>
          ) : (
            <circle
              key={i}
              data-flow-head=""
              r={2.1 * unit}
              className={color ? "stroke-background" : "fill-primary stroke-background"}
              fill={color}
              strokeWidth={0.8 * unit}
            >
              {motion}
            </circle>
          );
        })}
    </g>
  );
}
