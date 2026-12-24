declare module "virtual:editor-locales" {
  type Packed = { [key: string]: Packed | [string, string | 0, string | 0] };
  const messages: Packed;
  export default messages;
}
