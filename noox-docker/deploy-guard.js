'use strict';
const fs = require('node:fs');
// A host-owned read-only bind mount makes the lock survive process restarts.
module.exports = function createGuard(marker = process.env.NOOX_DEPLOY_MARKER) {
  let starting = false;
  function blocked() {
    if (!marker) return false; // MAIN behavior is unchanged unless explicitly configured.
    try { fs.statSync(marker); return true; }
    catch (e) { return e.code !== 'ENOENT'; } // fail closed on permission/I/O errors
  }
  return {
    blocked,
    get starting() { return starting; },
    begin() { if (starting || blocked()) return false; starting = true; return true; },
    end() { starting = false; },
    ready({ desired, child, uploading }) {
      return !!marker && blocked() && !starting && !desired && !child && !uploading;
    }
  };
};
