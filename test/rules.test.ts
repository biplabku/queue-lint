import test from 'node:test';
import assert from 'node:assert';
import { lintText, buildContext } from '../src/rules';
const ids = (p: string, t: string) => lintText(p, t).map(f => f.rule);

const lr = (rs: string, deps = 'apalis-redis = "1"') => lintText('a.rs', rs, [], buildContext([
  { path: 'Cargo.toml', rel: 'Cargo.toml', text: '[dependencies]\n' + deps }, { path: 'a.rs', rel: 'a.rs', text: rs }], true)).map(f => f.rule);
test('QL001 positive: always true, no cap', () => assert.deepStrictEqual(lr('Monitor::new().should_restart(|_, _| true)'), ['QL001']));
test('QL001 TP/FN riven-rs: multi-line closure ending in true, no apalis_redis import', () =>
  assert.deepStrictEqual(lr('m.should_restart(|ctx, error| {\n tracing::error!(worker=%ctx.name(), %error, "x");\n true\n })'), ['QL001']));
test('QL001 negative: no apalis-redis dep', () => assert.deepStrictEqual(lr('foo.should_restart(|_| true)', 'tokio = "1"'), []));
test('QL001 negative: commented', () => assert.deepStrictEqual(lr('// .should_restart(|_, _| true)'), []));
test('QL001 negative Fullstack: bounded by attempt <= 5', () =>
  assert.deepStrictEqual(lr('m.should_restart(|_, err, attempt| {\n warn!(?err);\n attempt <= 5\n })'), []));
test('QL001 negative: closure with sleep', () => assert.deepStrictEqual(lr('m.should_restart(|_, _| { std::thread::sleep(d); true })'), []));
test('QL001 negative guardrail: callee fn always returns false', () =>
  assert.deepStrictEqual(lr('m.should_restart(move |w, e| guard.worker_failed(w.name(), e))\nfn worker_failed(&self, n: &str, e: &E) -> bool {\n self.set(n);\n false\n}'), []));
test('QL001 positive: callee fn returns true', () =>
  assert.deepStrictEqual(lr('m.should_restart(move |w, e| guard.worker_failed(w.name(), e))\nfn worker_failed(&self, n: &str, e: &E) -> bool {\n true\n}'), ['QL001']));
test('QL001 negative: unresolved callee', () => assert.deepStrictEqual(lr('m.should_restart(handler)'), []));

const cg = (deps: string, rs = '', rel = 'Cargo.toml', rrel = 'src/main.rs', inc = false) => {
  const files = [{ path: rel, rel, text: '[dependencies]\n' + deps }, { path: rrel, rel: rrel, text: rs }];
  const c = buildContext(files, inc);
  return lintText(rel, files[0].text, [], c).map(f => f.rule);
};
test('QL002 positive', () => assert.deepStrictEqual(cg('apalis-postgres = "1.2"'), ['QL002']));
test('QL002 negative: not a dep', () => assert.deepStrictEqual(cg('apalis-redis = "1"\n# apalis-postgres = "1"'), []));
test('QL002 negative indelible: window set elsewhere', () =>
  assert.deepStrictEqual(cg('apalis-postgres = "1"', 'let c = Config::default().set_reenqueue_orphaned_after(d).set_keep_alive(k);'), []));
test('QL002 negative: heartbeat_interval set', () => assert.deepStrictEqual(cg('apalis-postgres = "1"', 'c.heartbeat_interval(x)'), []));
test('QL002 negative forklaunch: fixtures dir skipped', () => assert.deepStrictEqual(cg('apalis-postgres = "1"', '', 'tests/fixtures/x/Cargo.toml'), []));
test('QL002 --include-tests overrides', () => assert.deepStrictEqual(cg('apalis-postgres = "1"', '', 'examples/a/Cargo.toml', 'src/m.rs', true), ['QL002']));
test('QL002 one hit per project', () => {
  const fs2 = ['Cargo.toml', 'crates/a/Cargo.toml', 'crates/b/Cargo.toml'].map(p => ({ path: p, rel: p, text: 'apalis-postgres = "1"' }));
  const c = buildContext(fs2);
  assert.deepStrictEqual(fs2.map(f => lintText(f.path, f.text, [], c).length), [1, 0, 0]);
});
test('QL002 not on .rs', () => assert.deepStrictEqual(ids('a.rs', 'apalis-postgres = 1'), []));

