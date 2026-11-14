"""Private TEST copy/restore proof. Never restores over the live source."""
import base64
import hashlib
import json
import os
import re
import stat
import sys

DATA = '/opt/noox-v2-test/data'
STORE = '/opt/noox-test-deploy/data-snapshots'
MAX_BYTES = 1024 * 1024 * 1024
MAX_ENTRIES = 10000

class Rejected(Exception):
    pass

def require(ok, code):
    if not ok:
        raise Rejected(code)

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')

def directory_fd(name):
    return os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)

def protected_directory(name, owner, mode=0o700):
    require(os.path.realpath(name) == name, 'SNAPSHOT_UNSAFE_DIRECTORY')
    fd = directory_fd(name)
    s = os.fstat(fd)
    if s.st_uid != owner or stat.S_IMODE(s.st_mode) != mode:
        os.close(fd)
        raise Rejected('SNAPSHOT_UNSAFE_DIRECTORY')
    return fd

def fence(s):
    return {key: str(value) for key, value in {
        'dev': s.st_dev, 'ino': s.st_ino, 'nlink': s.st_nlink, 'mode': s.st_mode,
        'uid': s.st_uid, 'gid': s.st_gid, 'size': s.st_size,
        'mtimeNs': s.st_mtime_ns, 'ctimeNs': s.st_ctime_ns}.items()}

def attributes(fd):
    result = {}
    for name in sorted(os.listxattr(fd)):
        require(name.startswith('user.') or name in ('system.posix_acl_access', 'system.posix_acl_default'), 'SNAPSHOT_UNSUPPORTED_XATTR')
        value = os.getxattr(fd, name)
        require(len(value) <= 65536, 'SNAPSHOT_XATTR_TOO_LARGE')
        result[name] = base64.b64encode(value).decode('ascii')
    return result

def metadata(fd, relative, kind):
    s = os.fstat(fd)
    require(not (stat.S_IMODE(s.st_mode) & 0o7000), 'SNAPSHOT_SPECIAL_MODE_REJECTED')
    return {'path': relative, 'kind': kind, 'uid': s.st_uid, 'gid': s.st_gid,
            'mode': stat.S_IMODE(s.st_mode), 'mtimeNs': str(s.st_mtime_ns), 'xattrs': attributes(fd)}

def names(fd):
    result = sorted(os.listdir(fd))
    for name in result:
        require(name not in ('.', '..') and '/' not in name and not any(ord(c) < 32 for c in name), 'SNAPSHOT_NAME_REJECTED')
        try:
            name.encode('utf-8', errors='strict')
        except UnicodeError:
            raise Rejected('SNAPSHOT_NAME_REJECTED') from None
    return result

def child_fd(parent, name):
    before = os.stat(name, dir_fd=parent, follow_symlinks=False)
    is_dir = stat.S_ISDIR(before.st_mode)
    require(is_dir or stat.S_ISREG(before.st_mode), 'SNAPSHOT_SPECIAL_ENTRY_REJECTED')
    require(is_dir or before.st_nlink == 1, 'SNAPSHOT_HARDLINK_REJECTED')
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    if is_dir:
        flags |= os.O_DIRECTORY
    fd = os.open(name, flags, dir_fd=parent)
    after = os.fstat(fd)
    if fence(before) != fence(after):
        os.close(fd)
        raise Rejected('SNAPSHOT_SOURCE_CHANGED')
    return fd, is_dir

