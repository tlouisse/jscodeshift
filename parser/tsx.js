
/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

'use strict';

// @babel/parser is an optional peerDependency (not forced on consumers who
// pick a different --parser), so it's required lazily with a clear error.
function loadBabylon() {
  try {
    return require('@babel/parser');
  } catch (err) {
    throw new Error(
      'The "tsx" parser needs @babel/parser installed as an optional ' +
      `peerDependency. Run: npm install @babel/parser\n\n(original error: ${err.message})`
    );
  }
}
const baseOptions = require('./tsOptions');

const options = Object.assign({}, baseOptions);
options.plugins = ['jsx'].concat(baseOptions.plugins);

/**
 * Doesn't accept custom options because babylon should be used directly in
 * that case.
 */
module.exports = function() {
  return {
    parse(code) {
      return loadBabylon().parse(code, options);
    },
  };
};