test('QL003 positive dict', () => assert.deepStrictEqual(ids('c.py', 'from celery import Celery\nbroker_transport_options={"visibility_timeout": 2}'), ['QL003']));
test('QL003 positive kwarg', () => assert.deepStrictEqual(ids('c.py', 'import celery\nconf.visibility_timeout = 10'), ['QL003']));
test('QL003 negative: 3600', () => assert.deepStrictEqual(ids('c.py', 'import celery\nx={"visibility_timeout": 3600}'), []));
test('QL003 negative: expression', () => assert.deepStrictEqual(ids('c.py', 'import celery\nx={"visibility_timeout": 60*60}'), []));
test('QL003 negative: spaced expression (12 * 3600)', () => assert.deepStrictEqual(ids('c.py', 'import celery\nx = {"visibility_timeout": 12 * 3600}'), []));
test('QL003 positive: trailing comment', () => assert.deepStrictEqual(ids('c.py', 'import celery\nconf.visibility_timeout = 10  # short'), ['QL003']));
test('QL003 negative: not celery file', () => assert.deepStrictEqual(ids('c.py', 'visibility_timeout = 2'), []));

const rel = 'from celery import Celery\nbroker="redis://x"\napp.conf.update(task_acks_late=True, task_reject_on_worker_lost=True)';
test('QL004 positive', () => assert.deepStrictEqual(ids('c.py', rel), ['QL004']));
test('QL004 negative: only acks_late (QL008 fires instead)', () => assert.deepStrictEqual(ids('c.py', rel.replace(', task_reject_on_worker_lost=True', '')), ['QL008']));
test('QL004 negative: not redis', () => assert.deepStrictEqual(ids('c.py', rel.replace('redis://', 'amqp://')), []));

test('disable list', () => assert.deepStrictEqual(lintText('Cargo.toml', 'apalis-postgres = "1"', ['QL002']), []));
test('QL003 project constant resolved', () => {
  const f = [{ path: 'a.py', rel: 'a.py', text: 'import celery\nVT = 5\nx={"visibility_timeout": VT}' }];
  assert.deepStrictEqual(lintText('a.py', f[0].text, [], buildContext(f)).map(x => x.rule), ['QL003']);
});
test('QL003 cross-file constant + env unresolved', () => {
  const f = [{ path: 'a.py', rel: 'a.py', text: 'import celery\nx={"visibility_timeout": VT}\ny={"visibility_timeout": env.int("X", 5)}' }, { path: 's.py', rel: 's.py', text: 'VT = 2 * 3' }];
  const c = buildContext(f);
  assert.deepStrictEqual(lintText('a.py', f[0].text, [], c).map(x => x.rule), ['QL003']);
  assert.strictEqual(c.unresolved.length, 1);
});
test('unknown extension', () => assert.deepStrictEqual(ids('a.txt', 'apalis-postgres = 1'), []));

// QL005
test('QL005 positive requirements', () => assert.deepStrictEqual(ids('requirements.txt', 'celery==5.5.0\nkombu==5.7.0\n'), ['QL005']));
test('QL005 positive extras + requirements-dev', () => assert.deepStrictEqual(ids('requirements-dev.txt', 'kombu[redis]==5.7.0'), ['QL005']));
test('QL005 positive pyproject', () => assert.deepStrictEqual(ids('pyproject.toml', 'dependencies = [\n  "kombu==5.7.0",\n]'), ['QL005']));
test('QL005 positive poetry.lock / uv.lock', () => {
  assert.deepStrictEqual(ids('poetry.lock', '[[package]]\nname = "kombu"\nversion = "5.7.0"\n'), ['QL005']);
  assert.deepStrictEqual(ids('uv.lock', '[[package]]\nname = "kombu"\nversion = "5.7.0"\n'), ['QL005']);
});
test('QL005 positive Pipfile.lock', () => assert.deepStrictEqual(ids('Pipfile.lock', '{"default": {"kombu": {"hashes": ["a"], "version": "==5.7.0"}}}'), ['QL005']));
test('QL005 negative: other versions, ranges, comment', () => {
  assert.deepStrictEqual(ids('requirements.txt', 'kombu==5.6.2\nkombu<5.7.0\nkombu>=5.7.0\n# kombu==5.7.0\nkombu==5.7.01'), []);
  assert.deepStrictEqual(ids('poetry.lock', '[[package]]\nname = "kombu"\nversion = "5.6.2"\n'), []);
  assert.deepStrictEqual(ids('poetry.lock', '[[package]]\nname = "other"\nversion = "5.7.0"\n'), []);
});

