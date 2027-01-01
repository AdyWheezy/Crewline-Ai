/**
 * The languages whose code gets colours. The diff library knows more than three hundred, and every one of them would be a file
 * in the package. In the build this stands in for its whole list (vite.config.ts). Each is fetched when a change needs it, and
 * a file in any other language is shown plainly.
 */
type Grammar = () => Promise<{ default: unknown[] }>;
export const bundledLanguages: Record<string, Grammar> = {
  astro: () => import('@shikijs/langs/astro'), blade: () => import('@shikijs/langs/blade'), c: () => import('@shikijs/langs/c'), clojure: () => import('@shikijs/langs/clojure'),
  cmake: () => import('@shikijs/langs/cmake'), cmd: () => import('@shikijs/langs/cmd'), cpp: () => import('@shikijs/langs/cpp'), csharp: () => import('@shikijs/langs/csharp'),
  css: () => import('@shikijs/langs/css'), dart: () => import('@shikijs/langs/dart'), diff: () => import('@shikijs/langs/diff'), dockerfile: () => import('@shikijs/langs/dockerfile'),
  dotenv: () => import('@shikijs/langs/dotenv'), elixir: () => import('@shikijs/langs/elixir'), elm: () => import('@shikijs/langs/elm'), erb: () => import('@shikijs/langs/erb'),
  erlang: () => import('@shikijs/langs/erlang'), fish: () => import('@shikijs/langs/fish'), fsharp: () => import('@shikijs/langs/fsharp'), gleam: () => import('@shikijs/langs/gleam'),
  glsl: () => import('@shikijs/langs/glsl'), go: () => import('@shikijs/langs/go'), graphql: () => import('@shikijs/langs/graphql'), groovy: () => import('@shikijs/langs/groovy'),
  handlebars: () => import('@shikijs/langs/handlebars'), haskell: () => import('@shikijs/langs/haskell'), hcl: () => import('@shikijs/langs/hcl'), html: () => import('@shikijs/langs/html'),
  ini: () => import('@shikijs/langs/ini'), java: () => import('@shikijs/langs/java'), javascript: () => import('@shikijs/langs/javascript'), jinja: () => import('@shikijs/langs/jinja'),
  json: () => import('@shikijs/langs/json'), json5: () => import('@shikijs/langs/json5'), jsonc: () => import('@shikijs/langs/jsonc'), jsonl: () => import('@shikijs/langs/jsonl'),
  jsx: () => import('@shikijs/langs/jsx'), julia: () => import('@shikijs/langs/julia'), kotlin: () => import('@shikijs/langs/kotlin'), less: () => import('@shikijs/langs/less'),
  liquid: () => import('@shikijs/langs/liquid'), lua: () => import('@shikijs/langs/lua'), makefile: () => import('@shikijs/langs/makefile'), markdown: () => import('@shikijs/langs/markdown'),
  mdx: () => import('@shikijs/langs/mdx'), nginx: () => import('@shikijs/langs/nginx'), nix: () => import('@shikijs/langs/nix'), 'objective-cpp': () => import('@shikijs/langs/objective-cpp'),
  ocaml: () => import('@shikijs/langs/ocaml'), perl: () => import('@shikijs/langs/perl'), php: () => import('@shikijs/langs/php'), postcss: () => import('@shikijs/langs/postcss'),
  powershell: () => import('@shikijs/langs/powershell'), prisma: () => import('@shikijs/langs/prisma'), properties: () => import('@shikijs/langs/properties'), protobuf: () => import('@shikijs/langs/protobuf'),
  pug: () => import('@shikijs/langs/pug'), python: () => import('@shikijs/langs/python'), r: () => import('@shikijs/langs/r'), razor: () => import('@shikijs/langs/razor'),
  rst: () => import('@shikijs/langs/rst'), ruby: () => import('@shikijs/langs/ruby'), rust: () => import('@shikijs/langs/rust'), sass: () => import('@shikijs/langs/sass'),
  scala: () => import('@shikijs/langs/scala'), scss: () => import('@shikijs/langs/scss'), solidity: () => import('@shikijs/langs/solidity'), sql: () => import('@shikijs/langs/sql'),
  svelte: () => import('@shikijs/langs/svelte'), swift: () => import('@shikijs/langs/swift'), tf: () => import('@shikijs/langs/terraform'), tfvars: () => import('@shikijs/langs/terraform'),
  toml: () => import('@shikijs/langs/toml'), tsx: () => import('@shikijs/langs/tsx'), twig: () => import('@shikijs/langs/twig'), typescript: () => import('@shikijs/langs/typescript'),
  vb: () => import('@shikijs/langs/vb'), vue: () => import('@shikijs/langs/vue'), xml: () => import('@shikijs/langs/xml'), yaml: () => import('@shikijs/langs/yaml'),
  yml: () => import('@shikijs/langs/yaml'), zig: () => import('@shikijs/langs/zig'), zsh: () => import('@shikijs/langs/zsh'),
};
