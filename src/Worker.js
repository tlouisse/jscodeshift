
/**
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

'use strict';

const EventEmitter = require('events').EventEmitter;

const async = require('neo-async');
const fs = require('graceful-fs');
const writeFileAtomic = require('write-file-atomic');
const getParser = require('./getParser');

const jscodeshift = require('./core');

// Same as @babel/core's DEFAULT_EXTENSIONS - inlined so requiring Worker.js
// doesn't force a @babel/core install just to read a 6-item constant.
// @babel/core is an optional peerDependency, only needed when --babel
// (off by default) actually runs below.
const DEFAULT_EXTENSIONS = ['.js', '.jsx', '.es6', '.es', '.mjs', '.cjs'];

let presetEnv;
try {
  presetEnv = require('@babel/preset-env');
} catch (_) {}

let emitter;
let finish;
let notify;
let transform;
let parserFromTransform;

if (module.parent) {
  emitter = new EventEmitter();
  emitter.send = (data) => { run(data); };
  finish = () => { emitter.emit('disconnect'); };
  notify = (data) => { emitter.emit('message', data); };
  module.exports = (args) => {
    setup(args[0], args[1]);
    return emitter;
  };
} else {
  finish = () => setImmediate(() => process.disconnect());
  notify = (data) => { process.send(data); };
  process.on('message', (data) => { run(data); });
  setup(process.argv[2], process.argv[3]);
}

// The parser and the jscodeshift instance bound to it don't change between
// files in a run, but prepareJscodeshift() is called once per file. Building
// a fresh parser object and re-running withParser()/enrichCore() (which
// Object.assigns every ast-types named type + builder and re-copies every
// collection's filters/mappings) for each file is pure waste and heavy
// allocation churn. Cache both per options object.
let cachedOptions = null;
let cachedJscodeshift = null;
function prepareJscodeshift(options) {
  if (cachedJscodeshift && cachedOptions === options) {
    return cachedJscodeshift;
  }
  const parser = parserFromTransform ||
    getParser(options.parser, options.parserConfig);
  cachedJscodeshift = jscodeshift.withParser(parser);
  cachedOptions = options;
  return cachedJscodeshift;
}

function setup(tr, babel) {
  if (babel === 'babel') {
    const presets = [];
    if (presetEnv) {
      presets.push([
        presetEnv.default,
        {targets: {node: true}},
      ]);
    }
    if (/\.tsx?$/.test(tr)) {
      presets.push(require('@babel/preset-typescript').default);
    }

    try {
      require('@babel/register')({
        configFile: false,
        babelrc: false,
        presets,
        plugins: [
          require('@babel/plugin-transform-class-properties').default,
          require('@babel/plugin-transform-nullish-coalescing-operator').default,
          require('@babel/plugin-transform-optional-chaining').default,
          require('@babel/plugin-transform-modules-commonjs').default,
          require('@babel/plugin-transform-private-methods').default,
        ],
        extensions: [...DEFAULT_EXTENSIONS, '.ts', '.tsx'],
        // By default, babel register only compiles things inside the current working directory.
        // https://github.com/babel/babel/blob/2a4f16236656178e84b05b8915aab9261c55782c/packages/babel-register/src/node.js#L140-L157
        ignore: [
          // Ignore parser related files
          /@babel\/parser/,
          /\/oxc-parser\//,
          /\/recast\//,
          /\/ast-types\//,
        ],
      });
    } catch (err) {
      throw new Error(
        'Compiling the transform file with Babel (--babel) needs @babel/core ' +
        'and friends installed as optional peerDependencies. Run:\n\n' +
        '  npm install @babel/core @babel/register @babel/preset-typescript ' +
        '@babel/plugin-transform-class-properties ' +
        '@babel/plugin-transform-nullish-coalescing-operator ' +
        '@babel/plugin-transform-optional-chaining ' +
        '@babel/plugin-transform-modules-commonjs ' +
        '@babel/plugin-transform-private-methods\n\n' +
        `(original error: ${err.message})`
      );
    }
  }

  const module = require(tr);
  transform = typeof module.default === 'function' ?
    module.default :
    module;
  if (module.parser) {
    parserFromTransform = typeof module.parser === 'string' ?
      getParser(module.parser) :
      module.parser;
  }
}

function free() {
  notify({action: 'free'});
}

function updateStatus(status, file, msg) {
  msg = msg ? file + ' ' + msg : file;
  notify({action: 'status', status: status, msg: msg});
}

function report(file, msg) {
  notify({action: 'report', file, msg});
}

function empty() {}

function stats(name, quantity) {
  quantity = typeof quantity !== 'number' ? 1 : quantity;
  notify({action: 'update', name: name, quantity: quantity});
}

function trimStackTrace(trace) {
  if (!trace) {
    return '';
  }
  // Remove this file from the stack trace of an error thrown in the transformer
  const lines = trace.split('\n');
  const result = [];
  lines.every(function(line) {
    if (line.indexOf(__filename) === -1) {
      result.push(line);
      return true;
    }
  });
  return result.join('\n');
}

function run(data) {
  const files = data.files;
  const options = data.options || {};
  if (!files.length) {
    finish();
    return;
  }
  async.each(
    files,
    function(file, callback) {
      fs.readFile(file, async function(err, source) {
        if (err) {
          updateStatus('error', file, 'File error: ' + err);
          callback();
          return;
        }
        source = source.toString();
        try {
          const jscodeshift = prepareJscodeshift(options);
          const out = await transform(
            {
              path: file,
              source: source,
            },
            {
              j: jscodeshift,
              jscodeshift: jscodeshift,
              stats: options.dry ? stats : empty,
              report: msg => report(file, msg),
            },
            options
          );
          if (!out || out === source) {
            updateStatus(out ? 'nochange' : 'skip', file);
            callback();
            return;
          }
          if (options.print) {
            console.log(out); // eslint-disable-line no-console
          }
          if (!options.dry) {
            writeFileAtomic(file, out, function(err) {
              if (err) {
                updateStatus('error', file, 'File writer error: ' + err);
              } else {
                updateStatus('ok', file);
              }
              callback();
            });
          } else {
            updateStatus('ok', file);
            callback();
          }
        } catch(err) {
          updateStatus(
            'error',
            file,
            'Transformation error ('+ err.message.replace(/\n/g, ' ') + ')\n' + trimStackTrace(err.stack)
          );
          callback();
        }
      });
    },
    function(err) {
      if (err) {
        updateStatus('error', '', 'This should never be shown!');
      }
      free();
    }
  );
}