// QL006
const pj = (v: string) => `{"dependencies": {"agenda": "${v}"}}`;
test('QL006 positive package.json', () => { assert.deepStrictEqual(ids('package.json', pj('6.2.8')), ['QL006']); assert.deepStrictEqual(ids('package.json', pj('^5.0.0')), ['QL006']); });
test('QL006 positive package-lock v3 and v1', () => {
  assert.deepStrictEqual(ids('package-lock.json', '{"packages": {"node_modules/agenda": {"version": "6.0.0"}}}'), ['QL006']);
  assert.deepStrictEqual(ids('package-lock.json', '{"dependencies": {"agenda": {"version": "6.2.8"}}}'), ['QL006']);
});
test('QL006 negative: newer, open range, other package', () => {
  assert.deepStrictEqual(ids('package.json', pj('6.2.9')), []);
  assert.deepStrictEqual(ids('package.json', pj('>=6.0.0')), []);
  assert.deepStrictEqual(ids('package.json', '{"dependencies": {"@hokify/agenda": "6.0.0"}}'), []);
  assert.deepStrictEqual(ids('package-lock.json', '{"packages": {"node_modules/agenda": {"version": "7.0.0"}}}'), []);
});

// QL007
test('QL007 positive', () => assert.deepStrictEqual(ids('t.py', 'from rq import Queue\nq.enqueue(work, 1)\nq.enqueue_call(work)'), ['QL007', 'QL007']));
test('QL007 negative: retry set (also multi-line), no rq import', () => {
  assert.deepStrictEqual(ids('t.py', 'from rq import Queue, Retry\nq.enqueue(work, retry=Retry(max=3))'), []);
  assert.deepStrictEqual(ids('t.py', 'import rq\nq.enqueue(\n  work,\n  retry=Retry(max=3),\n)'), []);
  assert.deepStrictEqual(ids('t.py', 'pool.enqueue(work)'), []);
});
test('QL007 severity is info', () => assert.strictEqual(lintText('t.py', 'import rq\nq.enqueue(f)')[0].severity, 'info'));

// QL008
test('QL008 positive', () => assert.deepStrictEqual(ids('c.py', 'from celery import Celery\napp.conf.task_acks_late = True'), ['QL008']));
test('QL008 positive decorator form', () => assert.deepStrictEqual(ids('c.py', 'from celery import shared_task\n@shared_task(acks_late=True)\ndef f(): pass'), ['QL008']));
test('QL008 negative: reject_on_worker_lost set', () => {
  assert.deepStrictEqual(ids('c.py', 'from celery import Celery\napp.conf.update(task_acks_late=True, task_reject_on_worker_lost=True)'), []);
  assert.deepStrictEqual(ids('c.py', 'from celery import shared_task\n@shared_task(acks_late=True, reject_on_worker_lost=True)\ndef f(): pass'), []);
});
test('QL008 negative: acks_late False / not celery', () => {
  assert.deepStrictEqual(ids('c.py', 'from celery import Celery\ntask_acks_late = False'), []);
  assert.deepStrictEqual(ids('c.py', 'acks_late = True'), []);
});

// chaos command
import { chaosCommand } from '../src/chaos';
test('chaos command: celery app guess', () => assert.strictEqual(chaosCommand('proj/celery.py', 'from celery import Celery\napp = Celery("x")'), 'queue-chaos check celery --app proj.celery:app --quick'));
test('chaos command: celery placeholder', () => assert.strictEqual(chaosCommand('conf.py', 'from celery import Celery\nx = make()'), 'queue-chaos check celery --app <module:attr> --quick'));
test('chaos command: rq and none', () => {
  assert.strictEqual(chaosCommand('w.py', 'from rq import Queue'), 'queue-chaos check rq --quick');
  assert.strictEqual(chaosCommand('w.py', 'print(1)'), undefined);
});
