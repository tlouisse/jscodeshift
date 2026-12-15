---
"jscodeshift": major
---

Remove every implicit parser dependency and add an optional `oxc` parser.

- No default parser. `--parser` is now required (choices: `babel`,
  `babylon`, `oxc`, `ts`, `tsx`), and the Node API needs `options.parser`
  or `.withParser(...)`. Previously the tool silently picked `babel`.
- Every parser backend's AST library is now an optional peerDependency
  instead of a regular dependency: `@babel/core`, `@babel/parser`,
  `@babel/register`, the `@babel/plugin-transform-*` set and
  `@babel/preset-typescript` for the babel/babylon/ts/tsx parsers and the
  `--babel` transform-file compilation; `oxc-parser` + `acorn` +
  `acorn-jsx` + `acorn-typescript` for `oxc`. Consumers only install what
  they actually select, so the default install no longer pulls the whole
  Babel toolchain. Each missing dep fails with an exact `npm install ...`
  hint.
- `--babel` (compile the transform file itself with Babel) now defaults to
  false, so the default CLI path needs no `@babel/*` install at all. Pass
  `--babel` explicitly for transform files written in ESM/TS syntax.
- Add `oxc` parser, built on oxc-parser for the AST (native ESTree shape,
  matching the previous babel/estree convention) and acorn/acorn-typescript
  for the tokens recast needs. Measured 15-28% faster than the babel parser
  across several fixtures while preserving recast's format-preserving
  reprint. Full test suite passes on every parser.

BREAKING CHANGE: Flow support is removed - the `flow` parser choice, the
`flow-parser` and `@babel/preset-flow` dependencies, and Flow-syntax
stripping for the transform file itself. Flow users should pin to
jscodeshift 17.x or migrate their codemods/transform files off Flow syntax.

BREAKING CHANGE: there is no default parser any more. Code that relied on
`jscodeshift(source)` / `--parser` defaulting to `babel` must now name a
parser explicitly and install its AST library. `--babel` also no longer
defaults on.
