// EMAGE01! 固定版本，盐和随机数每次重取。头部也在认证范围内。口令和密钥均不发给联调桥。
const magic = new TextEncoder().encode("EMAGE01!");
const saltSize = 16,
  nonceSize = 12;
const headerSize = magic.length + saltSize + nonceSize;
const maxFile = 50 * 1024 * 1024;

function encode(data: Uint8Array) {
  let str = "";
  for (let i = 0; i < data.length; i += 0x8000)
    str += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(str);
}

function decode(data: string) {
  const str = atob(data);
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i);
  return bytes;
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, usage: KeyUsage) {
  const input = new TextEncoder().encode(password);
  try {
    const material = await crypto.subtle.importKey("raw", input, "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      [usage],
    );
  } finally {
    input.fill(0);
  }
}

async function parameters(header: Uint8Array<ArrayBuffer>, password: string, usage: KeyUsage) {
  const salt = header.subarray(magic.length, magic.length + saltSize);
  const iv = header.subarray(magic.length + saltSize);
  const key = await derive(password, salt, usage);
  return { key, algorithm: { name: "AES-GCM", iv, additionalData: header, tagLength: 128 } };
}

export async function protectProject(data: string, password: string) {
  const plain = decode(data);
  try {
    if (plain.length + headerSize + 16 > maxFile) throw new RangeError();
    const header = crypto.getRandomValues(new Uint8Array(headerSize));
    header.set(magic);
    const { key, algorithm } = await parameters(header, password, "encrypt");
    const encrypted = await crypto.subtle.encrypt(algorithm, key, plain);
    const file = new Uint8Array(headerSize + encrypted.byteLength);
    file.set(header);
    file.set(new Uint8Array(encrypted), headerSize);
    return encode(file);
  } finally {
    plain.fill(0);
  }
}

export async function unlockProject(data: string, password: string) {
  const file = decode(data);
  if (
    file.length <= headerSize + 16 ||
    file.length > maxFile ||
    !magic.every((byte, i) => file[i] === byte)
  )
    throw new Error();
  const { key, algorithm } = await parameters(file.subarray(0, headerSize), password, "decrypt");
  const plain = new Uint8Array(
    await crypto.subtle.decrypt(algorithm, key, file.subarray(headerSize)),
  );
  try {
    return encode(plain);
  } finally {
    plain.fill(0);
  }
}
