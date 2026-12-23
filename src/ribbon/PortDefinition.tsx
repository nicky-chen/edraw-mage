import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Crosshair } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { selectionCaps, symbolEditCaps } from "@/lib/selectionCaps";
import type { CustomPortDot } from "@/lib/types/bindings/CustomPortDot";
import { RibbonMenuIconItem } from "./RibbonMenu";

const field =
  "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2 focus-visible:outline-primary";
const percent = (value: number) => String(Number((value * 100).toFixed(6)));

function PortDefinition({
  id,
  dots,
  close,
}: {
  id: string;
  dots: CustomPortDot[];
  close: () => void;
}) {
  const { t } = useTranslation();
  const { editPorts, setTool } = useEditorActions();
  const [choice, setChoice] = useState("");
  const original = dots.find((dot) => String(dot.index) === choice);
  const port = original?.port;
  // 保留没有编辑的轴的原始精度，改名不会挪动等分点。
  const x = percent(port?.x ?? 0.5);
  const y = percent(port?.y ?? 0);
  return (
    <Modal
      title={t("symbolPorts.define")}
      onClose={close}
      className="w-96 max-w-full max-h-full overflow-auto"
    >
      <form
        className="space-y-4 p-5 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const name = String(form.get("name")).trim();
          editPorts({
            kind: "define",
            id,
            index: original?.index,
            port: {
              name: name || undefined,
              x: port && form.get("x") === x ? port.x : Number(form.get("x")) / 100,
              y: port && form.get("y") === y ? port.y : Number(form.get("y")) / 100,
            },
          });
          setTool("ports");
          close();
        }}
      >
        <label className="grid gap-1">
          {t("symbolPorts.point")}
          <select className={field} value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value="">{t("symbolPorts.new")}</option>
            {dots.map(
              ({ index, port }) =>
                port && (
                  <option key={index} value={index}>
                    {index + 1} · {port.name} ({percent(port.x)}%, {percent(port.y)}%)
                  </option>
                ),
            )}
          </select>
        </label>
        <div key={choice} className="space-y-3">
          <label className="grid gap-1">
            {t("symbolPorts.name")}
            <input className={field} name="name" defaultValue={port?.name ?? ""} maxLength={64} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            {(["x", "y"] as const).map((axis) => (
              <label key={axis} className="grid gap-1">
                {t(`symbolPorts.${axis}`)}
                <input
                  className={field}
                  name={axis}
                  defaultValue={axis === "x" ? x : y}
                  type="number"
                  required
                  step="any"
                  min="0"
                  max="100"
                />
              </label>
            ))}
          </div>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{t("symbolPorts.origin")}</p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit">{t("common.confirm")}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** 菜单关闭后窗口继续保留。两个功能区入口共用相同的选区和表单规则。 */
export function usePortDefinition() {
  const { t } = useTranslation();
  const { scene } = useEditorActions();
  const [target, setTarget] = useState<string>();
  const id = symbolEditCaps(scene).ports ? selectionCaps(scene).focus?.id : undefined;
  const menuItem = (
    <RibbonMenuIconItem
      label={t("symbolPorts.define")}
      iconNode={<Crosshair size={16} />}
      disabled={!id}
      title={id ? undefined : t("symbolPorts.single")}
      onPick={() => setTarget(id)}
    />
  );
  const dialog =
    target &&
    target === id &&
    scene &&
    createPortal(
      <PortDefinition
        id={id}
        dots={scene.custom_ports.filter((dot) => dot.element === id)}
        close={() => setTarget(undefined)}
      />,
      document.body,
    );
  return { menuItem, dialog };
}
