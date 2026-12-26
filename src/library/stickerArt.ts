import paint from "./stickerColors.json";

// 透明底的离线插画。所有图案在 64 × 64 画幅内绘制，颜色只用于素材内容。
const {
  ink,
  white,
  cream,
  peach,
  rose,
  pink,
  red,
  wine,
  gold,
  lemon,
  orange,
  rust,
  sand,
  brown,
  cocoa,
  fog,
  slate,
  night,
  blue,
  sky,
  ice,
  teal,
  mint,
  lime,
  leaf,
  purple,
  lilac,
} = paint;
// 白色外轮廓在浅色缩略图和白纸上都要可见，眼睛高光等内部细节保持纯白。
const contour = `stroke="${slate}" stroke-width="1.5" stroke-opacity=".65"`;
const oval = (x: number, y: number, rx: number, ry = rx, fill = ink) =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" ${fill === white && rx >= 7 && ry >= 7 ? contour : ""}/>`;
const shape = (fill: string, d: string) =>
  `<path fill="${fill}" d="${d}" ${fill === white ? contour : ""}/>`;
const line = (d: string, stroke = ink, width = 2) =>
  `<path d="${d}" stroke="${stroke}" stroke-width="${width}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
const pair = (part: string) => part + `<g transform="translate(64 0) scale(-1 1)">${part}</g>`;
const eye = (x: number, y: number, r = 3) =>
  oval(x, y, r, r + 0.6) + oval(x - 0.7, y - 1, 0.95, 0.95, white);
const whiskers = pair(line("M6 40L15 42M6 47L15 45", cocoa, 1.6));
const triangle = (color: string) =>
  shape(color, "M9 31Q4 1 11 6L29 20Z") + shape(peach, "M13 24L11 12L21 20Z");
const antler = line("M21 22Q12 15 15 4M14 12L7 9M18 18L9 17", cocoa, 3.5);
const tuft = (color: string) => shape(color, "M23 18L19 8L30 13L35 6L39 13L46 11L41 20Z");
const snout = (color: string) => oval(32, 45, 13, 8, color) + pair(oval(27, 45, 1.8, 2.6, cocoa));
const ears = (color: string, r = 10) =>
  oval(15, 17, r, r, color) + oval(15, 17, r * 0.58, r * 0.58, peach);
const horn = shape(gold, "M25 19Q13 20 13 6Q18 12 25 11Z");
const muzzle =
  oval(32, 45, 12, 8, cream) +
  line("M32 44Q29 50 25 46M32 44Q35 50 39 46", ink, 1.7) +
  shape(ink, "M27 41Q32 39 37 41Q32 49 27 41");
type Face = {
  ears?: string;
  fur: string;
  top?: string;
  marks?: string;
  mouth?: string;
  rear?: string;
};
function portrait({ ears = "", fur, top = "", marks = "", mouth = muzzle, rear = "" }: Face) {
  return (
    rear +
    pair(ears) +
    shape(fur, "M7 37C7 22 15 14 32 14S57 22 57 37Q60 56 32 57Q4 56 7 37") +
    top +
    marks +
    pair(eye(21, 34) + oval(15, 41, 3.7, 2, pink)) +
    mouth
  );
}
const blaze = shape(cream, "M27 16Q32 13 37 16L34 31L44 48H20L30 31Z");
const mane = Array.from(
  { length: 12 },
  (_, i) => `<g transform="rotate(${30 * i} 32 33)">${oval(32, 12, 9, 9, orange)}</g>`,
).join("");
const faceSpecs: Record<string, Face> = {
  calf: {
    fur: white,
    ears: horn + oval(9, 20, 7, 4, cocoa),
    marks: shape(cocoa, "M9 26Q14 15 28 14Q29 29 9 26") + oval(44, 23, 6, 5, cocoa),
    mouth: snout(pink),
  },
  lamb: {
    fur: sand,
    ears: oval(10, 27, 8, 6, brown),
    top: [12, 22, 32, 42, 52]
      .map((x, i) => oval(x, i === 2 ? 15 : i % 2 ? 17 : 22, 8, 8, white))
      .join(""),
  },
  hippo: { fur: slate, ears: ears(slate, 7), mouth: pair(oval(26, 54, 3, 4, white)) + snout(fog) },
  bunny: {
    fur: white,
    ears: oval(21, 18, 7, 16, white) + oval(21, 17, 3.5, 11, pink),
    mouth:
      whiskers + shape(rose, "M27 40H37L32 45Z") + line("M32 45Q28 50 25 46M32 45Q36 50 39 46"),
  },
  fawn: {
    fur: sand,
    ears: antler + oval(10, 22, 8, 5, brown),
    marks: pair(oval(24, 23, 2, 2, cream) + oval(30, 27, 1.6, 1.6, cream)),
  },
  fox: {
    fur: orange,
    ears: triangle(orange),
    marks: shape(cream, "M7 35Q24 37 32 48Q40 37 57 35Q59 57 32 57Q5 57 7 35"),
  },
  kitten: {
    fur: gold,
    ears: triangle(gold),
    top: shape(rust, "M21 16L26 25L27 15L32 26L36 15L39 25L43 16Q32 12 21 16"),
    mouth: whiskers + muzzle,
  },
  mouse: {
    fur: fog,
    ears: ears(slate, 12),
    mouth: whiskers + oval(32, 43, 5, 4, rose) + shape(white, "M28 47H36V53H28Z"),
  },
  raccoon: {
    fur: slate,
    ears: triangle(slate),
    marks: pair(shape(night, "M7 30Q16 20 31 32Q25 47 7 38Z") + oval(21, 34, 5, 6, white)),
  },
  panda: {
    fur: white,
    ears: oval(15, 15, 10, 10, ink),
    marks: pair(oval(20, 34, 8, 10, ink) + oval(21, 34, 4.5, 5, white)),
  },
  pony: { fur: brown, ears: triangle(brown), top: tuft(cocoa), marks: blaze, mouth: snout(sand) },
  bear: { fur: brown, ears: ears(brown), top: tuft(brown) },
  elephant: {
    fur: fog,
    ears: oval(13, 31, 12, 18, slate) + oval(12, 31, 8, 13, pink),
    mouth:
      pair(shape(cream, "M17 43Q15 52 26 55L24 44Z")) +
      line("M32 40V51Q32 63 44 54", slate, 10) +
      line("M29 45H35M29 50H35", fog, 1.4),
  },
  puppy: {
    fur: cream,
    ears: oval(11, 25, 8, 15, brown),
    marks: oval(21, 30, 9, 11, sand),
    mouth: muzzle + shape(rose, "M28 48H36V51Q32 59 28 51Z"),
  },
  corgi: { fur: sand, ears: triangle(sand), marks: blaze + pair(oval(16, 47, 8, 6, cream)) },
  husky: { fur: night, ears: triangle(night), marks: pair(oval(21, 37, 11, 13, white)) + blaze },
  monkey: {
    fur: cocoa,
    ears: ears(brown, 9),
    top: tuft(cocoa),
    marks: pair(oval(22, 36, 12, 14, sand)),
    mouth: oval(32, 45, 15, 9, sand) + line("M23 44Q32 55 41 44"),
  },
  hedgehog: {
    fur: sand,
    rear: shape(
      cocoa,
      "M4 48L6 37L1 29L10 25L6 13L18 15L23 5L32 12L41 5L46 15L58 13L54 25L63 29L58 37L60 48Z",
    ),
    marks: pair(oval(22, 38, 13, 14, cream)),
  },
  duck: {
    fur: lemon,
    top: tuft(gold),
    mouth: oval(32, 46, 13, 6, orange) + line("M22 46Q32 49 42 46", rust),
  },
  pig: { fur: pink, ears: triangle(rose), mouth: snout(rose) },
  koala: {
    fur: fog,
    ears: ears(slate, 13),
    top: tuft(fog),
    mouth: oval(32, 41, 6, 8, ink) + line("M30 38L31 36", white),
  },
  rhino: {
    fur: slate,
    ears: ears(night, 7),
    mouth: snout(fog) + shape(white, "M26 41L32 24L38 41Z"),
  },
  lion: { fur: gold, rear: mane, ears: ears(gold, 7) },
  tiger: {
    fur: orange,
    ears: ears(orange, 8),
    marks:
      pair(shape(cocoa, "M8 29L15 31L7 33M7 37L14 39L8 41M21 16L25 24L26 15Z")) +
      shape(cocoa, "M29 14H35L32 26Z"),
    mouth: muzzle + whiskers,
  },
  giraffe: {
    fur: gold,
    ears: line("M22 18L20 6", sand, 5) + oval(20, 6, 4, 4, brown) + oval(9, 23, 8, 4, sand),
    marks: pair(oval(15, 25, 4, 4, brown) + oval(26, 21, 3, 3, brown)),
    mouth: snout(cream),
  },
  zebra: {
    fur: white,
    ears: triangle(ink),
    top: tuft(ink),
    marks: pair(shape(ink, "M7 32L16 36L7 37M8 27L17 29L10 23M19 17L27 27L25 15Z")),
    mouth: snout(slate),
  },
  polarBear: {
    fur: ice,
    ears: ears(ice, 9),
    mouth: oval(32, 44, 12, 9, white) + oval(32, 42, 6, 4, night) + line("M27 48Q32 52 37 48"),
  },
  goat: {
    fur: cream,
    ears: horn + oval(10, 24, 8, 5, sand),
    mouth: shape(white, "M23 50L32 62L41 50Z") + muzzle,
  },
  chick: { fur: gold, top: tuft(red), mouth: shape(orange, "M23 44L32 38L41 44L32 51Z") },
  owl: {
    fur: purple,
    ears: triangle(purple),
    marks: pair(oval(21, 34, 11, 12, white)),
    mouth: shape(gold, "M26 39H38L32 47Z"),
  },
};

const feelers = pair(line("M30 24Q29 13 21 9") + oval(21, 9, 2));
const legs = pair(line("M23 31L12 23L8 25M19 37L8 37M21 44L12 52L7 51"));
const wings = pair(oval(19, 19, 10, 14, ice) + oval(19, 19, 5, 9, sky));
const beetle = (body: string, detail: string) =>
  legs +
  feelers +
  oval(32, 22, 12, 11) +
  oval(32, 38, 18, 21, body) +
  line("M32 19V58", ink) +
  pair(detail);
const insects = {
  ladybug: beetle(
    red,
    oval(24, 29, 4) + oval(21, 42, 4) + oval(27, 50, 2.5) + oval(21, 25, 2, 2, white),
  ),
  bee:
    wings +
    shape(ink, "M28 51L32 61L37 51Z") +
    oval(32, 37, 14, 19, gold) +
    shape(ink, "M19 29H45L46 35H18ZM19 42H45L42 48H22Z") +
    oval(32, 23, 11, 10) +
    pair(oval(28, 21, 2, 2, white)),
  jewel: beetle(teal, line("M23 24Q12 35 24 51", mint, 4) + line("M27 28V43", lemon)),
  butterfly:
    pair(
      shape(blue, "M32 30C17 -4 0 0 5 19Q6 27 17 31C-2 49 23 65 32 37Z") +
        oval(16, 20, 7, 9, sky) +
        oval(20, 42, 6, 7, lilac) +
        oval(17, 18, 3, 3, white),
    ) +
    feelers +
    oval(32, 34, 4, 16),
  dragonfly:
    pair(
      shape(ice, "M31 30Q5 1 2 18Q1 27 31 30M30 31Q1 29 4 42Q6 51 30 31") +
        line("M30 28L9 17M30 32L10 40", sky),
    ) +
    line("M32 18V58", blue, 6) +
    pair(oval(28, 15, 5, 5, teal)) +
    oval(32, 30, 5, 10, mint),
  caterpillar:
    [0, 1, 2, 3, 4]
      .map(
        (i) =>
          oval(10 + i * 10, 40 - Math.sin(i * 2) * 5, 8, 9, i % 2 ? lime : leaf) +
          oval(10 + i * 10, 49 - Math.sin(i * 2) * 5, 2),
      )
      .join("") +
    line("M45 20L40 10M52 20L57 9") +
    oval(48, 27, 13, 13, lime) +
    eye(44, 25, 2) +
    eye(53, 25, 2) +
    line("M45 31Q49 35 52 31"),
  firefly:
    legs +
    feelers +
    oval(32, 38, 13, 21, lemon) +
    oval(32, 48, 8, 8, gold) +
    oval(32, 20, 9, 8, night) +
    pair(shape(mint, "M31 21Q9 15 12 46Q21 46 31 21Z")) +
    pair(line("M10 10V18M6 14H14", gold)),
  moth:
    pair(
      shape(rust, "M32 16Q6 21 3 49Q18 55 31 41Z") +
        shape(gold, "M27 25Q15 27 8 43Q24 39 27 25Z") +
        oval(18, 37, 3, 4, wine),
    ) +
    feelers +
    oval(32, 31, 5, 19, brown),
  ant:
    line(
      "M11 20L5 10M19 20L24 9M22 30L16 42L4 43M29 33L26 48L19 56M34 34L43 51L52 52M25 27L32 14L40 11",
      cocoa,
      3,
    ) +
    oval(47, 30, 15, 12, cocoa) +
    oval(29, 31, 8, 7, rust) +
    oval(15, 23, 11, 10, brown) +
    oval(11, 21, 3, 3, white),
};
function animal(fur: string, ear: string, tail: string, detail = "") {
  return (
    tail +
    line("M15 38V52M37 37V52", cocoa, 6) +
    oval(27, 36, 20, 12, fur) +
    line("M22 40V53M42 38V53", fur, 7) +
    ear +
    oval(46, 26, 13, 13, fur) +
    oval(54, 30, 8, 6, cream) +
    oval(60, 28, 2.2) +
    eye(48, 23, 2) +
    detail
  );
}
const tail = line("M14 37Q2 33 5 19", brown, 4);
const land = {
  lionCub: animal(gold, oval(44, 25, 19, 19, orange), tail + oval(5, 17, 4, 6, orange)),
  runningRabbit: animal(
    fog,
    oval(38, 15, 5, 14, fog) + oval(49, 15, 5, 13, fog) + oval(38, 14, 2, 9, pink),
    oval(9, 32, 7, 7, white),
    oval(24, 42, 11, 10, white),
  ),
  redFox: animal(
    orange,
    shape(orange, "M34 21L33 3L46 14L54 5L56 23Z"),
    shape(orange, "M21 41Q0 40 4 5Q5 15 18 23Z") + shape(cream, "M4 5Q8 16 17 20L5 23Z"),
  ),
  spottedDeer: animal(
    sand,
    line("M41 19L36 4M38 10L31 6M50 17L52 4M51 11L58 6", brown, 3),
    oval(9, 29, 6, 4, cream),
    oval(17, 34, 3, 3, cream) + oval(26, 30, 2, 2, cream) + oval(28, 39, 3, 3, cream),
  ),
  squirrel: animal(
    rust,
    shape(brown, "M36 20L35 7L46 15L53 10L56 20Z"),
    shape(orange, "M17 46C-13 8 23 -6 28 14Q28 23 18 17Q14 28 28 33Z"),
    oval(38, 46, 7, 8, sand) + line("M31 42H45", cocoa, 4),
  ),
  ponyRide: animal(
    sand,
    shape(brown, "M31 32Q29 8 46 12L43 4L55 15L34 35Z"),
    line("M17 29Q3 20 5 46", brown, 7),
    shape(blue, "M18 25V33Q25 41 32 33V25Z"),
  ),
  lambWalk: animal(
    cream,
    oval(37, 20, 7, 5, brown),
    tail,
    shape(
      white,
      "M9 41C1 35 5 25 12 25Q14 18 22 22Q29 18 33 26Q43 28 38 37Q39 46 31 45Q23 53 17 46Q9 48 9 41Z",
    ),
  ),
  piglet: animal(
    pink,
    shape(rose, "M36 21L32 9L47 15Z"),
    line("M14 35C-6 27 15 13 10 28L5 25", rose),
    oval(57, 30, 6, 5, rose) + oval(55, 30, 1) + oval(59, 30, 1),
  ),
  stripedCat: animal(
    gold,
    shape(orange, "M33 21L33 7L45 15L55 6L56 19Z"),
    line("M15 36Q2 34 6 13", orange, 7),
    line("M17 27L20 34M24 25L26 32M31 26L32 31", rust, 3),
  ),
};
function house(wall: string, roof: string, top: string, detail = "") {
  return (
    shape(wall, "M9 29H55V57H9Z") +
    shape(roof, top) +
    pair(shape(white, "M14 36H23V46H14Z") + line("M18 36V46M14 41H23", sky, 1.5)) +
    shape(cocoa, "M27 57V40Q32 33 37 40V57Z") +
    oval(34, 48, 1, 1, lemon) +
    detail +
    line("M5 58H59", slate, 2)
  );
}
const triangleRoof = "M3 30L32 6L61 30Z";
const buildings = {
  cottage: house(cream, red, triangleRoof, oval(32, 21, 5, 5, white) + oval(32, 21, 3, 3, sky)),
  bakery: house(
    peach,
    red,
    "M5 31L10 13H54L59 31Z",
    [10, 21, 32, 43, 54].map((x, i) => line(`M${x} 24V31`, i % 2 ? cream : red, 10)).join(""),
  ),
  townHall: house(
    ice,
    blue,
    triangleRoof,
    pair(line("M11 31V54M24 31V54", white, 4)) + oval(32, 21, 4, 4, gold),
  ),
  villa: house(
    lemon,
    teal,
    "M4 29L14 11H50L60 29Z",
    pair(shape(cream, "M15 25V19L20 13L25 19V25Z") + oval(20, 21, 3, 3, blue)),
  ),
  clinic: house(white, sky, "M7 30V13H57V30Z", line("M26 21H38M32 15V27", red, 5)),
  cabin: house(
    sand,
    brown,
    triangleRoof,
    shape(white, "M3 30L32 6L61 30L44 23L34 28L26 21Z") + pair(oval(8, 48, 6, 10, leaf)),
  ),
  school: house(
    gold,
    blue,
    triangleRoof,
    line("M32 15V3") +
      shape(red, "M33 3H46L42 6L46 9H33Z") +
      oval(32, 22, 5, 5, white) +
      line("M32 18V22H35"),
  ),
  castle: house(
    lilac,
    purple,
    triangleRoof,
    pair(
      shape(slate, "M6 24H18V57H6Z") +
        shape(night, "M2 25L12 4L22 25Z") +
        line("M12 32V38", ice, 4),
    ),
  ),
  greenhouse: house(
    ice,
    mint,
    "M4 31L19 10H45L60 31Z",
    pair(line("M24 10L18 30", teal) + oval(10, 49, 6, 8, leaf) + oval(17, 52, 5, 6, lime)),
  ),
};
const faces = Object.fromEntries(
  Object.entries(faceSpecs).map(([id, spec]) => [id, portrait(spec)]),
);
export const illustratedPacks = Object.entries({ insects, land, faces, buildings }).map(
  ([key, drawings]) => ({
    key,
    items: Object.entries(drawings).map(([name, drawing]) => ({
      id: "art_" + name,
      size: 96,
      multi: false,
      data_url:
        "data:image/svg+xml;base64," +
        btoa(
          `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 64 64">${drawing}</svg>`,
        ),
    })),
  }),
);