def scan_fd(root):
    entries, fences = [], []
    total = 0
    metadata_bytes = 0
    def walk(fd, relative, is_dir):
        nonlocal total, metadata_bytes
        before = os.fstat(fd)
        require(len(entries) < MAX_ENTRIES, 'SNAPSHOT_TOO_MANY_ENTRIES')
        require(is_dir or before.st_nlink == 1, 'SNAPSHOT_HARDLINK_REJECTED')
        entry = metadata(fd, relative, 'directory' if is_dir else 'file')
        entries.append(entry)
        fences.append({'path': relative, 'stat': fence(before)})
        metadata_bytes += len(canonical(entry)) + len(canonical(fences[-1])) + 160
        require(metadata_bytes <= 4 * 1024 * 1024, 'SNAPSHOT_METADATA_LIMIT_EXCEEDED')
        if is_dir:
            for name in names(fd):
                child, kind = child_fd(fd, name)
                try:
                    walk(child, name if not relative else relative + '/' + name, kind)
                finally:
                    os.close(child)
        else:
            total += before.st_size
            require(total <= MAX_BYTES, 'SNAPSHOT_DATA_LIMIT_EXCEEDED')
            os.lseek(fd, 0, os.SEEK_SET)
            digest, read = hashlib.sha256(), 0
            while True:
                block = os.read(fd, 1024 * 1024)
                if not block:
                    break
                read += len(block)
                require(read <= before.st_size, 'SNAPSHOT_SOURCE_CHANGED')
                digest.update(block)
            require(read == before.st_size, 'SNAPSHOT_SOURCE_CHANGED')
            entry.update(size=read, sha256=digest.hexdigest())
        require(fence(os.fstat(fd)) == fence(before), 'SNAPSHOT_SOURCE_CHANGED')
    walk(root, '', True)
    return {'version': 1, 'purpose': 'noox-test-data-tree-v1', 'entries': entries, 'sourceFence': fences}

def summary(manifest):
    return {'files': sum(e['kind'] == 'file' for e in manifest['entries']),
            'directories': sum(e['kind'] == 'directory' for e in manifest['entries']),
            'bytes': sum(e.get('size', 0) for e in manifest['entries']),
            'manifestHash': hashlib.sha256(canonical(manifest)).hexdigest()}

def apply_metadata(fd, entry):
    os.fchown(fd, entry['uid'], entry['gid'])
    os.fchmod(fd, entry['mode'])
    for key, value in entry['xattrs'].items():
        os.setxattr(fd, key, base64.b64decode(value, validate=True))
    stamp = int(entry['mtimeNs'])
    os.utime(fd, ns=(stamp, stamp))
    os.fsync(fd)

def clone_fd(source, destination, manifest):
    expected = {e['path']: e for e in manifest['entries']}
    source_fence = {e['path']: e['stat'] for e in manifest['sourceFence']}
    def clone(src, dst, relative):
        require(fence(os.fstat(src)) == source_fence[relative], 'SNAPSHOT_SOURCE_CHANGED')
        entry = expected[relative]
        if entry['kind'] == 'directory':
            for name in names(src):
                rel = name if not relative else relative + '/' + name
                require(rel in expected, 'SNAPSHOT_SOURCE_CHANGED')
                child, is_dir = child_fd(src, name)
                try:
                    require(is_dir == (expected[rel]['kind'] == 'directory'), 'SNAPSHOT_SOURCE_CHANGED')
                    if is_dir:
                        os.mkdir(name, mode=0o700, dir_fd=dst)
                        out = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=dst)
                    else:
                        out = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dst)
                    try:
                        clone(child, out, rel)
                    finally:
                        os.close(out)
                finally:
                    os.close(child)
        else:
            os.lseek(src, 0, os.SEEK_SET)
            copied, digest = 0, hashlib.sha256()
            while True:
                block = os.read(src, 1024 * 1024)
                if not block:
                    break
                copied += len(block)
                require(copied <= entry['size'], 'SNAPSHOT_SOURCE_CHANGED')
                digest.update(block)
                offset = 0
                while offset < len(block):
                    count = os.write(dst, block[offset:])
                    require(count > 0, 'SNAPSHOT_WRITE_FAILED')
                    offset += count
            require(copied == entry['size'] and digest.hexdigest() == entry['sha256'], 'SNAPSHOT_SOURCE_CHANGED')
        require(fence(os.fstat(src)) == source_fence[relative], 'SNAPSHOT_SOURCE_CHANGED')
        apply_metadata(dst, entry)
    clone(source, destination, '')

def private_json(file, value):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        os.fchmod(fd, 0o600)
        data = canonical(value)
        offset = 0
        while offset < len(data):
            offset += os.write(fd, data[offset:])
        os.fsync(fd)
    finally:
        os.close(fd)

def load_manifest(target, owner):
    fd = os.open(os.path.join(target, 'manifest.json'), os.O_RDONLY | os.O_NOFOLLOW)
    try:
        s = os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid == owner and s.st_nlink == 1 and stat.S_IMODE(s.st_mode) == 0o600 and s.st_size <= 8 * 1024 * 1024, 'SNAPSHOT_MANIFEST_REJECTED')
        data = os.read(fd, 8 * 1024 * 1024 + 1)
        m = json.loads(data)
        require(canonical(m) == data and m['version'] == 1 and m['purpose'] == 'noox-test-data-tree-v1', 'SNAPSHOT_MANIFEST_REJECTED')
        return m
    finally:
        os.close(fd)

