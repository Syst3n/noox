"""Disposable-test adapter; never shipped in the VPS bundle."""
import importlib.util
import json
import os
from pathlib import Path
import sys
spec = importlib.util.spec_from_file_location('snapshot_store', Path(__file__).resolve().parents[2] / 'snapshot-store.py')
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)
try:
    mode, source = sys.argv[1:3]
    if mode == '--plan':
        fd = store.directory_fd(source)
        try:
            result = store.summary(store.scan_fd(fd))
        finally:
            os.close(fd)
    elif mode == '--create':
        result = store.create_snapshot(source, sys.argv[3], sys.argv[4], os.getuid())
    else:
        result = store.verify_source(source, sys.argv[3], os.getuid())
    print(json.dumps(result))
except Exception as error:
    print(str(error) if isinstance(error, store.Rejected) else 'SNAPSHOT_FIXTURE_FAILED', file=sys.stderr)
    sys.exit(1)
