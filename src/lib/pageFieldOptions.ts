import type { TFunction } from "i18next";
import type { EditorActions } from "./editorActions";
import type { PageFields } from "./types/bindings/PageFields";

const initial: PageFields = {
  number: null,
  align: "center",
  date: null,
  position: "top_right",
  format: 0,
};
const numberStyles = [null, "decimal", "total", "label", "tilde"] as const;
const alignments = ["left", "center", "right"] as const;
const sources = [null, "created", "current", "edited"] as const;
const positions = [
  "top_left",
  "top_center",
  "top_right",
  "bottom_left",
  "bottom_center",
  "bottom_right",
] as const;

/** 两套菜单共用日期预览、禁用规则和整份文档的写入动作。 */
export function pageFieldOptions(
  kind: "number" | "date",
  scene: EditorActions["scene"],
  page: EditorActions["page"],
  t: TFunction,
) {
  const fields = scene?.page.fields ?? initial;
  const label = (key: string) => t(`fields.${key}`);
  const apply = (patch: Partial<PageFields>) =>
    page({ kind: "set_page_fields", fields: { ...fields, ...patch } });
  const disabled = !fields[kind];
  function branch<K extends keyof PageFields>(
    field: K,
    values: readonly PageFields[K][],
    labels: readonly string[],
  ) {
    const blocked = disabled && field !== kind;
    return {
      field,
      label: label(field),
      options: values.map((value, index) => ({
        label: labels[index],
        disabled: blocked,
        checked: !blocked && fields[field] === value,
        run: () => apply({ [field]: value }),
      })),
    };
  }
  const formats = scene?.date_labels ?? [];
  const branches =
    kind === "number"
      ? [
          branch("number", numberStyles, [label("none"), "1", "1/1", label("label"), "~1~"]),
          branch("align", alignments, alignments.map(label)),
        ]
      : [
          branch(
            "date",
            sources,
            sources.map((source) => label(source ?? "none")),
          ),
          branch(
            "format",
            formats.map((_, index) => index),
            formats,
          ),
          branch("position", positions, positions.map(label)),
        ];
  return {
    branches,
    remove: {
      label: label(kind === "number" ? "removeNumber" : "removeDate"),
      disabled,
      run: () => apply({ [kind]: null }),
    },
  };
}
