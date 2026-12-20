import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChoiceGroup } from "@/components/StyleControls";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import { DEFAULT_BORDER, DEFAULT_TITLE } from "@/lib/pageDecorations";
import type { DashStyle } from "@/lib/types/bindings/DashStyle";
import type { FrameBorder } from "@/lib/types/bindings/FrameBorder";
import type { FrameSides } from "@/lib/types/bindings/FrameSides";
import type { FrameTitle } from "@/lib/types/bindings/FrameTitle";
import type { PageFrame } from "@/lib/types/bindings/PageFrame";

import {
  CheckRow,
  ColorRow,
  DialogFooter,
  FieldRow,
  SectionTitle,
  TextField,
} from "./decorationControls";

/** 对话框里的草稿：比 `PageFrame` 多几个「显示 / 不显示」的开关——关掉时不丢填过的文字。 */
interface FrameDraft {
  borderOn: boolean;
  border: FrameBorder;
  titleOn: boolean;
  title: FrameTitle;
  dateOn: boolean;
  dateMode: "today" | "fixed";
  dateText: string;
  authorOn: boolean;
}

/** 打开对话框时的草稿：当前页有边框和标题就照它；没有就给一份默认的（页面名当标题文字）。 */
function draftOf(frame: PageFrame | null, pageName: string): FrameDraft {
  const title = frame?.title ?? { ...DEFAULT_TITLE, text: pageName };
  return {
    borderOn: frame === null ? true : frame.border !== null,
    border: frame?.border ?? DEFAULT_BORDER,
    titleOn: frame === null ? true : frame.title !== null,
    title,
    dateOn: title.date !== null,
    dateMode: title.date?.mode ?? "today",
    dateText: title.date?.mode === "fixed" ? title.date.text : "",
    authorOn: title.author !== "",
  };
}

/** 草稿 → 提交给引擎的 `PageFrame`（关掉的部分为 `null` / 空）。 */
function toFrame(draft: FrameDraft): PageFrame {
  return {
    border: draft.borderOn ? draft.border : null,
    title: draft.titleOn
      ? {
          ...draft.title,
          date: draft.dateOn
            ? draft.dateMode === "today"
              ? { mode: "today" }
              : { mode: "fixed", text: draft.dateText }
            : null,
          author: draft.authorOn ? draft.title.author : "",
        }
      : null,
  };
}

/**
 * 「边框和标题选项」对话框：完整的表单（边框：边线 / 线色 / 线宽 / 线型 / 内缩；标题：文字 /
 * 位置 / 字号 / 字色 / 日期 / 作者）。改动即时反映到页面；同一次打开里的调整在撤销栈里并成
 * 一步，取消 / Esc 撤销这一步、页面回到打开前的样子。
 *
 * `onApply` 逐次下发（对话框把它们按顺序排好队），`onCancelStep` 撤销那一步。
 */
