'use strict';
// Transaction core. IO is an explicit adapter; no shell or Docker access here.
// Adapter modules are versioned but remain disconnected from the disabled CLI.
const REPOSITORY = 'ghcr.io/syst3n/noox-test';
const ACTIVE = 'noox-v2-preview';
const ROLLBACK = 'noox-v2-preview-rollback';
const ORIGINAL = 'noox-v2-preview-backup';
class DeployError extends Error { constructor(code) { super(code); this.code = code; } }
const fail = code => { throw new DeployError(code); };
function request(sha, digest) {
  if (!/^[a-f0-9]{40}$/.test(sha)) fail('INVALID_COMMIT');
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) fail('INVALID_DIGEST');
  return { sha, digest, image: `${REPOSITORY}@${digest}` };
}
function owned(c) {
  if (!c || !/^[a-f0-9]{64}$/.test(c.id) || (c.name === ORIGINAL || !/^noox-v2-preview(?:-rollback|-archive-[a-f0-9]{32}|-failed-[a-f0-9]{32})?$/.test(c.name)) ||
      c.labels?.['tech.livesysten.noox.environment'] !== 'test' ||
      c.labels?.['tech.livesysten.noox.managed-by'] !== 'executor-v1' ||
      c.data !== '/opt/noox-v2-test/data' || c.port !== '127.0.0.1:3001:3000' ||
      c.control !== '/opt/noox-test-deploy/control:ro' ||
      c.user !== '1000:1000' || c.privileged !== false || c.extraMounts !== false || c.hostNetwork !== false)
    fail('IDENTITY_MISMATCH');
  return c;
}
function idle(s) {
  if (s?.deployGuardVersion !== 1 || s.running !== false || s.desired !== false ||
      s.uploading !== false || s.ffmpeg !== false) fail('TEST_BUSY_OR_UNVERIFIED');
}
function healthy(s) {
  idle(s);
  if (s.unauthenticated !== 401 || s.authenticated !== 200 || s.oom !== false ||
      s.runningContainer !== true || s.draining !== true || s.drainReady !== true ||
      !['loop', 'finish'].includes(s.playbackMode) || s.persistence !== true)
    fail('HEALTH_CHECK_FAILED');
}
// Retention is advisory. Deletion stays disabled until real restore drills pass.
function retention(backups) {
  for (const c of backups) {
    owned(c);
    if (!/^noox-v2-preview-archive-[a-f0-9]{32}$/.test(c.name) || c.running !== false ||
        !Number.isSafeInteger(c.createdAt)) fail('UNSAFE_BACKUP');
  }
  return [...backups].sort((a,b) => b.createdAt-a.createdAt || a.id.localeCompare(b.id)).slice(2).map(c=>c.id);
}
async function recover(io) {
  const tx = await io.load();
  if (!tx) return;
  // Validate persisted state before any mutation, even if root-owned in production.
  request(tx.sha, tx.digest);
  if (!/^[a-f0-9]{32}$/.test(tx.id) || !/^[a-f0-9]{64}$/.test(tx.previous) ||
      !['prepared', 'replaced', 'created', 'committed'].includes(tx.phase)) fail('INVALID_JOURNAL');
  await io.drain(true);
  const old = owned(await io.inspect(tx.previous));
  if (![ACTIVE, ROLLBACK].includes(old.name)) fail('RECOVERY_NAME_CONFLICT');
  const active = await io.find(ACTIVE);
  if (tx.phase === 'committed') {
    if (!active || active.id !== tx.candidate) fail('COMMIT_IDENTITY_MISMATCH');
    owned(active);
    if (active.id === old.id || active.image !== `${REPOSITORY}@${tx.digest}` ||
        active.labels['tech.livesysten.noox.transaction'] !== tx.id) fail('COMMIT_IDENTITY_MISMATCH');
    healthy(await io.health(active.id));
    await io.drain(false);
    await io.clear();
    return;
  }
  // Reconcile a create that succeeded before its ID reached the journal.
  const candidate = await io.findTransaction(tx.id);
  if (candidate) {
    owned(candidate);
    if (candidate.id === old.id || candidate.labels['tech.livesysten.noox.transaction'] !== tx.id ||
        candidate.image !== `${REPOSITORY}@${tx.digest}` ||
        ![ACTIVE, `noox-v2-preview-failed-${tx.id}`].includes(candidate.name))
      fail('RECOVERY_CANDIDATE_MISMATCH');
    if (candidate.name === ACTIVE) {
      await io.stop(candidate.id);
      // Preserve failed candidate for diagnosis; never remove containers here.
      await io.rename(candidate.id, `noox-v2-preview-failed-${tx.id}`);
    } else if (candidate.running !== false) fail('FAILED_CANDIDATE_RUNNING');
  } else if (active && active.id !== old.id) fail('RECOVERY_NAME_CONFLICT');
  if (old.name !== ACTIVE) await io.rename(old.id, ACTIVE);
  await io.start(old.id);
  healthy(await io.health(old.id));
  await io.drain(false);
  await io.clear();
}
async function deploy(io, sha, digest) {
  const req = request(sha, digest);
  // Adapter lock must cover recovery AND the entire transaction, released on process death.
  return io.lock(async () => {
    await io.verifyProvenance(req); // fail closed: trusted CI attestation + branch HEAD
    await recover(io); // only an authenticated request may trigger reconciliation
    const old = owned(await io.find(ACTIVE));
    idle(await io.status(old.id)); // before download
    await io.pull(req.image);
    await io.verifyImage(req); // local digest, platform and OCI revision
    await io.drain(true); // host-owned, persistent, read-only in both containers
    let tx;
    try {
      const s = await io.status(old.id);
      idle(s);
      if (s.draining !== true || s.drainReady !== true) fail('DRAIN_NOT_ACKNOWLEDGED');
      // Existing rollback is only archived, never deleted; original is never addressed.
      const backup = await io.find(ROLLBACK);
      if (backup) {
        owned(backup);
        if (backup.running !== false) fail('ROLLBACK_RUNNING');
        const archive = `noox-v2-preview-archive-${io.randomId()}`;
        if (await io.find(archive)) fail('BACKUP_NAME_CONFLICT');
        await io.rename(backup.id, archive);
      }
      tx = { ...req, id: io.randomId(), previous: old.id, phase: 'prepared' };
      await io.save(tx); // atomic replace + fsync file AND parent before first stop
      await io.stop(old.id);
      await io.rename(old.id, ROLLBACK);
      tx.phase = 'replaced'; await io.save(tx);
      tx.candidate = await io.create({ ...req, transaction: tx.id, name: ACTIVE });
      owned(await io.inspect(tx.candidate));
      tx.phase = 'created'; await io.save(tx);
      await io.start(tx.candidate);
      healthy(await io.health(tx.candidate));
      tx.phase = 'committed'; await io.save(tx);
      await io.drain(false);
      await io.clear();
      return { commit: sha, digest, container: tx.candidate, result: 'success' };
    } catch (error) {
      if (tx) {
        try { if (await io.load()) await recover(io); else await io.drain(false); }
        catch { fail('ROLLBACK_FAILED_LOCK_RETAINED'); }
      } else await io.drain(false);
      throw error;
    }
  });
}
module.exports = { request, owned, idle, healthy, retention, recover, deploy, DeployError };
if (require.main === module) {
  // No argument, environment variable or SSH command can enable deployment.
  process.stderr.write('NOOX_TEST_V2_EM_PREPARACAO: live adapter not approved\n');
  process.exitCode = 1;
}
