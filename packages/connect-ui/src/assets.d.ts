/** An SVG import, inlined by the build as a `data:` URL. */
declare module "*.svg" {
  const url: string;
  export default url;
}
