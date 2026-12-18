import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import zhCN from "./zh-CN.json";

// 界面文案单一真源：zh-CN.json。新文案先入表再用 t()，禁止在组件里硬编码中文。
void i18n.use(initReactI18next).init({
  lng: "zh-CN",
  fallbackLng: "zh-CN",
  interpolation: { escapeValue: false },
  resources: {
    "zh-CN": { translation: zhCN },
  },
});

export default i18n;
