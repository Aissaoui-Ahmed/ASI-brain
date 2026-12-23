const Module = require('module');
const original = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'vscode') return require('./vscode-stub.cjs');
  return original.call(this, request, parent, isMain);
};
