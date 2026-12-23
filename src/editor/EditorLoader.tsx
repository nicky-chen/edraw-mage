import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { EditorViewProps } from "./EditorView";

type EditorModule = typeof import("./EditorView");
let loaded: EditorModule | undefined;

/** 缓存的只有界面代码。切文档仍按文档 key 重挂，场景由外壳中的会话接管。 */
export function EditorLoader(props: EditorViewProps) {
  const { t } = useTranslation();
  const [editor, setEditor] = useState<EditorModule | "failed" | undefined>(() => loaded);
  useEffect(() => {
    if (editor) return;
    let active = true;
    void import("./EditorView").then(
      module => {
        loaded = module;
        if (active) setEditor(module);
      },
      () => {
        if (active) setEditor("failed");
      },
    );
    return () => { active = false; };
  }, [editor]);

  if (!editor) {
    return <div role="status" className="m-auto text-sm text-muted-foreground">{t("app.openingEditor")}</div>;
  }
  if (editor === "failed") {
    return (
      <div className="m-auto flex flex-col items-center gap-3 p-4 text-sm">
        <p role="alert">{t("app.editorUnavailable")}</p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={props.onBack}>{t("doc.home")}</Button>
          <Button onClick={() => setEditor(undefined)}>{t("start.retry")}</Button>
        </div>
      </div>
    );
  }
  return <editor.EditorView {...props} />;
}
