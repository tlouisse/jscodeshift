/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

'use strict';

/**
 * oxc (https://oxc.rs) is a Rust-based JS/TS/JSX parser, optionally usable
 * instead of @babel/parser as jscodeshift's parser. It parses a superset
 * of JS/JSX/TS/TSX permissively (mirrors parser/babylon.js's "parse
 * everything" intent, minus Flow syntax).
 *
 * `oxc-parser`, `acorn`, `acorn-jsx` and `acorn-typescript` are optional
 * peerDependencies, not regular dependencies - this parser is opt-in
 * (`--parser=oxc`), so consumers who never select it don't pay the
 * install size or attack-surface cost of a native Rust binary + tokenizer
 * stack they don't use. Required lazily, below, with a clear error if
 * they're missing.
 *
 * oxc's AST is already ESTree-shaped natively (plain `Literal`, `Property`,
 * etc, not Babel's `StringLiteral`/`ObjectProperty`). That's exactly what
 * jscodeshift's default parser (parser/babel5Compat.js) also produces, via
 * @babel/parser's `estree` plugin - jscodeshift's internal Collection
 * filters (e.g. VariableDeclarator's `requiresModule`, which compares
 * parsed nodes against `ast-types` builders like `b.literal()`) are
 * written assuming that shape. So we hand oxc's Program straight to
 * recast (after the fixups below), rather than converting it to Babel-AST
 * shape - no estree-to-babel step needed, and an earlier attempt to add
 * one broke `astNodesAreEquivalent`-based filters because `b.literal()`
 * always builds ESTree `Literal`, never `StringLiteral`.
 *
 * recast needs two things oxc doesn't supply:
 * - `node.loc.{start,end}.{line,column}` on every node (oxc only emits
 *   `start`/`end` character offsets). Backfilled below.
 * - a `tokens` array; without one recast falls back to `esprima.tokenize()`
 *   on every parse, which throws on JSX and on syntax it doesn't recognize.
 *   Supplied via acorn (JS/JSX) and acorn-typescript (TS/TSX) instead - a
 *   correctness fix, not a proven perf win (benchmarked: real tokens cost
 *   roughly the same as the esprima fallback on JSX-free code, see the
 *   js-ast-parser-tooling skill).
 *
 * oxc also represents explicit source parens as a `ParenthesizedExpression`
 * wrapper node (TS-ESTree convention). @babel/parser instead sets
 * `node.extra.parenthesized = true` on the inner node directly, no
 * wrapper - and jscodeshift's own src/template.js relies on exactly that
 * convention (it clears `expression.extra.parenthesized` after
 * force-wrapping a template string in parens to parse it as an
 * expression). Left as wrapper nodes, they get spliced into trees and
 * dutifully re-print their own redundant parens forever. Unwrapped below.
 */

const FAKE_FILENAME = 'jscodeshift-oxc.tsx';

const OPTIONAL_PEER_DEPS = ['oxc-parser', 'acorn', 'acorn-jsx', 'acorn-typescript'];

let deps = null;
function loadDeps() {
  if (deps) {
    return deps;
  }
  let parseSync, acorn, acornJsx, acornTs;
  try {
    parseSync = require('oxc-parser').parseSync;
    acorn = require('acorn');
    acornJsx = require('acorn-jsx');
    acornTs = require('acorn-typescript').default;
  } catch (err) {
    throw new Error(
      'The "oxc" parser needs its optional peer dependencies, which ' +
      'aren\'t installed as regular dependencies to keep jscodeshift\'s ' +
      'default install small. Run:\n\n' +
      `  npm install ${OPTIONAL_PEER_DEPS.join(' ')}\n\n` +
      `(original error: ${err.message})`
    );
  }
  deps = {
    parseSync,
    JsxTokenizer: acorn.Parser.extend(acornJsx()),
    TsxTokenizer: acorn.Parser.extend(acornTs({ jsx: true })),
  };
  return deps;
}