def create_snapshot(source, target, expected_hash, owner, checkpoint=lambda stage: None):
    root = protected_directory(target, owner)
    src = directory_fd(source)
    backup = restored = None
    try:
        require(set(names(root)) <= {'receipt.json'}, 'SNAPSHOT_DESTINATION_NOT_EMPTY')
        manifest = scan_fd(src)
        require(summary(manifest)['manifestHash'] == expected_hash, 'SNAPSHOT_SOURCE_CHANGED')
        checkpoint('source-scanned')
        os.mkdir('snapshot', 0o700, dir_fd=root)
        backup = os.open('snapshot', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root)
        clone_fd(src, backup, manifest)
        checkpoint('copied')
        require(scan_fd(src) == manifest, 'SNAPSHOT_SOURCE_CHANGED')
        copied = scan_fd(backup)
        require(copied['entries'] == manifest['entries'], 'SNAPSHOT_COPY_MISMATCH')
        os.mkdir('restore-check', 0o700, dir_fd=root)
        restored = os.open('restore-check', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root)
        clone_fd(backup, restored, copied)
        checkpoint('restored')
        require(scan_fd(restored)['entries'] == manifest['entries'], 'SNAPSHOT_RESTORE_MISMATCH')
        require(scan_fd(src) == manifest, 'SNAPSHOT_SOURCE_CHANGED')
        private_json(os.path.join(target, 'manifest.json'), manifest)
        os.fsync(root)
        return {**summary(manifest), 'sourceStable': True, 'restoreVerified': True}
    finally:
        for fd in (restored, backup, src, root):
            if fd is not None:
                os.close(fd)

def verify_source(source, target, owner):
    root = protected_directory(target, owner)
    src = directory_fd(source)
    try:
        manifest = load_manifest(target, owner)
        require(scan_fd(src) == manifest, 'SNAPSHOT_SOURCE_CHANGED')
        for name in ('snapshot', 'restore-check'):
            fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root)
            try:
                require(scan_fd(fd)['entries'] == manifest['entries'], 'SNAPSHOT_RESTORE_MISMATCH')
            finally:
                os.close(fd)
        return {**summary(manifest), 'sourceStable': True, 'restoreVerified': True}
    finally:
        os.close(src)
        os.close(root)

def main():
    require(os.geteuid() == 0, 'SNAPSHOT_ROOT_REQUIRED')
    args = sys.argv[1:]
    require(args and args[0] in ('--plan', '--create', '--verify-source'), 'SNAPSHOT_ARGUMENTS_REJECTED')
    require(os.path.realpath(DATA) == DATA, 'SNAPSHOT_UNSAFE_SOURCE')
    s = os.lstat(DATA)
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == 1000 and s.st_gid == 1000 and stat.S_IMODE(s.st_mode) == 0o700, 'SNAPSHOT_UNSAFE_SOURCE')
    if args == ['--plan']:
        fd = directory_fd(DATA)
        try:
            return summary(scan_fd(fd))
        finally:
            os.close(fd)
    require((args[0] == '--create' and len(args) == 3 and re.fullmatch('[a-f0-9]{64}', args[2])) or (args[0] == '--verify-source' and len(args) == 2), 'SNAPSHOT_ARGUMENTS_REJECTED')
    target = args[1]
    require(re.fullmatch(re.escape(STORE) + '/[a-f0-9]{32}', target) is not None, 'SNAPSHOT_DESTINATION_REJECTED')
    fd = protected_directory(STORE, 0)
    os.close(fd)
    return create_snapshot(DATA, target, args[2], 0) if args[0] == '--create' else verify_source(DATA, target, 0)

if __name__ == '__main__':
    try:
        os.umask(0o077)
        print(json.dumps(main(), separators=(',', ':')))
    except Exception as error:
        code = str(error) if isinstance(error, Rejected) and re.fullmatch('SNAPSHOT_[A-Z_]+', str(error)) else 'SNAPSHOT_STORE_FAILED'
        print(code, file=sys.stderr)
        sys.exit(1)
