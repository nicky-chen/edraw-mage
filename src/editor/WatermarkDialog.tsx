import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChoiceGroup, SliderField } from "@/components/StyleControls";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import { watermarkPreset } from "@/lib/pageDecorations";
import type { Watermark } from "@/lib/types/bindings/Watermark";
import type { WatermarkLayout } from "@/lib/types/bindings/WatermarkLayout";

import {
  ColorRow,
  DialogFooter,
  FieldRow,
  SectionTitle,
  TextField,
} from "./decorationControls";

/** 旋转角的范围（度）与步进：负角度在屏幕上是逆时针（与引擎一致）。 */
const ROTATION_MIN = -180;
const ROTATION_MAX = 180;

/**
 * 「自定义水印」对话框：文字、字色、不透明度、字号、旋转角、排布（平铺 / 居中）。
 * 改动即时反映到页面；同一次打开里的调整在撤销栈里并成一步，取消 / Esc 撤销这一步、
 * 页面回到打开前的样子。`onApply` 逐次下发（按顺序排队），`onCancelStep` 撤销那一步。
 */
export function WatermarkDialog({
  watermark,
  defaultText,
  onApply,
  onCancelStep,
  onClose,
}: {
  /** 打开时当前页的水印；`null` 是没有（草稿从预置文字开始）。 */
  watermark: Watermark | null;
  /** 页面还没有水印时的默认文字（预置里第一个，随界面语言）。 */
  defaultText: string;
  onApply: (watermark: Watermark | null, session: string) => Promise<void>;
  onCancelStep: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const d = (id: string) => t(`editor.watermarkDialog.${id}`);
  const [draft, setDraft] = useState<Watermark>(
    () => watermark ?? watermarkPreset(defaultText),
  );
  // 这次打开已经提交过（取消时才需要撤销那一步）
  const applied = useRef(false);
  // 关闭后迟到的提交不再下发（NumberField 卸载时会把没提交的草稿补交一次）
  const closed = useRef(false);
  // 提交按顺序排队：取消的撤销一定排在之前那些调整后面
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const session = useId();

  const commit = (next: Watermark) => {
    setDraft(next);
    if (closed.current) return;
    applied.current = true;
    queue.current = queue.current
      .then(() => onApply(next, session))
      .catch(() => undefined);
  };

  const cancel = () => {
    closed.current = true;
    if (applied.current) queue.current = queue.current.then(() => onCancelStep());
    onClose();
  };

  const layoutChoices = [
    { value: "tile" as WatermarkLayout, label: d("layoutTile") },
    { value: "center" as WatermarkLayout, label: d("layoutCenter") },
  ];

  return (
    <Modal title={d("title")} onClose={cancel} className="w-96">
      <div className="flex flex-col gap-2 overflow-y-auto p-4">
        <SectionTitle>{d("textSection")}</SectionTitle>
        <FieldRow label={d("text")}>
          <TextField
            label={d("text")}
            value={draft.text}
            placeholder={d("textPlaceholder")}
            onChange={(text) => commit({ ...draft, text })}
          />
        </FieldRow>
        <ColorRow
          label={d("color")}
          value={draft.color}
          onChange={(color) => commit({ ...draft, color })}
        />
        <FieldRow label={d("opacity")}>
          <SliderField
            label={d("opacity")}
            value={draft.opacity}
            min={0}
            max={100}
            onCommit={(opacity) => commit({ ...draft, opacity })}
          />
        </FieldRow>
        <FieldRow label={d("fontSize")}>
          <NumberField
            label={d("fontSize")}
            value={draft.font_size}
            min={4}
            max={400}
            suffix="pt"
            hideLabel
            onCommit={(font_size) => commit({ ...draft, font_size })}
          />
        </FieldRow>
        <FieldRow label={d("rotation")}>
          <NumberField
            label={d("rotation")}
            value={draft.rotation}
            min={ROTATION_MIN}
            max={ROTATION_MAX}
            step={15}
            suffix="°"
            hideLabel
            onCommit={(rotation) => commit({ ...draft, rotation })}
          />
        </FieldRow>
        <FieldRow label={d("layout")}>
          <ChoiceGroup
            label={d("layout")}
            choices={layoutChoices}
            value={draft.layout}
            onPick={(layout) => commit({ ...draft, layout })}
          />
        </FieldRow>
        <p className="text-xs text-tertiary">{d("hint")}</p>
      </div>
      <DialogFooter onCancel={cancel} onConfirm={onClose} />
    </Modal>
  );
}