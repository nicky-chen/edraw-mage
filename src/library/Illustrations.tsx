import {MaterialGroup} from "./MaterialGroup";
import { useTranslation } from "react-i18next";
import colors from "@/lib/documentColors.json";
import { useEditorActions } from "@/lib/editorActions";
import type { Point } from "@/lib/types/bindings/Point";
import { draggableMaterial } from "./materialDrag";

// 自绘离线插图。固定画幅和主题配色仅描述 SVG 图像，不参与文档布局。
const scenes = {
  tech: [
    '<path d="M0 30H40L65 55H105L135 25H160M0 70H45L60 85H100L130 55H160" fill="none" stroke="white" stroke-width="3"/><circle cx="80" cy="55" r="17"/><circle cx="80" cy="55" r="8" fill="white"/>',
    '<rect x="37" y="16" width="86" height="62" rx="6" fill="white"/><path d="M43 23H117V71H43ZM25 81H135L125 89H35Z"/><path d="M70 39L60 47L70 55M90 39L100 47L90 55M84 34L76 60" stroke="white" fill="none" stroke-width="3"/>',
  ],
  back: [
    '<circle cx="116" cy="30" r="17" fill="white"/><path d="M0 74L44 30L97 79L135 50L160 72V100H0Z"/><path d="M0 59L70 95L160 60V100H0Z" fill="white" opacity=".45"/>',
    '<path d="M0 40Q36 0 80 48T160 40V100H0Z"/><path d="M0 77Q47 40 93 69T160 60V100H0Z" fill="white" opacity=".55"/>',
  ],
  building: [
    '<path d="M19 87V42L64 14L106 42V87ZM112 42L70 14H100L144 42V87H112Z"/><path d="M50 87V57H73V87M121 54H135V67H121Z" fill="white"/>',
    '<path d="M14 37L80 10L146 37ZM24 42H39V78H24ZM56 42H71V78H56ZM89 42H104V78H89ZM121 42H136V78H121ZM15 82H145V89H15Z"/>',
  ],
  city: [
    '<path d="M0 92V55H21V25H46V63H57V40H85V9H111V50H139V38H160V92Z"/><path d="M28 31V54M37 31V54M93 16V45M102 16V45" stroke="white" stroke-width="3" stroke-dasharray="4 4"/>',
    '<path d="M0 74H160V81H0ZM30 21H37V94H30ZM123 21H130V94H123Z"/><path d="M0 65Q25 63 33 22Q80 110 126 22Q140 65 160 65" stroke="white" stroke-width="3" fill="none"/>',
  ],
  business: [
    '<path d="M20 86V65H40V86ZM53 86V49H73V86ZM86 86V57H106V86ZM119 86V31H139V86Z"/><path d="M19 51L60 28L96 39L137 11M120 11H137V26" fill="none" stroke="white" stroke-width="4"/>',
    '<circle cx="80" cy="50" r="36"/><path d="M85 45V9A36 36 0 0 1 121 45Z" fill="white"/><path d="M80 50L103 78A36 36 0 0 0 116 50Z" fill="white" opacity=".6"/>',
  ],
  people: [
    '<circle cx="41" cy="41" r="15"/><circle cx="119" cy="41" r="15"/><path d="M12 85A29 26 0 0 1 70 85ZM90 85A29 26 0 0 1 148 85Z"/><g fill="white"><circle cx="80" cy="29" r="19"/><path d="M44 88A36 34 0 0 1 116 88Z"/></g>',
    '<circle cx="54" cy="37" r="19"/><path d="M17 91A37 30 0 0 1 91 91ZM80 14H145V52H106L88 64V52H80Z"/><path d="M91 26H134M91 38H123" stroke="white" stroke-width="4"/>',
  ],
  animals: [
    '<path d="M37 50V8L58 24Q80 19 102 24L123 8V50Q123 90 80 90T37 50Z"/><g fill="white"><circle cx="61" cy="51" r="5"/><circle cx="99" cy="51" r="5"/><path d="M73 62H87L80 70Z"/></g>',
    '<path d="M12 48Q60 0 110 48L141 20V80L110 52Q60 100 12 48Z"/><circle cx="40" cy="44" r="6" fill="white"/><path d="M60 27Q83 50 60 73" stroke="white" stroke-width="3" fill="none"/>',
  ],
  cartoon: [
    '<path d="M80 4L98 32L132 40L108 64L111 94L80 82L49 94L52 64L28 40L62 32Z" fill="white"/><circle cx="65" cy="49" r="4"/><circle cx="95" cy="49" r="4"/><path d="M70 61Q80 72 90 61" fill="none" stroke="currentColor" stroke-width="3"/>',
    '<rect x="33" y="26" width="94" height="61" rx="15"/><path d="M77 12H83V28H77Z"/><circle cx="80" cy="13" r="7"/><g fill="white"><circle cx="60" cy="53" r="9"/><circle cx="100" cy="53" r="9"/><rect x="66" y="69" width="28" height="6" rx="3"/></g>',
  ],
  cars: [
    '<path d="M12 72V51L39 43L56 22H101L122 45L147 52V72Z"/><path d="M50 43L62 28H77V43ZM83 28H98L111 43H83Z" fill="white"/><g stroke="white" stroke-width="4"><circle cx="41" cy="70" r="13"/><circle cx="118" cy="70" r="13"/></g>',
    '<path d="M12 19H100V71H12ZM105 32H129L148 50V71H105Z"/><path d="M111 38H125L139 51H111Z" fill="white"/><g stroke="white" stroke-width="4"><circle cx="37" cy="72" r="12"/><circle cx="119" cy="72" r="12"/></g>',
  ],
  education: [
    '<path d="M5 36L80 8L155 36L80 64ZM38 55V74Q80 100 122 74V55L80 70ZM139 47H144V79H139Z"/>',
    '<path d="M10 21Q46 10 78 28V88Q45 70 10 79ZM82 28Q115 10 150 21V79Q115 70 82 88Z"/><path d="M20 36Q45 29 66 42M20 50Q45 43 66 56M94 42Q115 29 140 36M94 56Q115 43 140 50" stroke="white" stroke-width="4" fill="none"/>',
  ],
  flowers: [
    '<path d="M77 44H83V96H77ZM80 88Q45 91 42 66Q73 66 80 88ZM80 83Q91 59 118 61Q114 82 80 83Z"/><g fill="white"><circle cx="80" cy="20" r="17"/><circle cx="62" cy="36" r="17"/><circle cx="98" cy="36" r="17"/><circle cx="80" cy="49" r="17"/></g><circle cx="80" cy="35" r="11"/>',
    '<path d="M80 89Q49 49 80 6Q111 49 80 89Z"/><path fill="white" d="M80 89Q35 81 27 24Q75 48 80 89ZM80 89Q125 81 133 24Q85 48 80 89Z"/>',
  ],
  sky: [
    '<circle cx="105" cy="38" r="29"/><path d="M26 83C-3 83 2 46 33 51C43 14 96 20 97 56C137 42 150 83 118 83Z" fill="white"/>',
    '<path d="M10 45Q43 43 52 67Q64 41 97 44Q62 52 52 80Q43 52 10 45ZM76 16Q101 14 108 30Q117 14 143 16Q117 23 108 43Q101 23 76 16Z"/>',
  ],
  snow: [
    '<path d="M80 9V91M44 30L116 70M44 70L116 30M68 15L80 27L92 15M68 85L80 73L92 85M46 45L60 39L58 23M102 77L100 61L114 55M46 55L60 61L58 77M102 23L100 39L114 45" stroke="white" fill="none" stroke-width="5"/>',
    '<path d="M0 94L55 14L90 67L118 28L160 94Z"/><path d="M34 45L55 14L78 49L64 43L55 56L46 39ZM100 53L118 28L136 56L120 49L112 60Z" fill="white"/>',
  ],
  stars: [
    '<path d="M77 6Q62 40 99 55Q127 65 144 41A43 43 0 1 1 77 6Z"/><path d="M28 9L31 22L44 25L31 28L28 42L25 28L12 25L25 22ZM111 10L115 24L129 28L115 32L111 46L107 32L93 28L107 24Z" fill="white"/>',
    '<circle cx="80" cy="50" r="35"/><ellipse cx="80" cy="50" rx="75" ry="14" fill="none" stroke="white" stroke-width="4" transform="rotate(-22 80 50)"/><circle cx="20" cy="22" r="5" fill="white"/>',
  ],
  travel: [
    '<path d="M6 44L65 39L96 6H112L90 39L141 42Q160 50 141 58L90 61L112 94H96L65 61L6 56L22 50Z"/>',
    '<rect x="25" y="25" width="110" height="60" rx="8"/><path d="M60 25V10H100V25" stroke="currentColor" stroke-width="6" fill="none"/><path d="M46 25V85M114 25V85" stroke="white" stroke-width="7"/><circle cx="82" cy="54" r="12" fill="white"/>',
  ],
};
export function illustrations() {
  return Object.entries(scenes).map(([topic, paths], i) => ({
    topic,
    images: paths.map((path, j) => {
      const base = colors.palette[[8, 11, 14, 18, 9, 16, 12, 13, 7, 11, 17, 10, 7, 18, 14][i]];
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 160 100"><rect width="160" height="100" fill="' +
        base +
        '"/><rect width="160" height="100" fill="white" opacity=".48"/><g fill="' +
        colors.palette[19] +
        '">' +
        path +
        "</g></svg>";
      return { id: topic + j, data_url: "data:image/svg+xml;base64," + btoa(svg) };
    }),
  }));
}
export function IllustrationGroup({ topic, images }: ReturnType<typeof illustrations>[number]) {
  const { t } = useTranslation();
  const { insertImage } = useEditorActions();
  const title = t(`shelf.${topic}`);
  return (
    <MaterialGroup id={topic} title={title}>
      <div className="grid grid-cols-2 gap-2">
        {images.map(({ id, data_url }, i) => {
          const name = t("shelf.variant", { topic: title, n: i + 1 });
          const insert = (at?: Point) =>
            insertImage(
              {
                kind: "picked",
                picked: {
                  width: 640,
                  height: 400,
                  mime: "image/svg+xml",
                  name: name + ".svg",
                  data_url,
                },
              },
              at,
            );
          return (
            <button
              key={id}
              data-preview-name={name}
              aria-label={name}
              type="button"
              className="rounded-sm hover:ring-1 hover:ring-primary"
              {...draggableMaterial(insert)}
              onClick={() => insert()}
            >
              <img alt="" className="w-full rounded-sm" src={data_url} draggable={false} />
            </button>
          );
        })}
      </div>
    </MaterialGroup>
  );
}
