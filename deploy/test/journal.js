'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { request } = require('./executor');
function validate(tx) {
  const req = request(tx?.sha, tx?.digest);
  const fields = ['sha','digest','image','id','previous','phase','candidate'];
  if (Object.keys(tx).some(k=>!fields.includes(k)) || tx.image !== req.image ||
      !/^[a-f0-9]{32}$/.test(tx.id) || !/^[a-f0-9]{64}$/.test(tx.previous) ||
      !['prepared','replaced','created','committed'].includes(tx.phase) ||
      (tx.candidate !== undefined && (!/^[a-f0-9]{64}$/.test(tx.candidate) || tx.candidate === tx.previous)) ||
      (['created','committed'].includes(tx.phase) && !tx.candidate)) throw Error('INVALID_JOURNAL');
  return tx;
}
// Directory is provisioned separately; never mkdir/chown an arbitrary caller path.
function journal(directory, uid = 0) {
  directory = path.resolve(directory);
  function checkDir() {
    const s = fs.lstatSync(directory);
    if (!s.isDirectory() || s.uid !== uid || (s.mode & 0o077) || fs.realpathSync(directory) !== directory) throw Error('UNSAFE_JOURNAL_DIRECTORY');
  }
  function syncDir() {
    const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  function read() {
    checkDir(); let fd;
    try { fd=fs.openSync(path.join(directory,'transaction.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
    catch(e) { if(e.code==='ENOENT') return null; throw Error('UNSAFE_JOURNAL_FILE'); }
    try {
      const s=fs.fstatSync(fd);
      if(!s.isFile() || s.uid!==uid || (s.mode & 0o077) || s.nlink!==1 || s.size>4096) throw Error('UNSAFE_JOURNAL_FILE');
      return validate(JSON.parse(fs.readFileSync(fd,'utf8')));
    } finally { fs.closeSync(fd); }
  }
  return {
    load: read,
    save(tx) {
      checkDir();validate(tx);read();
      const tmp=path.join(directory,'.transaction-'+randomBytes(16).toString('hex'));
      const fd=fs.openSync(tmp,fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,0o600);
      try {
        fs.writeFileSync(fd,JSON.stringify(tx));fs.fsyncSync(fd);
      } finally {fs.closeSync(fd);}
      fs.renameSync(tmp,path.join(directory,'transaction.json'));syncDir();
    },
    clear() {
      checkDir();if(read()===null)return;
      fs.unlinkSync(path.join(directory,'transaction.json'));syncDir();
    }
  };
}
module.exports={journal,validate};