function tokenize(source) {
  const { JsxTokenizer, TsxTokenizer } = loadDeps();
  for (const Parser of [JsxTokenizer, TsxTokenizer]) {
    try {
      return [...Parser.tokenizer(source, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        locations: true,
        allowImportExportEverywhere: true,
      })];
    } catch (_) {
      // Try the next tokenizer; if all fail, recast's own esprima
      // fallback still kicks in (slower, and fails on the syntax that
      // got us here too, but matches pre-oxc behavior rather than
      // hard-erroring on the whole parse).
    }
  }
  return null;
}

/**
 * oxc emits a couple of newer-ESTree-spec type names this version of
 * ast-types (bundled transitively via recast) doesn't know about yet:
 * `PropertyDefinition` (class fields) and `PrivateIdentifier` (`#x`).
 * Babel's `estree` plugin normalizes these to the older names ast-types
 * does recognize (`ClassProperty`, `PrivateName`), so we do the same here.
 * Field shapes are otherwise compatible except `PrivateName` wraps its
 * identifier in an `id` field instead of storing `name` directly.
 */
function normalizeNodeTypes(node) {
  if (node.type === 'PropertyDefinition') {
    node.type = 'ClassProperty';
  } else if (node.type === 'PrivateIdentifier') {
    node.type = 'PrivateName';
    node.id = { type: 'Identifier', name: node.name, loc: node.loc, start: node.start, end: node.end, range: node.range };
    delete node.name;
  }
}

// Unwraps a (possibly nested, e.g. `((x))`) ParenthesizedExpression into
// its innermost expression, in Babel's `extra.parenthesized` convention,
// keeping the outer `loc`/`start`/`end` (the full parenthesized span) so
// recast's reprint-preservation still matches the original source range.
function unwrapParens(node) {
  while (node.type === 'ParenthesizedExpression') {
    const inner = node.expression;
    inner.loc = node.loc;
    inner.start = node.start;
    inner.end = node.end;
    inner.range = node.range;
    inner.extra = Object.assign({}, inner.extra, { parenthesized: true });
    node = inner;
  }
  return node;
}

function addLoc(source) {
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') {
      lineStarts.push(i + 1);
    }
  }

  function posFor(offset) {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return { line: lo + 1, column: offset - lineStarts[lo] };
  }

  function fixup(node) {
    if (
      typeof node.start === 'number' &&
      typeof node.end === 'number' &&
      !node.loc
    ) {
      node.loc = { start: posFor(node.start), end: posFor(node.end) };
      node.range = [node.start, node.end];
    }
    if (node.type) {
      normalizeNodeTypes(node);
    }
  }

  function walk(node) {
    if (!node || typeof node !== 'object') {
      return node;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        let child = node[i];
        if (child && typeof child === 'object' && !Array.isArray(child)) {
          fixup(child);
          if (child.type === 'ParenthesizedExpression') {
            child = unwrapParens(child);
            node[i] = child;
          }
        }
        walk(child);
      }
      return node;
    }
    for (const key in node) {
      if (key === 'loc' || key === 'range') {
        continue;
      }
      let child = node[key];
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        fixup(child);
        if (child.type === 'ParenthesizedExpression') {
          child = unwrapParens(child);
          node[key] = child;
        }
      }
      walk(child);
    }
    return node;
  }

  return function(root) {
    fixup(root);
    if (root.type === 'ParenthesizedExpression') {
      root = unwrapParens(root);
    }
    walk(root);
    return root;
  };
}

const defaultOptions = {
  sourceType: 'module',
};

module.exports = function(options = defaultOptions) {
  return {
    parse(source) {
      const { parseSync } = loadDeps();
      const result = parseSync(FAKE_FILENAME, source, options);
      if (result.errors && result.errors.length) {
        const err = new Error(
          `oxc parse error: ${result.errors[0].message}`
        );
        err.oxcErrors = result.errors;
        throw err;
      }
      const program = addLoc(source)(result.program);
      const tokens = tokenize(source);
      if (tokens) {
        program.tokens = tokens;
      }
      return program;
    },
  };
};
