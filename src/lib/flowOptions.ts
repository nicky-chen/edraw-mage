export const flowChoices = {
  trigger: ["always", "selection"],
  style: ["trail", "arrow", "dot", "ants"],
  density: ["sparse", "medium", "dense"],
  direction: ["forward", "reverse"],
  speed: ["slow", "normal", "fast"],
} as const;

export type FlowOptions = {
  [K in keyof typeof flowChoices]: (typeof flowChoices)[K][number];
} & { color?: string; startup?: boolean };

export const defaultFlow: FlowOptions = {
  trigger: "always",
  style: "trail",
  density: "sparse",
  direction: "forward",
  speed: "normal",
};

export function readFlowOptions(value: unknown): FlowOptions {
  const result = { ...defaultFlow };
  if (!value || typeof value !== "object") return result;
  const raw = value as Record<string, unknown>;
  for (const [key, choices] of Object.entries(flowChoices)) {
    if (choices.some((v) => v === raw[key])) Object.assign(result, { [key]: raw[key] });
  }
  if (typeof raw.color === "string" && /^#[0-9a-f]{6}$/i.test(raw.color)) result.color = raw.color;
  if (typeof raw.startup === "boolean") result.startup = raw.startup;
  return result;
}
