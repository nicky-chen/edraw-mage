import { useState } from "react";
import { useTranslation } from "react-i18next";
import { History } from "lucide-react";
import { Icon } from "@/components/icons/Icon";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { PANEL_ITEMS, type PanelId } from "@/panels/RightRail";
import { preferences } from "@/preferences";
import { RAIL_ITEMS, type RailItemId } from "./LeftRail";

const key = "editor.railVisibility";
const left = RAIL_ITEMS.filter((item) => item.id !== "outline");
const right = [...PANEL_ITEMS, { id: "versions", icon: null } as const];
type Rails = { left?: RailItemId[]; right?: (PanelId | "versions")[] };
export type RailSide = keyof Rails;

// 默认状态让属性入口随使用出现。自定义后只保留当前版本可识别的入口。
function validate(value: unknown): Rails {
  if (!value || typeof value !== "object") return {};
  const config = value as Record<string, unknown>;
  const ids = (side: RailSide) => new Set(Array.isArray(config[side]) ? config[side] : []);
  const l = ids("left"),
    r = ids("right");
  return {
    left: left.some((item) => l.has(item.id))
      ? left.filter((item) => l.has(item.id)).map((item) => item.id)
      : undefined,
    right: PANEL_ITEMS.some((item) => r.has(item.id))
      ? right.filter((item) => r.has(item.id)).map((item) => item.id)
      : undefined,
  };
}

export function readRails(): Rails {
  try {
    return validate(JSON.parse(preferences.getItem(key) ?? "null"));
  } catch {
    return {};
  }
}

export function saveRails(rails: Rails) {
  if (rails.left || rails.right) preferences.setItem(key, JSON.stringify(rails));
  else preferences.removeItem(key);
}

export function RailDialog({
  side,
  properties,
  rails,
  close,
  apply,
}: {
  side: RailSide;
  properties?: boolean;
  rails: Rails;
  close: () => void;
  apply: (rails: Rails) => void;
}) {
  const { t } = useTranslation();
  const entries = side === "left" ? left : right;
  const defaults = entries
    .filter((item) => item.id !== "versions" && (item.id !== "properties" || properties))
    .map((item) => item.id);
  const [choice, setChoice] = useState<readonly string[] | undefined>(rails[side]);
  const selected = choice ?? defaults;
  const valid = selected.some((id) => id !== "versions");
  return (
    <Modal
      className="w-96 max-h-full max-w-full"
      onClose={close}
      title={t(side === "left" ? "rail.manageLeft" : "rail.manageRight")}
    >
      <div className="min-h-0 overflow-y-auto p-3">
        {entries.map(({ id, icon }) => (
          <label
            key={id}
            className="flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2 py-1 text-sm hover:bg-secondary focus-within:ring-1 focus-within:ring-ring"
          >
            <input
              type="checkbox"
              checked={selected.includes(id)}
              onChange={(e) =>
                setChoice(
                  e.currentTarget.checked
                    ? [...selected, id]
                    : selected.filter((item) => item !== id),
                )
              }
            />
            {icon ? <Icon name={icon} size={18} /> : <History size={18} />}
            {t(
              id === "versions"
                ? "project.versions"
                : side === "left"
                  ? `rail.${id}`
                  : `panel.${id}`,
            )}
          </label>
        ))}
        {!valid && (
          <p role="alert" className="px-2 pt-2 text-xs text-destructive">
            {t("rail.keepPanel")}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border p-3">
        <Button className="mr-auto" variant="ghost" size="sm" onClick={() => setChoice(undefined)}>
          {t("rail.restore")}
        </Button>
        <Button variant="outline" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button disabled={!valid} onClick={() => apply(validate({ ...rails, [side]: choice }))}>
          {t("common.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
