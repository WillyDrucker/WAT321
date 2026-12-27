/** The bundler puts a page's text into the server. */
declare module "*.md" {
  const text: string;
  export default text;
}