export function FrameTitleDialog({
  frame,
  pageName,
  onApply,
  onCancelStep,
  onClose,
}: {
  /** 打开时当前页的边框和标题；`null` 是没有。 */
  frame: PageFrame | null;
  /** 当前页的名字：新加标题时的默认文字。 */
  pageName: string;
  onApply: (frame: PageFrame | null, session: string) => Promise<void>;
  onCancelStep: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const d = (id: string) => t(`editor.frameTitleDialog.${id}`);
  const [draft, setDraft] = useState<FrameDraft>(() => draftOf(frame, pageName));
  // 这次打开已经提交过（取消时才需要撤销那一步）
  const applied = useRef(false);
  // 关闭后迟到的提交不再下发（NumberField 卸载时会把没提交的草稿补交一次）
  const closed = useRef(false);
  // 提交按顺序排队：取消的撤销一定排在之前那些调整后面
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const session = useId();

  const commit = (next: FrameDraft) => {
    setDraft(next);
    if (closed.current) return;
    applied.current = true;
    queue.current = queue.current
      .then(() => onApply(toFrame(next), session))
      .catch(() => undefined);
  };

  const cancel = () => {
    closed.current = true;
    if (applied.current) queue.current = queue.current.then(() => onCancelStep());
    onClose();
  };

  const sidesChoices = [
    { value: "all" as FrameSides, label: d("sidesAll") },
    { value: "top_bottom" as FrameSides, label: d("sidesTopBottom") },
    { value: "top" as FrameSides, label: d("sidesTop") },
    { value: "bottom" as FrameSides, label: d("sidesBottom") },
  ];
  const dashChoices = [
    { value: "solid" as DashStyle, label: d("dashSolid") },
    { value: "dash" as DashStyle, label: d("dashDashed") },
    { value: "dot" as DashStyle, label: d("dashDotted") },
  ];
  const positionChoices = [
    { value: "bottom_left" as const, label: d("positionBottomLeft") },
    { value: "bottom_center" as const, label: d("positionBottomCenter") },
    { value: "bottom_right" as const, label: d("positionBottomRight") },
    { value: "top_center" as const, label: d("positionTopCenter") },
  ];

  return (
    <Modal title={d("title")} onClose={cancel} className="w-96">
      <div className="flex flex-col gap-2 overflow-y-auto p-4">
        <SectionTitle>{d("borderSection")}</SectionTitle>
        <CheckRow
          label={d("showBorder")}
          checked={draft.borderOn}
          onChange={(borderOn) => commit({ ...draft, borderOn })}
        />
        {draft.borderOn && (
          <>
            <FieldRow label={d("sides")}>
              <ChoiceGroup
                label={d("sides")}
                choices={sidesChoices}
                value={draft.border.sides}
                onPick={(sides) => commit({ ...draft, border: { ...draft.border, sides } })}
              />
            </FieldRow>
            <FieldRow label={d("dash")}>
              <ChoiceGroup
                label={d("dash")}
                choices={dashChoices}
                value={draft.border.dash}
                onPick={(dash) => commit({ ...draft, border: { ...draft.border, dash } })}
              />
            </FieldRow>
            <FieldRow label={d("width")}>
              <NumberField
                label={d("width")}
                value={draft.border.width}
                min={0}
                max={100}
                step={0.5}
                suffix="pt"
                hideLabel
                onCommit={(width) => commit({ ...draft, border: { ...draft.border, width } })}
              />
              <NumberField
                label={d("inset")}
                value={draft.border.inset}
                min={0}
                max={200}
                suffix="pt"
                onCommit={(inset) => commit({ ...draft, border: { ...draft.border, inset } })}
              />
            </FieldRow>
            <ColorRow
              label={d("lineColor")}
              value={draft.border.color}
              onChange={(color) => commit({ ...draft, border: { ...draft.border, color } })}
            />
          </>
        )}

        <SectionTitle>{d("titleSection")}</SectionTitle>
        <CheckRow
          label={d("showTitle")}
          checked={draft.titleOn}
          onChange={(titleOn) => commit({ ...draft, titleOn })}
        />
        {draft.titleOn && (
          <>
            <FieldRow label={d("text")}>
              <TextField
                label={d("text")}
                value={draft.title.text}
                placeholder={d("textPlaceholder")}
                onChange={(text) => commit({ ...draft, title: { ...draft.title, text } })}
              />
            </FieldRow>
            <FieldRow label={d("position")}>
              <ChoiceGroup
                label={d("position")}
                choices={positionChoices}
                value={draft.title.position}
                onPick={(position) =>
                  commit({ ...draft, title: { ...draft.title, position } })
                }
              />
            </FieldRow>
            <FieldRow label={d("fontSize")}>
              <NumberField
                label={d("fontSize")}
                value={draft.title.font_size}
                min={4}
                max={400}
                suffix="pt"
                hideLabel
                onCommit={(font_size) =>
                  commit({ ...draft, title: { ...draft.title, font_size } })
                }
              />
            </FieldRow>
            <ColorRow
              label={d("textColor")}
              value={draft.title.color}
              onChange={(color) => commit({ ...draft, title: { ...draft.title, color } })}
            />
            <CheckRow
              label={d("showDate")}
              checked={draft.dateOn}
              onChange={(dateOn) => commit({ ...draft, dateOn })}
            />
            {draft.dateOn && (
              <>
                <FieldRow label={d("dateMode")}>
                  <ChoiceGroup
                    label={d("dateMode")}
                    choices={[
                      { value: "today" as const, label: d("dateToday") },
                      { value: "fixed" as const, label: d("dateFixed") },
                    ]}
                    value={draft.dateMode}
                    onPick={(dateMode) => commit({ ...draft, dateMode })}
                  />
                </FieldRow>
                {draft.dateMode === "fixed" && (
                  <FieldRow label={d("dateText")}>
                    <TextField
                      label={d("dateText")}
                      value={draft.dateText}
                      placeholder={d("dateTextPlaceholder")}
                      onChange={(dateText) => commit({ ...draft, dateText })}
                    />
                  </FieldRow>
                )}
              </>
            )}
            <CheckRow
              label={d("showAuthor")}
              checked={draft.authorOn}
              onChange={(authorOn) => commit({ ...draft, authorOn })}
            />
            {draft.authorOn && (
              <FieldRow label={d("author")}>
                <TextField
                  label={d("author")}
                  value={draft.title.author}
                  placeholder={d("authorPlaceholder")}
                  onChange={(author) => commit({ ...draft, title: { ...draft.title, author } })}
                />
              </FieldRow>
            )}
          </>
        )}
        <p className="text-xs text-tertiary">{d("hint")}</p>
      </div>
      <DialogFooter onCancel={cancel} onConfirm={onClose} />
    </Modal>
  );
}