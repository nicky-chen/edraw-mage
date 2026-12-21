export const qrKinds = ["text", "url", "tel", "email", "wifi", "contact"] as const;
export type QrKind = (typeof qrKinds)[number];
export const contactFields = [
  "family",
  "given",
  "company",
  "mobile",
  "work",
  "fax",
  "email",
  "url",
  "country",
  "province",
  "city",
  "street",
  "zip",
] as const;
type Values = Partial<
  Record<(typeof contactFields)[number] | "text" | "tel" | "auth" | "ssid" | "password", string>
>;

function validUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    return Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}

function wifi(value: string) {
  return value.replace(/[\\;,":]/g, "\\$&");
}
function card(value: string) {
  return value.replace(/[\\;,]/g, "\\$&").replace(/\r\n?|\n/g, "\\n");
}

export function qrContent(kind: QrKind, values: Values): { text: string; error?: string } {
  const get = (key: keyof Values) => values[key]?.trim() ?? "";
  const invalid = (error: string) => ({ text: "", error });
  const phone = (v: string) => /^[+\d() .-]*\d[\d() .-]*$/.test(v);
  switch (kind) {
    case "wifi": {
      const auth = values.auth ?? "WPA";
      if (!values.ssid || (auth !== "nopass" && !values.password)) return { text: "" };
      const password = auth === "nopass" ? "" : "P:" + wifi(values.password ?? "") + ";";
      return { text: "WIFI:T:" + auth + ";S:" + wifi(values.ssid) + ";" + password + ";" };
    }
    case "text": {
      const text = values.text ?? "";
      return Array.from(text).length > 300 ? invalid("tooLong") : { text };
    }
    case "tel": {
      const number = get("tel");
      return !number
        ? { text: "" }
        : phone(number)
          ? { text: "tel:" + number.replace(/[() .-]/g, "") }
          : invalid("badTel");
    }
    case "url":
      return !get("url") || validUrl(get("url")) ? { text: get("url") } : invalid("badUrl");
    case "email": {
      const address = get("email");
      if (!address) return { text: "" };
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)
        ? { text: "mailto:" + encodeURIComponent(address).replace("%40", "@") }
        : invalid("badEmail");
    }
    case "contact": {
      const field = (key: keyof Values) => card(get(key));
      const name = [field("given"), field("family")].filter(Boolean).join(" ") || field("company");
      if (!name) return { text: "" };
      const lines = [
        "BEGIN:VCARD",
        "VERSION:3.0",
        "N:" + field("family") + ";" + field("given") + ";;;",
        "FN:" + name,
      ];
      for (const [key, type] of [
        ["company", "ORG"],
        ["mobile", "TEL;TYPE=CELL"],
        ["work", "TEL;TYPE=WORK"],
        ["fax", "TEL;TYPE=FAX"],
        ["email", "EMAIL"],
        ["url", "URL"],
      ] as const) {
        if (get(key)) lines.push(type + ":" + field(key));
      }
      const address = ["street", "city", "province", "zip", "country"].map((key) =>
        field(key as keyof Values),
      );
      if (address.some(Boolean)) lines.push("ADR;TYPE=WORK:;;" + address.join(";"));
      return { text: [...lines, "END:VCARD", ""].join("\r\n") };
    }
  }
}
