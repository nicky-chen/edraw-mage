import { useTranslation } from "react-i18next";
import { useEditorActions } from "@/lib/editorActions";
import { canBoolean } from "@/lib/selectionCaps";
import { SmallButton } from "./RibbonControls";
import { booleanActions } from "./booleanActions";

export function SymbolBoolean() {
  const { t } = useTranslation();
  const { scene, arrange } = useEditorActions();
  const enabled = canBoolean(scene);
  return (
    <div
      className="grid grid-cols-3 content-start gap-0.5"
      title={enabled ? undefined : t("booleanHint.required")}
    >
      {booleanActions.map(([key, icon, operation]) => (
        <SmallButton
          key={key}
          icon={icon}
          iconSize={18}
          label={t(`ribbon.${key}`)}
          disabled={!enabled}
          description={enabled ? t(`booleanHint.${key}`) : t("booleanHint.required")}
          onClick={() => arrange({ kind: "boolean", operation })}
        />
      ))}
    </div>
  );
}
