import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

export function WorksheetPicker({
  file,
  names,
  load,
  cancel,
}: {
  file: string;
  names: string[];
  load: (index: number) => void;
  cancel: () => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  return (
    <div
      role="group"
      aria-label={t("table.worksheet")}
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border bg-secondary p-2 text-xs"
    >
      <span className="w-full truncate font-medium" title={file}>
        {file}
      </span>
      <label className="flex min-w-0 flex-auto basis-40 items-center gap-2 whitespace-nowrap">
        {t("table.worksheet")}
        <select
          className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t("table.worksheet")}
          value={index}
          onChange={(e) => setIndex(Number(e.target.value))}
        >
          {names.map((name, i) => (
            <option key={i} value={i}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <Button type="button" size="sm" onClick={() => load(index)}>
        {t("table.loadSheet")}
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={cancel}>
        {t("common.cancel")}
      </Button>
    </div>
  );
}
