
/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

'use strict';

const CHOICES = ['babel', 'babylon', 'oxc', 'ts', 'tsx'];

module.exports = function getParser(parserName, options) {
  switch (parserName) {
    case 'babylon':
      return require('../parser/babylon')(options);
    case 'ts':
      return require('../parser/ts')(options);
    case 'tsx':
      return require('../parser/tsx')(options);
    case 'oxc':
      return require('../parser/oxc')(options);
    case 'babel':
      return require('../parser/babel5Compat')(options);
    default:
      // There is no default parser. Every parser backend's AST library is
      // an optional peerDependency (none are forced on every consumer just
      // because jscodeshift picked one for them) - so the caller must say
      // which one they installed and want.
      throw new Error(
        `jscodeshift has no default parser. Pass one of ${CHOICES.join(', ')} ` +
        `as the "parser" option (or --parser on the CLI), and install its ` +
        `AST library yourself: @babel/parser for babel/babylon/ts/tsx, or ` +
        'oxc-parser + acorn + acorn-jsx + acorn-typescript for oxc.'
      );
  }
};
