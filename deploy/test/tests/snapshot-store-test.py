import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
spec = importlib.util.spec_from_file_location('snapshot_store', Path(__file__).resolve().parents[1] / 'snapshot-store.py')
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)
class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.source, self.target = self.root / 'source', self.root / 'target'
        self.source.mkdir(mode=0o700)
        self.target.mkdir(mode=0o700)
        self.file = self.source / 'state.json'
        self.file.write_bytes(b'{"desired":false,"secret":"DISPOSABLE_VALUE"}')
        self.file.chmod(0o600)
        os.utime(self.file, ns=(1700000000123456789, 1700000000123456789))
    def tearDown(self):
        self.tmp.cleanup()
    def scan(self, directory=None):
        fd = store.directory_fd(str(directory or self.source))
        try:
            return store.scan_fd(fd)
        finally:
            os.close(fd)
    def create(self, checkpoint=lambda stage: None):
        before = self.scan()
        return store.create_snapshot(str(self.source), str(self.target), store.summary(before)['manifestHash'], os.getuid(), checkpoint)
    def test_exact_tree_bytes_permissions_nanoseconds_and_xattrs(self):
        child = self.source / 'mídia'
        child.mkdir(mode=0o700)
        (child / 'sample.bin').write_bytes(b'\0\1\2' * 1000)
        os.setxattr(self.file, 'user.noox.fixture', b'\0DISPOSABLE_METADATA')
        before = self.scan()
        result = self.create()
        self.assertTrue(result['restoreVerified'])
        self.assertEqual(self.scan(), before)
        self.assertEqual(self.scan(self.target / 'snapshot')['entries'], before['entries'])
        self.assertEqual(self.scan(self.target / 'restore-check')['entries'], before['entries'])
        self.assertEqual((self.target / 'manifest.json').stat().st_mode & 0o777, 0o600)
        self.assertTrue(store.verify_source(str(self.source), str(self.target), os.getuid())['sourceStable'])
    def test_symlinks_are_refused_without_following_foreign_files(self):
        outside = self.root / 'outside'
        outside.write_text('DO_NOT_COPY')
        (self.source / 'link').symlink_to(outside)
        with self.assertRaisesRegex(store.Rejected, 'SPECIAL_ENTRY_REJECTED'):
            self.create()
        self.assertFalse((self.target / 'manifest.json').exists())
    def test_hardlinks_are_refused(self):
        os.link(self.file, self.root / 'second-link')
        with self.assertRaisesRegex(store.Rejected, 'HARDLINK_REJECTED'):
            self.create()
    def test_fifo_and_special_modes_are_refused(self):
        fifo = self.source / 'fifo'
        os.mkfifo(fifo)
        with self.assertRaisesRegex(store.Rejected, 'SPECIAL_ENTRY_REJECTED'):
            self.create()
        fifo.unlink()
        self.file.chmod(0o4600)
        with self.assertRaisesRegex(store.Rejected, 'SPECIAL_MODE_REJECTED'):
            self.create()
    def test_change_and_revert_content_or_timestamp_is_detected(self):
        original = self.file.read_bytes()
        original_stat = self.file.stat()
        def change(stage):
            if stage == 'source-scanned':
                self.file.write_bytes(b'CHANGED')
                self.file.write_bytes(original)
                os.utime(self.file, ns=(original_stat.st_atime_ns, original_stat.st_mtime_ns))
        with self.assertRaisesRegex(store.Rejected, 'SOURCE_CHANGED'):
            self.create(change)
        self.assertFalse((self.target / 'manifest.json').exists())
    def test_open_directory_descriptor_stays_bound_after_symlink_swap(self):
        child, outside = self.source / 'child', self.root / 'outside'
        child.mkdir()
        outside.mkdir()
        (child / 'value').write_text('ORIGINAL')
        (outside / 'value').write_text('FOREIGN')
        fd = store.directory_fd(str(child))
        try:
            child.rename(self.root / 'moved')
            child.symlink_to(outside)
            leaf, is_dir = store.child_fd(fd, 'value')
            try:
                self.assertFalse(is_dir)
                self.assertEqual(os.read(leaf, 100), b'ORIGINAL')
            finally:
                os.close(leaf)
        finally:
            os.close(fd)
    def test_corrupt_restore_is_refused_and_source_preserved(self):
        before = self.file.read_bytes()
        self.create()
        (self.target / 'restore-check/state.json').write_text('CORRUPT')
        with self.assertRaisesRegex(store.Rejected, 'RESTORE_MISMATCH'):
            store.verify_source(str(self.source), str(self.target), os.getuid())
        self.assertEqual(self.file.read_bytes(), before)
    def test_foreign_destination_is_preserved(self):
        unknown = self.target / 'unknown'
        unknown.write_text('PRESERVE')
        with self.assertRaisesRegex(store.Rejected, 'DESTINATION_NOT_EMPTY'):
            self.create()
        self.assertEqual(unknown.read_text(), 'PRESERVE')
    def test_data_limit_is_checked_before_hashing_large_sparse_file(self):
        with (self.source / 'too-large').open('wb') as file:
            file.truncate(store.MAX_BYTES + 1)
        with self.assertRaisesRegex(store.Rejected, 'DATA_LIMIT_EXCEEDED'):
            self.create()
if __name__ == '__main__':
    unittest.main()
