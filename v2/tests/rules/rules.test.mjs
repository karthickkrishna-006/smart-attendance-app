// Security-rules tests for Smart Attendance v2 (Phase 4, Foundation), run
// against the Firestore emulator:
//   cd v2/tests/rules && npm install
//   npx firebase emulators:exec --only firestore --project demo-field-monitor --config ../../firebase.json "npm test"
// The emulator uses fake sign-in tokens; no real account is involved.

import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, serverTimestamp, writeBatch,
} from 'firebase/firestore';

const ADMIN_EMAIL = 'krish.sep2006@gmail.com';
const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
if (!rules.includes(`bootstrapEmail() { return '${ADMIN_EMAIL}'; }`)) {
  throw new Error('ADMIN_EMAIL in this test does not match bootstrapEmail() in firestore.rules');
}

let env;
let auditSeq = 0;

// One context per test user; its Firestore handle is created once and reused.
function as(uid, email, verified = true) {
  const c = env.authenticatedContext(uid, { email, email_verified: verified });
  let db;
  return { uid, email, get db() { return (db ??= c.firestore()); } };
}
async function seed(path, data) {
  await env.withSecurityRulesDisabled(async (c) => setDoc(doc(c.firestore(), path), data));
}

// Adds the matching audit entry to a batch and returns its id.
function audit(b, who, target, action = 'test') {
  const id = `a${++auditSeq}`;
  b.set(doc(who.db, `auditLog/${id}`), {
    actorUid: who.uid, actorEmail: who.email, action, target, details: '', at: serverTimestamp(),
  });
  return id;
}

const account = (email, extra = {}) => ({ email, displayName: 'X', status: 'active', createdAt: serverTimestamp(), ...extra });
const assignment = (uid, role, extra = {}) => ({
  uid, role, areaIds: [], active: true, source: 'admin', grantedBy: 'adm', grantedAt: serverTimestamp(), ...extra,
});

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-field-monitor',
    firestore: { rules, host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  const ra = (uid, role, extra = {}) => ({ uid, role, areaIds: [], active: true, source: 'admin', grantedBy: 'adm', ...extra });
  await seed('meta/bootstrap', { uid: 'adm', email: ADMIN_EMAIL });
  await seed('accounts/adm', { email: ADMIN_EMAIL, status: 'active' });
  await seed('roleAssignments/adm__sys_admin', ra('adm', 'sys_admin'));
  await seed('accounts/oa', { email: 'oa@firm-a.in', status: 'active', orgId: 'orgA' });
  await seed('roleAssignments/oa__org_admin', ra('oa', 'org_admin', { orgId: 'orgA' }));
  await seed('accounts/w1', { email: 'w1@x.in', status: 'active', orgId: 'orgA' });
  await seed('roleAssignments/w1__worker', ra('w1', 'worker', { orgId: 'orgA', areaIds: ['b1'] }));
  await seed('accounts/w2', { email: 'w2@x.in', status: 'active', orgId: 'orgB' });
  await seed('roleAssignments/w2__worker', ra('w2', 'worker', { orgId: 'orgB' }));
  await seed('accounts/aud', { email: 'aud@x.in', status: 'active' });
  await seed('roleAssignments/aud__auditor', ra('aud', 'auditor'));
  await seed('accounts/dis', { email: 'dis@x.in', status: 'disabled' });
  await seed('roleAssignments/dis__sys_admin', ra('dis', 'sys_admin'));
  await seed('areas/d1', { name: 'District', level: 'district', parentId: null, path: ['d1'], provisional: true });
  await seed('areas/b1', { name: 'Block 1', level: 'block', parentId: 'd1', path: ['d1', 'b1'], provisional: true });
  await seed('organisations/orgA', { name: 'Firm A', type: 'third_party', active: true });
  await seed('organisations/orgB', { name: 'Firm B', type: 'third_party', active: true });
  await seed('preregistrations/other@firm-b.in', { email: 'other@firm-b.in', role: 'worker', areaIds: [], orgId: 'orgB', createdBy: 'adm' });
});

const admin = () => as('adm', ADMIN_EMAIL);

// ---------------------------------------------------------------- bootstrap
async function bootstrap(who, role = 'sys_admin') {
  const b = writeBatch(who.db);
  const id = `${who.uid}__${role}`;
  b.set(doc(who.db, `accounts/${who.uid}`), account(who.email));
  b.set(doc(who.db, `roleAssignments/${id}`), assignment(who.uid, role, {
    source: 'bootstrap', grantedBy: who.uid, auditId: audit(b, who, `roleAssignments/${id}`, 'bootstrap'),
  }));
  b.set(doc(who.db, 'meta/bootstrap'), { uid: who.uid, email: who.email.toLowerCase(), at: serverTimestamp() });
  return b.commit();
}

test('bootstrap: only the configured e-mail, only once, only as a batch with meta/bootstrap', async () => {
  await env.withSecurityRulesDisabled(async (c) => deleteDoc(doc(c.firestore(), 'meta/bootstrap')));
  await assertFails(bootstrap(as('x1', 'someone@gmail.com')));
  await assertFails(bootstrap(as('x2', ADMIN_EMAIL, false)));            // unverified e-mail
  await assertFails(bootstrap(as('x3', ADMIN_EMAIL), 'collector'));      // bootstrap gives sys_admin only
  await assertSucceeds(bootstrap(as('first', ADMIN_EMAIL)));
  await assertFails(bootstrap(as('second', ADMIN_EMAIL)));               // already done
});

// ------------------------------------------------------- no self-promotion
test('nobody can give themselves a role', async () => {
  const w = as('w1', 'w1@x.in');
  for (const [role, source] of [['sys_admin', 'admin'], ['collector', 'admin'], ['supervisor', 'preregistration'], ['worker', 'admin']]) {
    const b = writeBatch(w.db);
    const id = `w1__${role}`;
    b.set(doc(w.db, `roleAssignments/${id}`), assignment('w1', role, { source, grantedBy: 'w1', auditId: audit(b, w, `roleAssignments/${id}`) }));
    await assertFails(b.commit());
  }
  await assertFails(updateDoc(doc(w.db, 'roleAssignments/w1__worker'), { areaIds: ['d1'] }));
  await assertFails(updateDoc(doc(w.db, 'accounts/w1'), { status: 'active', orgId: 'orgB' }));
});

// -------------------------------------------------------- pre-registration
async function addPrereg(who, email, data, withAudit = true) {
  const b = writeBatch(who.db);
  const payload = { email, role: 'worker', areaIds: [], createdBy: who.uid, createdAt: serverTimestamp(), ...data };
  if (withAudit) payload.auditId = audit(b, who, `preregistrations/${email}`);
  b.set(doc(who.db, `preregistrations/${email}`), payload);
  return b.commit();
}

test('pre-registration: admins add anyone; organisation admins add only workers to their own organisation', async () => {
  await assertSucceeds(addPrereg(admin(), 'off@x.in', { role: 'officer', areaIds: ['b1'] }));
  await assertFails(addPrereg(admin(), 'noaudit@x.in', {}, false));                         // no audit entry
  const oa = as('oa', 'oa@firm-a.in');
  await assertSucceeds(addPrereg(oa, 'new@firm-a.in', { orgId: 'orgA', employeeId: 'E1' }));
  await assertFails(addPrereg(oa, 'x@firm-b.in', { orgId: 'orgB' }));                       // other organisation
  await assertFails(addPrereg(oa, 'boss@firm-a.in', { orgId: 'orgA', role: 'supervisor' }));  // not a worker
  await assertFails(addPrereg(oa, 'Upper@Firm-a.in', { orgId: 'orgA' }));                   // key must be lower case
  await assertFails(addPrereg(as('w1', 'w1@x.in'), 'pal@x.in', { orgId: 'orgA' }));         // workers cannot add people
  await assertFails(addPrereg(as('dis', 'dis@x.in'), 'z@x.in', {}));                        // disabled admin
  // Organisation admins see only their own organisation's list.
  await assertSucceeds(getDocs(query(collection(oa.db, 'preregistrations'), where('orgId', '==', 'orgA'))));
  await assertFails(getDocs(query(collection(oa.db, 'preregistrations'), where('orgId', '==', 'orgB'))));
  await assertFails(getDoc(doc(oa.db, 'preregistrations/other@firm-b.in')));
});

// ------------------------------------------------------------------- claim
async function claim(who, { role = 'worker', areaIds = ['b1'], orgId = 'orgA', employeeId = 'E1', grantedBy = 'oa' } = {}) {
  const b = writeBatch(who.db);
  const id = `${who.uid}__${role}`;
  b.set(doc(who.db, `accounts/${who.uid}`), account(who.email, { orgId, employeeId }));
  b.set(doc(who.db, `roleAssignments/${id}`), assignment(who.uid, role, {
    areaIds, orgId, source: 'preregistration', grantedBy, auditId: audit(b, who, `roleAssignments/${id}`, 'account_claimed'),
  }));
  b.update(doc(who.db, `preregistrations/${who.email}`), { claimedBy: who.uid, claimedAt: serverTimestamp() });
  return b.commit();
}

test('claim: a pre-registered person gets exactly what was prepared, once, with no approval step', async () => {
  await seed('preregistrations/new@firm-a.in', {
    email: 'new@firm-a.in', role: 'worker', areaIds: ['b1'], orgId: 'orgA', employeeId: 'E1', createdBy: 'oa',
  });
  await assertFails(claim(as('n1', 'new@firm-a.in'), { role: 'supervisor' }));     // different role
  await assertFails(claim(as('n1', 'new@firm-a.in'), { areaIds: ['d1'] }));       // wider area
  await assertFails(claim(as('n1', 'new@firm-a.in'), { orgId: 'orgB' }));          // other organisation
  await assertFails(claim(as('n1', 'new@firm-a.in', false)));                      // unverified e-mail
  await assertFails(claim(as('n1', 'stranger@x.in')));                             // not the registered e-mail
  await assertSucceeds(claim(as('n1', 'new@firm-a.in')));
  await assertFails(claim(as('n2', 'new@firm-a.in')));                             // already claimed
});

// ---------------------------------------------------------- open sign-up
async function openSignUp(who, { role = 'worker', areaIds = [] } = {}) {
  const b = writeBatch(who.db);
  const id = `${who.uid}__${role}`;
  b.set(doc(who.db, `accounts/${who.uid}`), account(who.email));
  b.set(doc(who.db, `roleAssignments/${id}`), assignment(who.uid, role, {
    areaIds, source: 'open_signup', grantedBy: who.uid, auditId: audit(b, who, `roleAssignments/${id}`, 'open_signup'),
  }));
  return b.commit();
}

test('open sign-up: off by default; when on, only an unassigned field worker', async () => {
  await assertFails(openSignUp(as('o1', 'o1@gmail.com')));
  await seed('config/app', { openWorkerSignUp: true });
  await assertFails(openSignUp(as('o1', 'o1@gmail.com'), { role: 'supervisor' }));
  await assertFails(openSignUp(as('o1', 'o1@gmail.com'), { areaIds: ['b1'] }));
  await assertSucceeds(openSignUp(as('o1', 'o1@gmail.com')));
});

// ------------------------------------------------------------- isolation
test('people read only their own account and roles', async () => {
  const w = as('w1', 'w1@x.in');
  await assertSucceeds(getDoc(doc(w.db, 'accounts/w1')));
  await assertFails(getDoc(doc(w.db, 'accounts/w2')));
  await assertFails(getDocs(collection(w.db, 'accounts')));
  await assertSucceeds(getDocs(query(collection(w.db, 'roleAssignments'), where('uid', '==', 'w1'))));
  await assertFails(getDocs(query(collection(w.db, 'roleAssignments'), where('uid', '==', 'w2'))));
  await assertSucceeds(getDocs(collection(admin().db, 'accounts')));
});

test('a disabled account loses its roles immediately', async () => {
  const d = as('dis', 'dis@x.in');
  const b = writeBatch(d.db);
  b.set(doc(d.db, 'organisations/orgC'), { name: 'Firm C', type: 'third_party', active: true, auditId: audit(b, d, 'organisations/orgC') });
  await assertFails(b.commit());
  await assertFails(getDocs(collection(d.db, 'accounts')));
});

// -------------------------------------------------- administrator changes
test('admin changes need an audit entry naming the exact target', async () => {
  const a = admin();
  const ok = writeBatch(a.db);
  ok.update(doc(a.db, 'roleAssignments/w1__worker'), { areaIds: ['d1'], auditId: audit(ok, a, 'roleAssignments/w1__worker') });
  await assertSucceeds(ok.commit());
  await assertFails(updateDoc(doc(a.db, 'roleAssignments/w1__worker'), { active: false }));            // no new audit entry (old one reused)
  const reuse = writeBatch(a.db);                                                                      // explicitly reusing an existing entry
  const old = (await getDoc(doc(a.db, 'roleAssignments/w1__worker'))).data().auditId;
  reuse.update(doc(a.db, 'roleAssignments/w1__worker'), { active: false, auditId: old });
  await assertFails(reuse.commit());
  const wrong = writeBatch(a.db);
  wrong.update(doc(a.db, 'roleAssignments/w1__worker'), { active: false, auditId: audit(wrong, a, 'roleAssignments/w2__worker') });
  await assertFails(wrong.commit());                                                                  // audit names another target
  const swap = writeBatch(a.db);
  swap.update(doc(a.db, 'roleAssignments/w1__worker'), { role: 'collector', auditId: audit(swap, a, 'roleAssignments/w1__worker') });
  await assertFails(swap.commit());                                                                   // role never changes
  const off = writeBatch(a.db);
  off.update(doc(a.db, 'accounts/w2'), { status: 'disabled', auditId: audit(off, a, 'accounts/w2') });
  await assertSucceeds(off.commit());
  await assertFails(deleteDoc(doc(a.db, 'roleAssignments/w1__worker')));                              // never deleted
});

test('the audit log is append-only and readable only by administrators and auditors', async () => {
  const w = as('w1', 'w1@x.in');
  await assertSucceeds(setDoc(doc(w.db, 'auditLog/l1'), { actorUid: 'w1', actorEmail: 'w1@x.in', action: 'login', target: 'auth', details: '', at: serverTimestamp() }));
  await assertFails(setDoc(doc(w.db, 'auditLog/l2'), { actorUid: 'w2', actorEmail: 'w1@x.in', action: 'login', target: 'auth', details: '', at: serverTimestamp() }));
  await assertFails(updateDoc(doc(w.db, 'auditLog/l1'), { action: 'nothing' }));
  await assertFails(deleteDoc(doc(admin().db, 'auditLog/l1')));
  await assertFails(getDocs(collection(w.db, 'auditLog')));
  await assertSucceeds(getDocs(collection(as('aud', 'aud@x.in').db, 'auditLog')));
  await assertSucceeds(getDocs(collection(admin().db, 'auditLog')));
});

// ------------------------------------------------------------ master data
test('areas: administrators only, and each path must extend its parent', async () => {
  const a = admin();
  const area = (id, data) => { const b = writeBatch(a.db); b.set(doc(a.db, `areas/${id}`), { provisional: true, ...data, auditId: audit(b, a, `areas/${id}`) }); return b.commit(); };
  await assertSucceeds(area('p1', { name: 'Panchayat 1', level: 'panchayat', parentId: 'b1', path: ['d1', 'b1', 'p1'] }));
  await assertFails(area('p2', { name: 'Panchayat 2', level: 'panchayat', parentId: 'b1', path: ['d1', 'p2'] }));
  await assertFails(area('d2', { name: 'District 2', level: 'district', parentId: 'd1', path: ['d2'] }));
  await assertFails(area('p3', { name: '', level: 'panchayat', parentId: 'b1', path: ['d1', 'b1', 'p3'] }));
  const w = as('w1', 'w1@x.in');
  const b = writeBatch(w.db);
  b.set(doc(w.db, 'areas/p9'), { name: 'P9', level: 'panchayat', parentId: 'b1', path: ['d1', 'b1', 'p9'], provisional: true, auditId: audit(b, w, 'areas/p9') });
  await assertFails(b.commit());
  await assertSucceeds(getDoc(doc(w.db, 'areas/b1')));
});

test('configuration and role titles: administrators only, audited', async () => {
  const a = admin();
  const ok = writeBatch(a.db);
  ok.set(doc(a.db, 'config/app'), { openWorkerSignUp: false, supervisorsMayCreateTasks: true, collectorMayAssignTasks: false, auditId: audit(ok, a, 'config/app') });
  await assertSucceeds(ok.commit());
  const t = writeBatch(a.db);
  t.set(doc(a.db, 'hierarchyLevels/zonal_secretary'), { title: 'Block Development Officer', auditId: audit(t, a, 'hierarchyLevels/zonal_secretary') });
  await assertSucceeds(t.commit());
  const w = as('w1', 'w1@x.in');
  const no = writeBatch(w.db);
  no.set(doc(w.db, 'config/app'), { openWorkerSignUp: true, auditId: audit(no, w, 'config/app') });
  await assertFails(no.commit());
  await assertSucceeds(getDoc(doc(w.db, 'config/app')));
});

test('people can edit only their own contact details', async () => {
  const w = as('w1', 'w1@x.in');
  await assertSucceeds(updateDoc(doc(w.db, 'accounts/w1'), { phone: '9000000000', language: 'ta' }));
  await assertFails(updateDoc(doc(w.db, 'accounts/w1'), { status: 'disabled' }));
  await assertFails(updateDoc(doc(w.db, 'accounts/w1'), { employeeId: 'E9' }));
  await assertFails(updateDoc(doc(w.db, 'accounts/w2'), { phone: '1' }));
});

// =============================================================== Phase 5.1–5.2
import { GeoPoint, Timestamp } from 'firebase/firestore';

function istToday(offsetDays = 0) {
  const d = new Date(Date.now() + 330 * 60 * 1000 - offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

beforeEach(async () => {
  const ra = (uid, role, extra = {}) => ({ uid, role, areaIds: [], active: true, source: 'admin', grantedBy: 'adm', ...extra });
  await seed('areas/b2', { name: 'Block 2', level: 'block', parentId: 'd1', path: ['d1', 'b2'], provisional: true });
  await seed('accounts/w1', { email: 'w1@x.in', status: 'active', orgId: 'orgA', displayName: 'Worker One' });
  await seed('accounts/sup1', { email: 'sup1@x.in', status: 'active' });
  await seed('roleAssignments/sup1__supervisor', ra('sup1', 'supervisor', { areaIds: ['b1'] }));
  await seed('accounts/sup2', { email: 'sup2@x.in', status: 'active' });
  await seed('roleAssignments/sup2__supervisor', ra('sup2', 'supervisor', { areaIds: ['b2'] }));
  await seed('accounts/col', { email: 'col@x.in', status: 'active' });
  await seed('roleAssignments/col__collector', ra('col', 'collector', { areaIds: ['d1'] }));
  await seed('geofences/g1', { name: 'Test fence 1', areaId: 'b1', areaPath: ['d1', 'b1'], kind: 'circle', center: new GeoPoint(12.69, 79.97), radiusM: 200, provisional: true });
  await seed('geofences/g2', { name: 'Test fence 2', areaId: 'b2', areaPath: ['d1', 'b2'], kind: 'circle', center: new GeoPoint(12.70, 79.98), radiusM: 200, provisional: true });
});

const checkIn = (extra = {}) => ({
  at: serverTimestamp(), deviceAt: Timestamp.now(), lat: 12.69, lng: 79.97, accuracy: 8, mocked: false,
  geofenceId: 'g1', placement: 'inside', edgeDistanceM: 150, status: 'verified', late: false, reasons: [], eventId: 'e1', ...extra,
});
const workerNames = { w1: 'Worker One', w2: '' };
const session = (uid, extra = {}, ci = {}) => ({
  uid, workerName: workerNames[uid] ?? '', role: 'worker', date: istToday(), orgId: 'orgA', areaPath: ['d1', 'b1'], evaluatedBy: 'device', createdAt: serverTimestamp(),
  checkIn: checkIn(ci), ...extra,
});

test('geofences: administrators only, valid shape, tied to a real area, audited', async () => {
  const a = admin();
  const fence = (id, data) => { const b = writeBatch(a.db); b.set(doc(a.db, `geofences/${id}`), { provisional: true, ...data, auditId: audit(b, a, `geofences/${id}`) }); return b.commit(); };
  await assertSucceeds(fence('n1', { name: 'Circle', areaId: 'b1', areaPath: ['d1', 'b1'], kind: 'circle', center: new GeoPoint(12.69, 79.97), radiusM: 150 }));
  await assertSucceeds(fence('n2', { name: 'Polygon', areaId: 'b1', areaPath: ['d1', 'b1'], kind: 'polygon',
    ring: [new GeoPoint(12.69, 79.97), new GeoPoint(12.69, 79.98), new GeoPoint(12.70, 79.98)] }));
  await assertFails(fence('n3', { name: 'Wrong path', areaId: 'b1', areaPath: ['d1', 'b2'], kind: 'circle', center: new GeoPoint(12.69, 79.97), radiusM: 150 }));
  await assertFails(fence('n4', { name: 'Tiny', areaId: 'b1', areaPath: ['d1', 'b1'], kind: 'circle', center: new GeoPoint(12.69, 79.97), radiusM: 5 }));
  await assertFails(fence('n5', { name: 'Two points', areaId: 'b1', areaPath: ['d1', 'b1'], kind: 'polygon', ring: [new GeoPoint(1, 1), new GeoPoint(2, 2)] }));
  const w = as('w1', 'w1@x.in');
  const b = writeBatch(w.db);
  b.set(doc(w.db, 'geofences/n6'), { name: 'Mine', areaId: 'b1', areaPath: ['d1', 'b1'], kind: 'circle', center: new GeoPoint(12.69, 79.97), radiusM: 150, provisional: true, auditId: audit(b, w, 'geofences/n6') });
  await assertFails(b.commit());
  await assertSucceeds(getDoc(doc(w.db, 'geofences/g1')));
});

test('attendance: one honest record per worker per day', async () => {
  const w = as('w1', 'w1@x.in');
  const id = `w1_${istToday()}`;
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1', {}, { reasons: ['outside_area'] })));     // "verified" with a reason
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1', {}, { mocked: true })));                 // "verified" with mock GPS
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1', {}, { placement: 'uncertain' })));       // "verified" but not proven inside
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1', { areaPath: ['d1', 'b2'] }, { geofenceId: 'g2' }))); // not their area
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1', { orgId: 'orgB' })));                    // other organisation
  await assertFails(setDoc(doc(w.db, `attendanceSessions/w1_2020-01-01`), session('w1', { date: '2020-01-01' })));      // old date
  await assertFails(setDoc(doc(w.db, `attendanceSessions/w2_${istToday()}`), session('w2')));                          // someone else
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1', {}, { at: Timestamp.fromDate(new Date(2020, 0, 1)) }))); // client time
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1', { workerName: 'Someone Else' })));       // fake name
  await assertSucceeds(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1')));
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1')));                                     // duplicate
  // Flagged records are accepted: failed checks never block attendance.
  await assertSucceeds(setDoc(doc(w.db, `attendanceSessions/w1_${istToday(1)}`), session('w1', { date: istToday(1) },
    { status: 'flagged', placement: 'outside', reasons: ['outside_area'], edgeDistanceM: -300 })));
});

test('attendance: workers without an area are recorded and flagged, not refused', async () => {
  const w = as('w2', 'w2@x.in');
  const id = `w2_${istToday()}`;
  await assertFails(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w2', { orgId: 'orgB', areaPath: [] }, { geofenceId: null, placement: 'none' })));
  await assertSucceeds(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w2', { orgId: 'orgB', areaPath: [] },
    { geofenceId: null, placement: 'none', status: 'flagged', reasons: ['no_assigned_area'] })));
});

test('attendance: check-out once; the check-in can never be edited', async () => {
  const w = as('w1', 'w1@x.in');
  const id = `w1_${istToday()}`;
  await assertSucceeds(setDoc(doc(w.db, `attendanceSessions/${id}`), session('w1')));
  const out = { at: serverTimestamp(), deviceAt: Timestamp.now(), lat: 12.69, lng: 79.97, accuracy: 9, mocked: false, eventId: 'e2' };
  await assertFails(updateDoc(doc(w.db, `attendanceSessions/${id}`), { 'checkIn.status': 'verified', 'checkIn.late': true }));
  await assertSucceeds(updateDoc(doc(w.db, `attendanceSessions/${id}`), { checkOut: out, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(w.db, `attendanceSessions/${id}`), { checkOut: { ...out, eventId: 'e3' }, updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(w.db, `attendanceSessions/${id}`)));
});

test('attendance: who can read it', async () => {
  await seed(`attendanceSessions/w1_${istToday()}`, { ...session('w1'), createdAt: Timestamp.now(), checkIn: { ...checkIn(), at: Timestamp.now() } });
  const id = `w1_${istToday()}`;
  await assertSucceeds(getDoc(doc(as('w1', 'w1@x.in').db, `attendanceSessions/${id}`)));
  await assertFails(getDoc(doc(as('w2', 'w2@x.in').db, `attendanceSessions/${id}`)));       // another worker
  await assertSucceeds(getDoc(doc(as('sup1', 'sup1@x.in').db, `attendanceSessions/${id}`)));  // supervisor of b1
  await assertFails(getDoc(doc(as('sup2', 'sup2@x.in').db, `attendanceSessions/${id}`)));     // supervisor of b2
  await assertSucceeds(getDoc(doc(as('oa', 'oa@firm-a.in').db, `attendanceSessions/${id}`))); // organisation A admin
  await assertSucceeds(getDoc(doc(as('col', 'col@x.in').db, `attendanceSessions/${id}`)));    // Collector
  await assertSucceeds(getDoc(doc(as('aud', 'aud@x.in').db, `attendanceSessions/${id}`)));    // auditor (history)
  await assertFails(getDoc(doc(admin().db, `attendanceSessions/${id}`)));                     // System administrator: no operational data
  // Area-filtered queries, as the officer dashboards run them: one area id
  // per query with array-contains.
  const sup = as('sup1', 'sup1@x.in').db;
  await assertSucceeds(getDocs(query(collection(sup, 'attendanceSessions'), where('areaPath', 'array-contains', 'b1'))));
  await assertFails(getDocs(query(collection(sup, 'attendanceSessions'), where('areaPath', 'array-contains', 'd1'))));   // whole district
  await assertFails(getDocs(query(collection(sup, 'attendanceSessions'), where('areaPath', 'array-contains', 'b2'))));
  await assertFails(getDocs(collection(sup, 'attendanceSessions')));
  // The officer attendance screen filters by area AND day.
  await assertSucceeds(getDocs(query(collection(sup, 'attendanceSessions'), where('areaPath', 'array-contains', 'b1'), where('date', '==', istToday()))));
  await assertFails(getDocs(query(collection(sup, 'attendanceSessions'), where('areaPath', 'array-contains', 'b2'), where('date', '==', istToday()))));
  await assertSucceeds(getDocs(query(collection(as('oa', 'oa@firm-a.in').db, 'attendanceSessions'), where('orgId', '==', 'orgA'), where('date', '==', istToday()))));
  await assertSucceeds(getDocs(query(collection(as('col', 'col@x.in').db, 'attendanceSessions'), where('date', '==', istToday()))));
  // An officer with several areas can query each of them (not only the first).
  await seed('accounts/sup3', { email: 'sup3@x.in', status: 'active' });
  await seed('roleAssignments/sup3__supervisor', { uid: 'sup3', role: 'supervisor', areaIds: ['b9', 'b1'], active: true, source: 'admin', grantedBy: 'adm' });
  await assertSucceeds(getDocs(query(collection(as('sup3', 'sup3@x.in').db, 'attendanceSessions'), where('areaPath', 'array-contains', 'b1'))));
  // Organisation admins query their own organisation; the Collector the district; auditors history.
  await assertSucceeds(getDocs(query(collection(as('oa', 'oa@firm-a.in').db, 'attendanceSessions'), where('orgId', '==', 'orgA'))));
  await assertFails(getDocs(query(collection(as('oa', 'oa@firm-a.in').db, 'attendanceSessions'), where('orgId', '==', 'orgB'))));
  await assertSucceeds(getDocs(collection(as('col', 'col@x.in').db, 'attendanceSessions')));
  await assertSucceeds(getDocs(collection(as('aud', 'aud@x.in').db, 'attendanceSessions')));
  await assertFails(getDocs(collection(admin().db, 'attendanceSessions')));
  // A record without an owner never becomes readable through the ownership check.
  await seed('attendanceSessions/orphan', { date: istToday(), areaPath: ['d1', 'b2'], evaluatedBy: 'device' });
  await assertFails(getDoc(doc(as('w1', 'w1@x.in').db, 'attendanceSessions/orphan')));
  await assertFails(getDoc(doc(as('sup1', 'sup1@x.in').db, 'attendanceSessions/orphan')));
  const w = as('w1', 'w1@x.in').db;
  await assertSucceeds(getDocs(query(collection(w, 'attendanceSessions'), where('uid', '==', 'w1'))));
  await assertFails(getDocs(query(collection(w, 'attendanceSessions'), where('uid', '==', 'w2'))));
});

test('a role or pre-registration covers at most 15 areas', async () => {
  const a = admin();
  const eleven = Array.from({ length: 16 }, (_, i) => `a${i}`);   // 16: one too many
  const ten = eleven.slice(0, 15);                                 // 15: the limit
  const grant = (areaIds) => {
    const b = writeBatch(a.db);
    b.update(doc(a.db, 'roleAssignments/w1__worker'), { areaIds, auditId: audit(b, a, 'roleAssignments/w1__worker') });
    return b.commit();
  };
  await assertFails(grant(eleven));
  await assertSucceeds(grant(ten));
  await assertFails(addPrereg(a, 'many@x.in', { role: 'supervisor', areaIds: eleven }));
  await assertSucceeds(addPrereg(a, 'ten@x.in', { role: 'supervisor', areaIds: ten }));
});

// =============================================================== Module 2: tasks, activities, demo data
import { Bytes } from 'firebase/firestore';

beforeEach(async () => {
  const ra = (uid, role, extra = {}) => ({ uid, role, areaIds: [], active: true, source: 'admin', grantedBy: 'adm', ...extra });
  await seed('areas/p1', { name: 'Street 1', level: 'panchayat', parentId: 'b1', path: ['d1', 'b1', 'p1'], provisional: true });
  await seed('accounts/zs1', { email: 'zs1@x.in', status: 'active', displayName: 'Zonal One' });
  await seed('roleAssignments/zs1__zonal_secretary', ra('zs1', 'zonal_secretary', { areaIds: ['b1'] }));
});

const task = (extra = {}) => ({
  title: 'Clean Street 1', description: 'Remove waste', areaId: 'p1', areaPath: ['d1', 'b1', 'p1'], priority: 'normal',
  dueDate: istToday(), status: 'assigned', createdBy: 'zs1', createdByName: 'Zonal One',
  createdAt: serverTimestamp(), updatedAt: serverTimestamp(), synthetic: false, ...extra,
});

test('attendance: a worker may look up today\'s own record before it exists', async () => {
  const w = as('w1', 'w1@x.in').db;
  await assertSucceeds(getDoc(doc(w, `attendanceSessions/w1_${istToday()}`)));     // not created yet
  await assertFails(getDoc(doc(w, `attendanceSessions/w2_${istToday()}`)));        // someone else's day
  await assertFails(getDoc(doc(w, 'attendanceSessions/w1_anything')));              // not a day id
});

test('tasks: created by area officers inside their area; workers there see and work on them', async () => {
  const zs = as('zs1', 'zs1@x.in').db;
  await assertSucceeds(setDoc(doc(zs, 'tasks/t1'), task()));
  await assertFails(setDoc(doc(zs, 'tasks/t2'), task({ areaId: 'b2', areaPath: ['d1', 'b2'] })));      // outside their zone
  await assertFails(setDoc(doc(zs, 'tasks/t3'), task({ areaPath: ['d1', 'b1'] })));                      // wrong path
  await assertFails(setDoc(doc(zs, 'tasks/t4'), task({ status: 'approved' })));
  await assertFails(setDoc(doc(as('sup1', 'sup1@x.in').db, 'tasks/t5'), task({ createdBy: 'sup1' })));  // supervisors: off by default
  await seed('config/app', { supervisorsMayCreateTasks: true });
  await assertSucceeds(setDoc(doc(as('sup1', 'sup1@x.in').db, 'tasks/t6'), task({ createdBy: 'sup1' })));
  await assertFails(setDoc(doc(as('w1', 'w1@x.in').db, 'tasks/t7'), task({ createdBy: 'w1' })));       // workers never create

  const w1 = as('w1', 'w1@x.in').db;
  await assertSucceeds(getDocs(query(collection(w1, 'tasks'), where('areaPath', 'array-contains', 'b1'))));
  await assertFails(getDocs(query(collection(as('w2', 'w2@x.in').db, 'tasks'), where('areaPath', 'array-contains', 'b1'))));
  await assertSucceeds(updateDoc(doc(w1, 'tasks/t1'), { status: 'in_progress', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(w1, 'tasks/t1'), { status: 'approved', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(w1, 'tasks/t1'), { title: 'Easier task', updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(as('sup1', 'sup1@x.in').db, 'tasks/t1'), { status: 'cancelled', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as('sup2', 'sup2@x.in').db, 'tasks/t6'), { status: 'cancelled', updatedAt: serverTimestamp() }));
});

const jpeg = (n = 2000) => Bytes.fromUint8Array(new Uint8Array(n).fill(7));
const photo = (uid, activityId, index, extra = {}) => ({
  uid, activityId, index, jpeg: jpeg(), sizeBytes: 2000, createdAt: serverTimestamp(), synthetic: false, ...extra,
});
const activity = (extra = {}) => ({
  uid: 'w1', workerName: 'Worker One', date: istToday(), orgId: 'orgA', areaPath: ['d1', 'b1', 'p1'], taskId: 'tA',
  geofenceId: null, title: 'Street swept', description: 'Done', lat: 12.69, lng: 79.97, accuracy: 9, mocked: false,
  placement: 'inside', capturedAt: Timestamp.now(), photoCount: 1, status: 'submitted', evaluatedBy: 'device',
  createdAt: serverTimestamp(), synthetic: false, ...extra,
});
async function submit(who, id, act, photos = 1) {
  const b = writeBatch(who);
  for (let i = 0; i < photos; i++) b.set(doc(who, `activityPhotos/${id}_${i}`), photo('w1', id, i));
  b.set(doc(who, `activities/${id}`), act);
  return b.commit();
}

test('activities: photo proof for own work in own area; reviewed by area officers only', async () => {
  await seed('tasks/tA', { ...task(), createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
  const w1 = as('w1', 'w1@x.in').db;
  await assertFails(submit(w1, 'a0', activity(), 0));                                   // no photo
  await assertFails(submit(w1, 'a1', activity({ photoCount: 2 }), 1));                  // claims a photo it did not save
  await assertFails(submit(w1, 'a2', activity({ workerName: 'Someone' })));             // fake name
  await assertFails(submit(w1, 'a3', activity({ areaPath: ['d1', 'b2'] })));            // not the task's area
  await assertFails(submit(w1, 'a4', activity({ status: 'approved' })));
  await assertSucceeds(submit(w1, 'a5', activity()));
  await assertFails(setDoc(doc(w1, 'activityPhotos/a5_1'), photo('w1', 'a5', 1)));     // no photos added later

  await assertFails(updateDoc(doc(w1, 'activities/a5'), { status: 'approved', reviewNote: '', reviewedBy: 'w1', reviewedAt: serverTimestamp() }));
  const sup1 = as('sup1', 'sup1@x.in').db;
  await assertFails(updateDoc(doc(sup1, 'activities/a5'), { status: 'rejected', reviewNote: '', reviewedBy: 'sup1', reviewedAt: serverTimestamp() })); // reason required
  await assertSucceeds(updateDoc(doc(sup1, 'activities/a5'), { status: 'approved', reviewNote: '', reviewedBy: 'sup1', reviewedByName: 'Sup', reviewedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as('sup2', 'sup2@x.in').db, 'activities/a5'), { status: 'rework', reviewNote: 'x', reviewedBy: 'sup2', reviewedAt: serverTimestamp() }));

  // Who can read the activity and its photo.
  await assertSucceeds(getDocs(query(collection(sup1, 'activities'), where('areaPath', 'array-contains', 'b1'), where('date', '==', istToday()))));
  await assertFails(getDoc(doc(as('sup2', 'sup2@x.in').db, 'activities/a5')));
  await assertSucceeds(getDocs(query(collection(w1, 'activities'), where('uid', '==', 'w1'))));
  await assertSucceeds(getDoc(doc(sup1, 'activityPhotos/a5_0')));
  await assertSucceeds(getDoc(doc(w1, 'activityPhotos/a5_0')));
  await assertFails(getDoc(doc(as('w2', 'w2@x.in').db, 'activityPhotos/a5_0')));
  await assertFails(getDoc(doc(as('sup2', 'sup2@x.in').db, 'activityPhotos/a5_0')));
});

test('demo data: synthetic only, removable, never disguised as a real worker', async () => {
  const a = admin().db;
  const demo = { ...session('w1'), uid: 'demo-1', workerName: 'Demo Worker 1', synthetic: true };
  await assertSucceeds(setDoc(doc(a, `attendanceSessions/demo-1_${istToday()}`), demo));
  await assertFails(setDoc(doc(a, `attendanceSessions/w1_${istToday()}`), { ...demo, uid: 'w1' }));                 // real worker id
  await assertFails(setDoc(doc(a, 'attendanceSessions/demo-2_x'), { ...demo, uid: 'demo-2', synthetic: false }));
  await assertSucceeds(getDocs(query(collection(a, 'attendanceSessions'), where('synthetic', '==', true))));
  await assertSucceeds(getDocs(query(collection(as('sup1', 'sup1@x.in').db, 'attendanceSessions'), where('areaPath', 'array-contains', 'b1'))));
  await assertSucceeds(deleteDoc(doc(a, `attendanceSessions/demo-1_${istToday()}`)));
  await assertSucceeds(setDoc(doc(a, 'tasks/demoT'), { ...task(), synthetic: true }));
  await assertFails(setDoc(doc(as('zs1', 'zs1@x.in').db, 'tasks/fakeDemo'), task({ synthetic: true })));
});

// =============================================================== Module 3: live tracking, routes, street visits
const presence = (uid, extra = {}) => ({
  uid, workerName: workerNames[uid] ?? '', orgId: uid === 'w1' ? 'orgA' : 'orgB', areaPath: uid === 'w1' ? ['d1', 'b1'] : [],
  lat: 12.69, lng: 79.97, accuracy: 9, onDuty: true, designation: null, geofenceId: null, at: serverTimestamp(), synthetic: false, ...extra,
});

test('live location: own record only; seen by Collector, area officers and own-organisation admins; never auditors', async () => {
  const w1 = as('w1', 'w1@x.in').db;
  await assertFails(setDoc(doc(w1, 'presence/w1'), presence('w1', { workerName: 'Fake' })));
  await assertFails(setDoc(doc(w1, 'presence/w1'), presence('w1', { areaPath: ['d1', 'b2'] })));      // not their home area
  await assertFails(setDoc(doc(w1, 'presence/w1'), presence('w1', { designation: 'bdo_block' })));   // not their staff type
  await assertFails(setDoc(doc(w1, 'presence/w2'), presence('w2')));                                  // someone else
  await assertSucceeds(setDoc(doc(w1, 'presence/w1'), presence('w1')));
  await assertSucceeds(setDoc(doc(as('w2', 'w2@x.in').db, 'presence/w2'), presence('w2')));        // no area: empty path
  await assertSucceeds(getDocs(query(collection(as('sup1', 'sup1@x.in').db, 'presence'), where('areaPath', 'array-contains', 'b1'))));
  await assertFails(getDocs(query(collection(as('sup2', 'sup2@x.in').db, 'presence'), where('areaPath', 'array-contains', 'b1'))));
  await assertSucceeds(getDocs(collection(as('col', 'col@x.in').db, 'presence')));
  await assertSucceeds(getDoc(doc(as('oa', 'oa@firm-a.in').db, 'presence/w1')));       // w1 works for organisation A
  await assertFails(getDoc(doc(as('oa', 'oa@firm-a.in').db, 'presence/w2')));          // w2 is organisation B
  await assertSucceeds(getDocs(query(collection(as('oa', 'oa@firm-a.in').db, 'presence'), where('orgId', '==', 'orgA'))));
  await assertFails(getDocs(query(collection(as('oa', 'oa@firm-a.in').db, 'presence'), where('orgId', '==', 'orgB'))));
  await assertFails(getDoc(doc(as('aud', 'aud@x.in').db, 'presence/w1')));
  await assertFails(getDoc(doc(admin().db, 'presence/w1')));
});

test('routes: own day only; same visibility as live location', async () => {
  const w1 = as('w1', 'w1@x.in').db;
  const id = `w1_${istToday()}`;
  const route = (extra = {}) => ({ uid: 'w1', workerName: 'Worker One', date: istToday(), orgId: 'orgA', areaPath: ['d1', 'b1'],
    points: [{ lat: 12.69, lng: 79.97, t: Timestamp.now() }], updatedAt: serverTimestamp(), synthetic: false, ...extra });
  await assertSucceeds(getDoc(doc(w1, `attendanceSessions/w1_${istToday()}`)));
  await assertSucceeds(getDoc(doc(w1, `routes/${id}`)));                                           // own day, not yet created
  await assertSucceeds(setDoc(doc(w1, `routes/${id}`), route()));
  await assertFails(setDoc(doc(w1, 'routes/w1_2020-01-01'), route({ date: '2020-01-01' })));
  await assertFails(setDoc(doc(w1, `routes/w2_${istToday()}`), route({ uid: 'w2' })));
  await assertSucceeds(getDoc(doc(as('sup1', 'sup1@x.in').db, `routes/${id}`)));
  await assertFails(getDoc(doc(as('aud', 'aud@x.in').db, `routes/${id}`)));
});

test('street visits: entry for own area boundary, exit added once, visible to officers in scope', async () => {
  const w1 = as('w1', 'w1@x.in').db;
  const visit = (extra = {}) => ({ uid: 'w1', workerName: 'Worker One', date: istToday(), orgId: 'orgA', areaPath: ['d1', 'b1'],
    geofenceId: 'g1', geofenceName: 'Test fence 1', enteredAt: Timestamp.fromMillis(Date.now() - 600000), exitedAt: null,
    durationMin: null, createdAt: serverTimestamp(), closedAt: null, synthetic: false, ...extra });
  await assertFails(setDoc(doc(w1, 'visits/v0'), visit({ geofenceId: 'g2', areaPath: ['d1', 'b2'] })));   // not their area
  await assertFails(setDoc(doc(w1, 'visits/v0'), visit({ exitedAt: Timestamp.now() })));                 // exit comes later
  await assertSucceeds(setDoc(doc(w1, 'visits/v1'), visit()));
  await assertFails(updateDoc(doc(w1, 'visits/v1'), { enteredAt: Timestamp.now() }));
  await assertFails(updateDoc(doc(w1, 'visits/v1'), { exitedAt: Timestamp.fromMillis(Date.now() - 900000), durationMin: 0, closedAt: serverTimestamp() })); // before entry
  await assertSucceeds(updateDoc(doc(w1, 'visits/v1'), { exitedAt: Timestamp.now(), durationMin: 10, closedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(w1, 'visits/v1'), { exitedAt: Timestamp.now(), durationMin: 11, closedAt: serverTimestamp() }));
  await assertSucceeds(getDocs(query(collection(as('sup1', 'sup1@x.in').db, 'visits'), where('areaPath', 'array-contains', 'b1'), where('date', '==', istToday()))));
  await assertSucceeds(getDoc(doc(as('oa', 'oa@firm-a.in').db, 'visits/v1')));
  await assertFails(getDoc(doc(as('sup2', 'sup2@x.in').db, 'visits/v1')));
  await assertFails(getDoc(doc(admin().db, 'visits/v1')));
});

test('demo data: "Create" twice must replace, not overwrite; admin removes synthetic records only', async () => {
  const a = admin().db;
  const id = `demo-1_${istToday()}`;
  const demo = { ...session('w1'), uid: 'demo-1', workerName: 'Demo Worker 1', synthetic: true };
  await assertSucceeds(setDoc(doc(a, `attendanceSessions/${id}`), demo));
  await assertFails(setDoc(doc(a, `attendanceSessions/${id}`), demo));       // overwrite refused (records are immutable)
  await assertSucceeds(deleteDoc(doc(a, `attendanceSessions/${id}`)));       // remove first...
  await assertSucceeds(setDoc(doc(a, `attendanceSessions/${id}`), demo));    // ...then create again
  const synthetic = { uid: 'demo-1', workerName: 'Demo Worker 1', date: istToday(), orgId: null, areaPath: ['d1', 'b1'], synthetic: true };
  for (const [col, docId] of [['presence', 'demo-1'], ['routes', `demo-1_${istToday()}`], ['visits', 'demo-v1'], ['activities', 'demo-a1']]) {
    await seed(`${col}/${docId}`, synthetic);
    await assertSucceeds(getDocs(query(collection(a, col), where('synthetic', '==', true))));
    await assertSucceeds(deleteDoc(doc(a, `${col}/${docId}`)));
  }
  await seed('tasks/demo-t1', { ...synthetic, title: 'x' });
  await assertSucceeds(deleteDoc(doc(a, 'tasks/demo-t1')));
  await seed('visits/real-v1', { ...synthetic, uid: 'w1', synthetic: false });
  await assertFails(deleteDoc(doc(a, 'visits/real-v1')));                     // never a real record
});


// =============================================================== Village panchayat staff, photo attendance, messages
test('tasks for one job: only staff of that job can work on them', async () => {
  await seed('accounts/tk1', { email: 'tk1@x.in', status: 'active' });
  await seed('roleAssignments/tk1__worker', { uid: 'tk1', role: 'worker', areaIds: ['b1'], active: true, source: 'admin', grantedBy: 'adm', designation: 'thoomai_kavalar' });
  await seed('accounts/oht1', { email: 'oht1@x.in', status: 'active' });
  await seed('roleAssignments/oht1__worker', { uid: 'oht1', role: 'worker', areaIds: ['b1'], active: true, source: 'admin', grantedBy: 'adm', designation: 'oht_operator' });
  const zs = as('zs1', 'zs1@x.in').db;
  await assertSucceeds(setDoc(doc(zs, 'tasks/j1'), task({ forDesignation: 'thoomai_kavalar' })));
  await assertSucceeds(setDoc(doc(zs, 'tasks/j2'), task({ forDesignation: null })));                    // everyone
  await assertFails(setDoc(doc(zs, 'tasks/j3'), task({ forDesignation: 'chief_minister' })));           // not a job
  const start = { status: 'in_progress', updatedAt: serverTimestamp() };
  await assertFails(updateDoc(doc(as('oht1', 'oht1@x.in').db, 'tasks/j1'), start));                     // wrong job
  await assertFails(updateDoc(doc(as('w1', 'w1@x.in').db, 'tasks/j1'), start));                         // no job set
  await assertSucceeds(updateDoc(doc(as('tk1', 'tk1@x.in').db, 'tasks/j1'), start));
  await assertSucceeds(updateDoc(doc(as('oht1', 'oht1@x.in').db, 'tasks/j2'), start));                  // everyone's task
});

test('an administrator can never switch off their own administrator role', async () => {
  const a = admin();
  const off = writeBatch(a.db);
  off.update(doc(a.db, 'roleAssignments/adm__sys_admin'), { active: false, auditId: audit(off, a, 'roleAssignments/adm__sys_admin') });
  await assertFails(off.commit());
  const other = writeBatch(a.db);
  other.update(doc(a.db, 'roleAssignments/w1__worker'), { active: false, auditId: audit(other, a, 'roleAssignments/w1__worker') });
  await assertSucceeds(other.commit());
});

test('designations: prepared by the admin, copied exactly on first sign-in', async () => {
  const a = admin();
  await assertSucceeds(addPrereg(a, 'tk@x.in', { role: 'worker', designation: 'thoomai_kavalar', areaIds: ['b1'] }));
  await assertFails(addPrereg(a, 'bad@x.in', { role: 'worker', designation: 'chief_minister' }));
  await seed('preregistrations/sec@x.in', { email: 'sec@x.in', role: 'supervisor', designation: 'vp_secretary', areaIds: ['b1'], createdBy: 'adm' });
  const claimAs = (designation) => {
    const who = as('sec1', 'sec@x.in');
    const b = writeBatch(who.db);
    b.set(doc(who.db, 'accounts/sec1'), account('sec@x.in'));
    b.set(doc(who.db, 'roleAssignments/sec1__supervisor'), assignment('sec1', 'supervisor', {
      areaIds: ['b1'], source: 'preregistration', grantedBy: 'adm', designation,
      auditId: audit(b, who, 'roleAssignments/sec1__supervisor', 'account_claimed'),
    }));
    b.update(doc(who.db, 'preregistrations/sec@x.in'), { claimedBy: 'sec1', claimedAt: serverTimestamp() });
    return b.commit();
  };
  await assertFails(claimAs('bdo_block'));        // a different designation
  await assertSucceeds(claimAs('vp_secretary'));
});

test('habitation is an area level under the village panchayat', async () => {
  const a = admin();
  const b = writeBatch(a.db);
  b.set(doc(a.db, 'areas/h1'), { name: 'Habitation 1', level: 'habitation', parentId: 'p1', path: ['d1', 'b1', 'p1', 'h1'], provisional: true, auditId: audit(b, a, 'areas/h1') });
  await assertSucceeds(b.commit());
});

test('staff with a monitoring role mark their own attendance in their own area', async () => {
  await seed('roleAssignments/sup1__supervisor', { uid: 'sup1', role: 'supervisor', areaIds: ['b1'], active: true, source: 'admin', grantedBy: 'adm', designation: 'mnp' });
  await seed('accounts/sup1', { email: 'sup1@x.in', status: 'active', displayName: 'Sup One' });
  const s1 = as('sup1', 'sup1@x.in').db;
  const mine = (extra = {}) => ({ ...session('w1'), uid: 'sup1', workerName: 'Sup One', orgId: null, role: 'supervisor', designation: 'mnp', ...extra });
  await assertFails(setDoc(doc(s1, `attendanceSessions/sup1_${istToday()}`), mine({ designation: 'vp_secretary' })));  // not their designation
  await assertFails(setDoc(doc(s1, `attendanceSessions/sup1_${istToday()}`), mine({ role: 'officer' })));               // a role they do not hold
  await assertSucceeds(setDoc(doc(s1, `attendanceSessions/sup1_${istToday()}`), mine()));
  await assertSucceeds(getDoc(doc(as('col', 'col@x.in').db, `attendanceSessions/sup1_${istToday()}`)));
});

const punch = (uid, extra = {}) => ({
  uid, workerName: workerNames[uid] ?? '', role: 'worker', designation: 'thoomai_kavalar', date: istToday(), orgId: 'orgA',
  areaPath: ['d1', 'b1'], slot: '09:00', lat: 12.69, lng: 79.97, accuracy: 9, mocked: false, placement: 'inside', geofenceId: 'g1',
  status: 'verified', reasons: [], note: null, capturedAt: Timestamp.now(), createdAt: serverTimestamp(), synthetic: false, ...extra,
});
async function takePhoto(who, id, data, withPhoto = true) {
  const b = writeBatch(who);
  if (withPhoto) b.set(doc(who, `photoAttendancePhotos/${id}`), { uid: data.uid, jpeg: jpeg(), sizeBytes: 2000, createdAt: serverTimestamp() });
  b.set(doc(who, `photoAttendance/${id}`), data);
  return b.commit();
}

test('GPS photo attendance: own designation, photo required, seen by area officers', async () => {
  await seed('roleAssignments/w1__worker', { uid: 'w1', role: 'worker', areaIds: ['b1'], orgId: 'orgA', active: true, source: 'admin', grantedBy: 'adm', designation: 'thoomai_kavalar' });
  const w1 = as('w1', 'w1@x.in').db;
  await assertFails(takePhoto(w1, 'p0', punch('w1'), false));                                      // no photo
  await assertFails(takePhoto(w1, 'p1', punch('w1', { designation: 'vp_secretary' })));            // not their designation
  await assertFails(takePhoto(w1, 'p2', punch('w1', { workerName: 'Someone' })));                   // fake name
  await assertFails(takePhoto(w1, 'p3', punch('w1', { reasons: ['outside_area'] })));               // "verified" with a reason
  await assertFails(takePhoto(w1, 'p4', punch('w1', { geofenceId: 'g2', areaPath: ['d1', 'b2'] }))); // not their area
  await assertSucceeds(takePhoto(w1, 'p5', punch('w1')));
  await assertSucceeds(takePhoto(w1, 'p6', punch('w1', { geofenceId: null, placement: 'none', status: 'flagged', reasons: ['no_geofence'], areaPath: ['d1', 'b1'] })));
  await assertFails(takePhoto(w1, 'p7', punch('w1', { geofenceId: null, placement: 'none', status: 'flagged', reasons: ['no_geofence'], areaPath: [] })));  // must keep the home area
  await assertFails(updateDoc(doc(w1, 'photoAttendance/p5'), { status: 'verified' }));
  const sup1 = as('sup1', 'sup1@x.in').db;
  await assertSucceeds(getDocs(query(collection(sup1, 'photoAttendance'), where('areaPath', 'array-contains', 'b1'), where('date', '==', istToday()))));
  await assertSucceeds(getDoc(doc(sup1, 'photoAttendancePhotos/p5')));
  await assertFails(getDoc(doc(as('sup2', 'sup2@x.in').db, 'photoAttendancePhotos/p5')));
  await assertFails(getDoc(doc(as('w2', 'w2@x.in').db, 'photoAttendance/p5')));
});

test('messages: the district admin sends, every active account reads', async () => {
  const msg = (uid, extra = {}) => ({ title: 'Meeting', body: 'Block review at 4 pm', priority: 'normal', designations: [], roles: [],
    createdBy: uid, createdByName: 'Admin', createdAt: serverTimestamp(), ...extra });
  await assertSucceeds(setDoc(doc(admin().db, 'messages/m1'), msg('adm')));
  await assertFails(setDoc(doc(as('col', 'col@x.in').db, 'messages/m2'), msg('col')));
  await assertFails(setDoc(doc(as('w1', 'w1@x.in').db, 'messages/m3'), msg('w1')));
  await assertSucceeds(getDoc(doc(as('w1', 'w1@x.in').db, 'messages/m1')));
  await assertFails(getDoc(doc(as('dis', 'dis@x.in').db, 'messages/m1')));                       // disabled account
  await assertFails(updateDoc(doc(admin().db, 'messages/m1'), { body: 'changed' }));
});

test('deleting a role: administrator only, never their own, always recorded in the audit log', async () => {
  const granted = Timestamp.fromMillis(1700000000000);
  await seed('roleAssignments/w1__worker', { uid: 'w1', role: 'worker', areaIds: ['b1'], orgId: 'orgA', active: true, source: 'admin', grantedBy: 'adm', grantedAt: granted });
  await seed('roleAssignments/adm__sys_admin', { uid: 'adm', role: 'sys_admin', areaIds: [], active: true, source: 'bootstrap', grantedBy: 'adm', grantedAt: granted });
  const a = admin();
  const del = (who, id, auditId, target) => {
    const b = writeBatch(who.db);
    b.set(doc(who.db, `auditLog/${auditId}`), { actorUid: who.uid, actorEmail: who.email, action: 'role_deleted', target, details: '', at: serverTimestamp() });
    b.delete(doc(who.db, `roleAssignments/${id}`));
    return b.commit();
  };
  await assertFails(deleteDoc(doc(a.db, 'roleAssignments/w1__worker')));                                                    // no audit entry
  await assertFails(del(a, 'w1__worker', 'del_w1__worker_123', 'roleAssignments/w1__worker'));                             // wrong id
  await assertFails(del(a, 'w1__worker', 'del_w1__worker_1700000000000', 'roleAssignments/w2__worker'));                   // wrong target
  await assertFails(del(as('col', 'col@x.in'), 'w1__worker', 'del_w1__worker_1700000000000', 'roleAssignments/w1__worker')); // not the administrator
  await assertFails(del(a, 'adm__sys_admin', 'del_adm__sys_admin_1700000000000', 'roleAssignments/adm__sys_admin'));       // own role: never
  await assertSucceeds(del(a, 'w1__worker', 'del_w1__worker_1700000000000', 'roleAssignments/w1__worker'));
});

test('removing a signed-in person: administrator only', async () => {
  await seed('preregistrations/gone@x.in', { email: 'gone@x.in', role: 'worker', areaIds: [], orgId: 'orgA', createdBy: 'oa', claimedBy: 'g1' });
  await assertFails(deleteDoc(doc(as('oa', 'oa@firm-a.in').db, 'preregistrations/gone@x.in')));   // organisation admin: only before sign-in
  await assertFails(deleteDoc(doc(as('w1', 'w1@x.in').db, 'preregistrations/gone@x.in')));
  await assertSucceeds(deleteDoc(doc(admin().db, 'preregistrations/gone@x.in')));
});

test('cleaning zones: set by the administrator inside a real street boundary, audited', async () => {
  const a = admin();
  const zone = (who, id, data) => { const b = writeBatch(who.db); b.set(doc(who.db, `cleaningZones/${id}`), { ...data, auditId: audit(b, who, `cleaningZones/${id}`) }); return b.commit(); };
  const ok = { name: 'Sri Ram Nagar Zone 1', streetFenceId: 'g1', areaPath: ['d1', 'b1'], center: new GeoPoint(12.69, 79.97), radiusM: 25, order: 0 };
  await assertSucceeds(zone(a, 'z1', ok));
  await assertFails(zone(a, 'z2', { ...ok, areaPath: ['d1', 'b2'] }));          // not the street's area
  await assertFails(zone(a, 'z3', { ...ok, radiusM: 500 }));
  await assertFails(zone(as('zs1', 'zs1@x.in'), 'z4', ok));                       // only the administrator
  await assertSucceeds(getDoc(doc(as('w1', 'w1@x.in').db, 'cleaningZones/z1')));
});

test('street visits: zones reached are added during the visit, never removed; check-out once', async () => {
  const w1 = as('w1', 'w1@x.in').db;
  const visit = { uid: 'w1', workerName: 'Worker One', date: istToday(), orgId: 'orgA', areaPath: ['d1', 'b1'], geofenceId: 'g1',
    geofenceName: 'Sri Ram Nagar', enteredAt: Timestamp.fromMillis(Date.now() - 1980000), exitedAt: null, durationMin: null,
    createdAt: serverTimestamp(), closedAt: null, synthetic: false, zonesTotal: 8, zonesDone: [] };
  await assertFails(setDoc(doc(w1, 'visits/s0'), { ...visit, zonesDone: ['z1'] }));                      // zones start empty
  await assertSucceeds(setDoc(doc(w1, 'visits/s1'), visit));
  await assertSucceeds(updateDoc(doc(w1, 'visits/s1'), { zonesDone: ['z1', 'z2'], updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(w1, 'visits/s1'), { zonesDone: ['z1'], updatedAt: serverTimestamp() }));        // never removed
  await assertFails(updateDoc(doc(w1, 'visits/s1'), { zonesDone: ['z1', 'z2', 'z3'], enteredAt: Timestamp.now(), updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(w1, 'visits/s1'), { zonesDone: ['z1', 'z2', 'z3'], exitedAt: Timestamp.now(), durationMin: 33, closedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(w1, 'visits/s1'), { zonesDone: ['z1', 'z2', 'z3', 'z4'], updatedAt: serverTimestamp() }));  // after check-out: nothing
  await assertSucceeds(getDoc(doc(as('sup1', 'sup1@x.in').db, 'visits/s1')));
});

test('demonstration simulation: the administrator may update synthetic visits only', async () => {
  await seed('visits/sim1', { uid: 'demo-s01', workerName: 'Sample', date: istToday(), areaPath: ['d1', 'b1'], geofenceId: 'g1',
    enteredAt: Timestamp.now(), exitedAt: null, zonesDone: [], synthetic: true });
  await seed('visits/real1', { uid: 'w1', workerName: 'Worker One', date: istToday(), areaPath: ['d1', 'b1'], geofenceId: 'g1',
    enteredAt: Timestamp.now(), exitedAt: null, zonesDone: [], synthetic: false });
  const a = admin().db;
  await assertSucceeds(updateDoc(doc(a, 'visits/sim1'), { zonesDone: ['z1'], synthetic: true }));
  await assertFails(updateDoc(doc(a, 'visits/real1'), { zonesDone: ['z1'] }));                 // never a real worker's visit
  await assertFails(updateDoc(doc(a, 'visits/sim1'), { synthetic: false }));                   // cannot turn demo into "real"
  await assertFails(updateDoc(doc(as('w1', 'w1@x.in').db, 'visits/sim1'), { zonesDone: ['z2'], synthetic: true }));
});

test('removing demo / sample data: only demo- / smp- areas and boundaries, only by the administrator', async () => {
  await seed('areas/demo-district', { name: 'Demo District', level: 'district', parentId: null, path: ['demo-district'] });
  await seed('areas/smp-block', { name: 'Sample block', level: 'block', parentId: 'demo-district', path: ['demo-district', 'smp-block'] });
  await seed('areas/realUnderDemo', { name: 'Test Habitation', level: 'habitation', parentId: 'demo-district', path: ['demo-district', 'realUnderDemo'] });
  await seed('geofences/demo-fence-1', { name: 'Demo street', areaId: 'demo-district', areaPath: ['demo-district'], kind: 'circle' });
  await seed('geofences/realFenceUnderDemo', { name: 'Test street', areaId: 'realUnderDemo', areaPath: ['demo-district', 'realUnderDemo'], kind: 'circle' });
  await seed('geofences/realFence', { name: 'Real street', areaId: 'b1', areaPath: ['d1', 'b1'], kind: 'circle' });
  const a = admin().db;
  await assertFails(deleteDoc(doc(as('col', 'col@x.in').db, 'areas/smp-block')));       // only the administrator
  await assertFails(deleteDoc(doc(a, 'areas/b1')));                                    // a real area: never
  await assertFails(deleteDoc(doc(a, 'geofences/realFence')));                         // a real boundary: never
  await assertSucceeds(deleteDoc(doc(a, 'geofences/demo-fence-1')));
  await assertSucceeds(deleteDoc(doc(a, 'geofences/realFenceUnderDemo')));             // inside the demo district
  await assertSucceeds(deleteDoc(doc(a, 'areas/realUnderDemo')));
  await assertSucceeds(deleteDoc(doc(a, 'areas/smp-block')));
  await assertSucceeds(deleteDoc(doc(a, 'areas/demo-district')));
});

test('zone visits: check-in at a zone of an own street, check-out once, proof photo linked once (own report only)', async () => {
  await seed('cleaningZones/zA', { name: 'Test Zone 1', streetFenceId: 'g1', areaPath: ['d1', 'b1'], center: new GeoPoint(12.69, 79.97), radiusM: 25, order: 0 });
  await seed('cleaningZones/zB', { name: 'Other street zone', streetFenceId: 'g2', areaPath: ['d1', 'b2'], center: new GeoPoint(12.70, 79.98), radiusM: 25, order: 0 });
  await seed('activities/actW1', { uid: 'w1', workerName: 'Worker One', date: istToday(), areaPath: ['d1', 'b1'], status: 'submitted' });
  await seed('activities/actW2', { uid: 'w2', workerName: 'Worker Two', date: istToday(), areaPath: ['d1', 'b2'], status: 'submitted' });
  const w1 = as('w1', 'w1@x.in').db;
  const zv = (extra = {}) => ({ uid: 'w1', workerName: 'Worker One', date: istToday(), orgId: 'orgA', areaPath: ['d1', 'b1'],
    visitId: 'v1', geofenceId: 'g1', geofenceName: 'Test fence 1', zoneId: 'zA', zoneName: 'Test Zone 1', zoneOrder: 0,
    enteredAt: Timestamp.fromMillis(Date.now() - 900000), exitedAt: null, durationMin: null, proofActivityId: null,
    createdAt: serverTimestamp(), closedAt: null, synthetic: false, ...extra });
  await assertFails(setDoc(doc(w1, 'zoneVisits/x0'), zv({ zoneId: 'zB' })));                                  // zone of another street
  await assertFails(setDoc(doc(w1, 'zoneVisits/x0'), zv({ geofenceId: 'g2', areaPath: ['d1', 'b2'], zoneId: 'zB' }))); // not their area
  await assertFails(setDoc(doc(w1, 'zoneVisits/x0'), zv({ proofActivityId: 'actW1' })));                     // proof comes later
  await assertSucceeds(setDoc(doc(w1, 'zoneVisits/z1'), zv()));
  await assertFails(updateDoc(doc(w1, 'zoneVisits/z1'), { enteredAt: Timestamp.now() }));                      // entry never changes
  await assertFails(updateDoc(doc(w1, 'zoneVisits/z1'), { proofActivityId: 'actW2' }));                       // someone else's report
  await assertSucceeds(updateDoc(doc(w1, 'zoneVisits/z1'), { proofActivityId: 'actW1' }));
  await assertFails(updateDoc(doc(w1, 'zoneVisits/z1'), { proofActivityId: 'actW1x' }));                      // linked once
  await assertSucceeds(updateDoc(doc(w1, 'zoneVisits/z1'), { exitedAt: Timestamp.now(), durationMin: 15, closedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(w1, 'zoneVisits/z1'), { exitedAt: Timestamp.now(), durationMin: 16, closedAt: serverTimestamp() })); // once
  await assertSucceeds(getDocs(query(collection(as('sup1', 'sup1@x.in').db, 'zoneVisits'), where('areaPath', 'array-contains', 'b1'), where('date', '==', istToday()))));
  await assertSucceeds(getDoc(doc(as('col', 'col@x.in').db, 'zoneVisits/z1')));
  await assertFails(getDoc(doc(as('sup2', 'sup2@x.in').db, 'zoneVisits/z1')));
  await assertFails(getDoc(doc(as('w2', 'w2@x.in').db, 'zoneVisits/z1')));
});

test('settings: camera-only-inside-a-zone switch is a yes/no set by the administrator', async () => {
  const a = admin();
  const save = (who, data) => { const b = writeBatch(who.db); b.set(doc(who.db, 'config/app'), { ...data, auditId: audit(b, who, 'config/app') }); return b.commit(); };
  await assertSucceeds(save(a, { zonePhotoOnly: true }));
  await assertFails(save(a, { zonePhotoOnly: 'yes' }));
  await assertFails(save(as('col', 'col@x.in'), { zonePhotoOnly: false }));
});

test('VP Secretaries (supervisors) map streets, street boundaries and cleaning zones in their own areas only', async () => {
  const sup = as('sup1', 'sup1@x.in');                  // supervisor of b1
  const write = (who, path, data) => { const b = writeBatch(who.db); b.set(doc(who.db, path), { ...data, auditId: audit(b, who, path) }); return b.commit(); };
  const street = { name: 'Sri Ram Nagar', level: 'location', parentId: 'b1', path: ['d1', 'b1', 'st1'], provisional: true };
  await assertFails(write(sup, 'areas/p9', { name: 'New panchayat', level: 'panchayat', parentId: 'b1', path: ['d1', 'b1', 'p9'], provisional: true })); // streets only
  await assertFails(write(sup, 'areas/st2', { ...street, parentId: 'b2', path: ['d1', 'b2', 'st2'] }));                // not their area
  await assertFails(write(as('w1', 'w1@x.in'), 'areas/st1', street));                                                   // workers: no
  await assertSucceeds(write(sup, 'areas/st1', street));
  const ring = [new GeoPoint(12.690, 79.970), new GeoPoint(12.691, 79.970), new GeoPoint(12.691, 79.972), new GeoPoint(12.690, 79.972)];
  await assertFails(write(sup, 'geofences/fb1', { name: 'Block boundary', areaId: 'b1', areaPath: ['d1', 'b1'], kind: 'polygon', ring, provisional: true })); // official boundary: admin only
  await assertSucceeds(write(sup, 'geofences/fst1', { name: 'Sri Ram Nagar', areaId: 'st1', areaPath: ['d1', 'b1', 'st1'], kind: 'polygon', ring, provisional: true }));
  const zone = { name: 'Sri Ram Nagar Zone 1', streetFenceId: 'fst1', areaPath: ['d1', 'b1', 'st1'], center: new GeoPoint(12.6905, 79.971), radiusM: 20, order: 0 };
  await assertSucceeds(write(sup, 'cleaningZones/zs1', zone));
  await assertFails(write(as('sup2', 'sup2@x.in'), 'cleaningZones/zs2', zone));                                        // another panchayat's supervisor
  await assertFails(deleteDoc(doc(as('sup2', 'sup2@x.in').db, 'cleaningZones/zs1')));
  await assertSucceeds(deleteDoc(doc(sup.db, 'cleaningZones/zs1')));
});

// ============================================== attendance corrections & escalations
// New users (so earlier tests are unaffected): sv1 supervisor / of1 officer / zn1 zonal / oa3 org admin
// (all over block b1), of2 officer of block b2, co1 collector.
beforeEach(async () => {
  const ra = (uid, role, extra = {}) => ({ uid, role, areaIds: [], active: true, source: 'admin', grantedBy: 'adm', ...extra });
  const person = async (uid, role, name, extra = {}) => {
    await seed(`accounts/${uid}`, { email: `${uid}@x.in`, status: 'active', displayName: name });
    await seed(`roleAssignments/${uid}__${role}`, ra(uid, role, extra));
  };
  await person('sv1', 'supervisor', 'Super One', { areaIds: ['b1'] });
  await person('of1', 'officer', 'AD One', { areaIds: ['b1'] });
  await person('of2', 'officer', 'AD Two', { areaIds: ['b2'] });
  await person('zn1', 'zonal_secretary', 'Zonal Uno', { areaIds: ['b1'] });
  await person('co1', 'collector', 'Collector One', { areaIds: ['d1'] });
  await person('oa3', 'org_admin', 'Org Admin', { orgId: 'orgA' });
});

const istAt = (offsetDays, h, m = 0) => {
  const [y, mo, d] = istToday(offsetDays).split('-').map(Number);
  return Timestamp.fromMillis(Date.UTC(y, mo - 1, d, h, m) - 330 * 60 * 1000);
};
const person = { w1: 'Worker One', sv1: 'Super One', of1: 'AD One', of2: 'AD Two', zn1: 'Zonal Uno', co1: 'Collector One', oa3: 'Org Admin' };
const user = (uid) => as(uid, `${uid}@x.in`);

const correction = (uid, extra = {}) => ({
  uid, workerName: person[uid] ?? '', role: 'worker', designation: null, date: istToday(1), orgId: 'orgA', areaPath: ['d1', 'b1'],
  kind: 'missed_check_in', reason: 'My phone was switched off at the gate',
  requestedCheckIn: istAt(1, 9, 5), requestedCheckOut: null, status: 'pending', createdAt: serverTimestamp(), ...extra,
});
const cid = (uid, n = 1, offset = 1) => `${uid}_${istToday(offset)}_${n}`;
const decide = (who, id, data = {}) => updateDoc(doc(who.db, `correctionRequests/${id}`), {
  status: 'approved', reviewNote: '', reviewedBy: who.uid, reviewedByName: person[who.uid] ?? '', reviewedAt: serverTimestamp(), ...data,
});

test('corrections: a person requests a fix for their OWN last 7 days; honest, bounded, never pre-approved', async () => {
  const w = user('w1');
  const put = (id, data) => setDoc(doc(w.db, `correctionRequests/${id}`), data);
  await assertFails(put(cid('w1'), correction('w1', { status: 'approved' })));                        // not pre-approved
  await assertFails(put(cid('w1'), correction('w1', { requestedCheckIn: null })));                    // "missed check-in" needs the time
  await assertFails(put(cid('w1'), correction('w1', { reason: 'late' })));                            // reason too short
  await assertFails(put(cid('w1'), correction('w1', { requestedCheckIn: istAt(2, 9) })));             // time on another day
  await assertFails(put(cid('w1'), correction('w1', { kind: 'missed_check_out', requestedCheckIn: null, requestedCheckOut: istAt(0, 23, 59) }))); // wrong day / future
  await assertFails(put(cid('w1'), correction('w1', { requestedCheckOut: istAt(1, 8, 0) })));         // out before in
  await assertFails(put(cid('w1'), correction('w1', { date: istToday(8) })));                         // older than 7 days
  await assertFails(put(`w1_${istToday(8)}_1`, correction('w1', { date: istToday(8), requestedCheckIn: istAt(8, 9) })));
  await assertFails(put(cid('w1', 4), correction('w1')));                                             // at most 3 per day
  await assertFails(put(cid('w1'), correction('w1', { workerName: 'Someone Else' })));                // fake name
  await assertFails(put(cid('w1'), correction('w1', { role: 'officer' })));                           // not a requester role
  await assertFails(put(cid('w1'), correction('w1', { areaPath: ['d1', 'b2'] })));                    // not their area
  await assertFails(put(cid('w1'), correction('w1', { orgId: 'orgB' })));                             // other organisation
  await assertFails(setDoc(doc(user('w2').db, `correctionRequests/${cid('w1')}`), correction('w1')));  // someone else's id and uid
  await assertSucceeds(put(cid('w1'), correction('w1')));
  await assertSucceeds(put(cid('w1', 2), correction('w1', { kind: 'wrong_time', requestedCheckIn: null, requestedCheckOut: istAt(1, 17, 30) })));
  // A supervisor (VP Secretary / MNP) asks for their own.
  await assertSucceeds(setDoc(doc(user('sv1').db, `correctionRequests/${cid('sv1')}`),
    correction('sv1', { role: 'supervisor', orgId: null })));
});

test('corrections: the area of an existing attendance record is used; officers and the person read, others do not', async () => {
  await seed(`attendanceSessions/w1_${istToday(1)}`, { uid: 'w1', date: istToday(1), areaPath: ['d1', 'b1', 'p1'], orgId: 'orgA', checkIn: { status: 'flagged' } });
  const w = user('w1');
  await assertFails(setDoc(doc(w.db, `correctionRequests/${cid('w1')}`), correction('w1')));          // path differs from the day's record
  await assertSucceeds(setDoc(doc(w.db, `correctionRequests/${cid('w1')}`), correction('w1', { areaPath: ['d1', 'b1', 'p1'] })));
  for (const who of ['w1', 'of1', 'zn1', 'sv1', 'co1', 'oa3']) await assertSucceeds(getDoc(doc(user(who).db, `correctionRequests/${cid('w1')}`)));
  for (const who of ['w2', 'of2']) await assertFails(getDoc(doc(user(who).db, `correctionRequests/${cid('w1')}`)));
  await assertFails(getDoc(doc(as('sup2', 'sup2@x.in').db, `correctionRequests/${cid('w1')}`)));     // supervisor of another block
  await assertSucceeds(getDocs(query(collection(user('of1').db, 'correctionRequests'), where('areaPath', 'array-contains', 'b1'))));
  await assertFails(getDocs(query(collection(user('of2').db, 'correctionRequests'), where('areaPath', 'array-contains', 'b1'))));
});

test('corrections: only an officer / Zonal Secretary of the area decides, once; a rejection needs a reason; the person may withdraw', async () => {
  for (const id of ['w1_a', 'w1_b', 'w1_c', 'w1_d']) await seed(`correctionRequests/${id}`, { ...correction('w1'), createdAt: Timestamp.now() });
  await assertFails(decide(user('w1'), 'w1_a'));                                                      // never on their own request
  await assertFails(decide(user('sv1'), 'w1_a'));                                                     // supervisors request, they do not decide
  await assertFails(decide(user('of2'), 'w1_a'));                                                     // officer of another block
  await assertFails(decide(user('co1'), 'w1_a'));                                                     // the Collector monitors only
  await assertFails(decide(user('oa3'), 'w1_a'));
  await assertFails(decide(user('of1'), 'w1_a', { reviewedBy: 'zn1' }));                              // fake reviewer
  await assertFails(decide(user('of1'), 'w1_a', { reviewedByName: 'The Collector' }));                // fake name
  await assertFails(decide(user('of1'), 'w1_a', { status: 'pending' }));
  await assertFails(decide(user('of1'), 'w1_a', { reason: 'I changed the reason' }));                 // the request itself never changes
  await assertFails(decide(user('of1'), 'w1_a', { status: 'rejected', reviewNote: '' }));             // rejection needs a reason
  await assertSucceeds(decide(user('of1'), 'w1_a'));
  await assertFails(decide(user('zn1'), 'w1_a'));                                                     // decided once
  await assertSucceeds(decide(user('zn1'), 'w1_b', { status: 'rejected', reviewNote: 'Camera shows you were absent' }));
  await assertFails(updateDoc(doc(user('w1').db, 'correctionRequests/w1_a'), { status: 'withdrawn', withdrawnAt: serverTimestamp() })); // too late
  await assertSucceeds(updateDoc(doc(user('w1').db, 'correctionRequests/w1_c'), { status: 'withdrawn', withdrawnAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(user('w2').db, 'correctionRequests/w1_d'), { status: 'withdrawn', withdrawnAt: serverTimestamp() })); // not theirs
  await assertFails(deleteDoc(doc(user('w1').db, 'correctionRequests/w1_d')));
  await assertFails(deleteDoc(doc(user('of1').db, 'correctionRequests/w1_d')));
});

test('corrections: on approval the same batch stamps the agreed times on the day\'s record, once, never rewriting the check-in', async () => {
  const sid = `w1_${istToday(1)}`;
  await seed(`attendanceSessions/${sid}`, { uid: 'w1', date: istToday(1), areaPath: ['d1', 'b1'], orgId: 'orgA', checkIn: { status: 'flagged', late: true } });
  await seed('correctionRequests/r1', { ...correction('w1', { requestedCheckOut: istAt(1, 17, 30) }), createdAt: Timestamp.now() });
  const of = user('of1');
  const stamp = (extra = {}) => ({
    correction: { requestId: 'r1', checkInAt: istAt(1, 9, 5), checkOutAt: istAt(1, 17, 30), approvedBy: 'of1', approvedAt: serverTimestamp(), ...extra },
    updatedAt: serverTimestamp(),
  });
  const approveWith = (stampData, approve = true) => {
    const b = writeBatch(of.db);
    if (approve) b.update(doc(of.db, 'correctionRequests/r1'), {
      status: 'approved', reviewNote: '', reviewedBy: 'of1', reviewedByName: 'AD One', reviewedAt: serverTimestamp(),
    });
    b.update(doc(of.db, `attendanceSessions/${sid}`), stampData);
    return b.commit();
  };
  await assertFails(approveWith(stamp(), false));                                                     // stamp without approving the request
  await assertFails(approveWith(stamp({ checkInAt: istAt(1, 7, 0) })));                               // times differ from what was agreed
  await assertFails(approveWith(stamp({ approvedBy: 'zn1' })));
  await assertFails(approveWith({ ...stamp(), 'checkIn.status': 'verified' }));                       // the check-in is never rewritten
  await assertFails(updateDoc(doc(user('w1').db, `attendanceSessions/${sid}`), stamp()));            // the person cannot stamp their own
  await assertFails(updateDoc(doc(user('sv1').db, `attendanceSessions/${sid}`), stamp({ approvedBy: 'sv1' }))); // supervisors cannot
  await assertSucceeds(approveWith(stamp()));
  await assertFails(approveWith(stamp()));                                                            // once
});

// ------------------------------------------------------------------ escalations
const esc = (uid, extra = {}) => ({
  kind: 'overdue_task', title: 'Street not swept for three days', note: 'Please look into it', areaPath: ['d1', 'b1'], orgId: 'orgA',
  refCollection: null, refId: null, level: 'supervisor', status: 'open', date: istToday(), raisedBy: uid, raisedByName: person[uid] ?? '',
  raisedByRole: 'worker', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...extra,
});
const eid = (uid, n = 1) => `${uid}_${istToday()}_${n}`;
const seedEsc = (id, extra = {}) => seed(`escalations/${id}`, { ...esc('w1'), createdAt: Timestamp.now(), updatedAt: Timestamp.now(), ...extra });
const raise = (who, id, data) => setDoc(doc(who.db, `escalations/${id}`), data);
const act = (who, id, data) => updateDoc(doc(who.db, `escalations/${id}`), {
  updatedAt: serverTimestamp(), handledBy: who.uid, handledByName: person[who.uid] ?? '', ...data,
});

test('escalations: raised only upwards, only about the raiser\'s own scope; at most 5 a day', async () => {
  const w = user('w1');
  await assertFails(raise(w, eid('w1'), esc('w1', { level: 'worker' })));                             // not a level
  await assertFails(raise(w, eid('w1', 6), esc('w1')));                                               // at most 5 a day
  await assertFails(raise(w, eid('w1'), esc('w1', { kind: 'gossip' })));
  await assertFails(raise(w, eid('w1'), esc('w1', { status: 'resolved' })));
  await assertFails(raise(w, eid('w1'), esc('w1', { title: '' })));
  await assertFails(raise(w, eid('w1'), esc('w1', { raisedByName: 'The Collector' })));
  await assertFails(raise(w, eid('w1'), esc('w1', { areaPath: ['d1', 'b2'] })));                      // not their area
  await assertFails(raise(w, eid('w1'), esc('w1', { orgId: 'orgB' })));
  await assertFails(raise(user('w2'), eid('w2'), esc('w2', { orgId: 'orgB' })));                      // a worker with no area cannot target one
  await assertFails(raise(w, `w2_${istToday()}_1`, esc('w1')));                                       // someone else's id
  await assertSucceeds(raise(w, eid('w1'), esc('w1')));
  await assertSucceeds(raise(w, eid('w1', 2), esc('w1', { level: 'officer', kind: 'safety' })));      // a worker may go straight to the AD
  // Officers only upwards.
  const sv = user('sv1');
  const up = (level, role = 'supervisor', extra = {}) => esc('sv1', { level, raisedByRole: role, orgId: null, ...extra });
  await assertFails(raise(sv, eid('sv1'), up('supervisor')));                                         // same level
  await assertSucceeds(raise(sv, eid('sv1'), up('zonal_secretary')));
  await assertFails(raise(user('zn1'), eid('zn1'), { ...up('zonal_secretary', 'zonal_secretary'), raisedBy: 'zn1', raisedByName: 'Zonal Uno' }));
  await assertSucceeds(raise(user('zn1'), eid('zn1'), { ...up('officer', 'zonal_secretary'), raisedBy: 'zn1', raisedByName: 'Zonal Uno' }));
  await assertFails(raise(user('of1'), eid('of1'), { ...up('officer', 'officer'), raisedBy: 'of1', raisedByName: 'AD One' }));
  await assertSucceeds(raise(user('of1'), eid('of1'), { ...up('collector', 'officer'), raisedBy: 'of1', raisedByName: 'AD One' }));
  await assertFails(raise(user('co1'), eid('co1'), { ...up('collector', 'collector'), raisedBy: 'co1', raisedByName: 'Collector One' })); // the top of the chain
  await assertFails(raise(user('of2'), eid('of2'), { ...up('collector', 'officer'), raisedBy: 'of2', raisedByName: 'AD Two' }));  // area b1 is not theirs
});

test('escalations: a record it points to must exist in the same area and belong to the raiser\'s scope', async () => {
  await seed('activities/act1', { uid: 'w1', areaPath: ['d1', 'b1'], orgId: 'orgA' });
  await seed('activities/act2', { uid: 'w2', areaPath: ['d1', 'b1'], orgId: 'orgB' });
  await seed('tasks/t9', { areaPath: ['d1', 'b1'], title: 'x' });
  const w = user('w1');
  await assertSucceeds(raise(w, eid('w1'), esc('w1', { refCollection: 'activities', refId: 'act1' })));
  await assertFails(raise(w, eid('w1', 2), esc('w1', { refCollection: 'activities', refId: 'act2' })));      // another person's record
  await assertSucceeds(raise(w, eid('w1', 3), esc('w1', { refCollection: 'tasks', refId: 't9' })));            // a task in their area
  await assertFails(raise(w, eid('w1', 4), esc('w1', { refCollection: 'activities', refId: 'act1', areaPath: ['d1', 'b2'] }))); // area differs from the record
  await assertFails(raise(w, eid('w1', 5), esc('w1', { refCollection: 'auditLog', refId: 'x' })));            // only known collections
  // Organisation admin: only records of their own organisation, always with a record.
  const oa = user('oa3');
  const org = (extra = {}) => ({ ...esc('oa3'), raisedByRole: 'org_admin', level: 'officer', ...extra });
  await assertFails(raise(oa, eid('oa3'), org()));                                                       // no record
  await assertFails(raise(oa, eid('oa3'), org({ refCollection: 'activities', refId: 'act2' })));          // orgB's record
  await assertSucceeds(raise(oa, eid('oa3'), org({ refCollection: 'activities', refId: 'act1' })));
  // An officer: a record inside their own areas only.
  await assertSucceeds(raise(user('zn1'), eid('zn1'), { ...esc('zn1'), raisedByRole: 'zonal_secretary', raisedByName: 'Zonal Uno', orgId: null,
    level: 'officer', refCollection: 'activities', refId: 'act2' }));
  await assertFails(raise(user('of2'), eid('of2'), { ...esc('of2'), raisedByRole: 'officer', raisedByName: 'AD Two', orgId: null,
    level: 'collector', refCollection: 'activities', refId: 'act2' }));
});

test('escalations: each level sees what waits at ITS level in its areas, the Collector all, the raiser their own', async () => {
  await seedEsc('e_sup', { level: 'supervisor' });
  await seedEsc('e_zon', { level: 'zonal_secretary' });
  await seedEsc('e_off', { level: 'officer' });
  const area = (who, level) => getDocs(query(collection(user(who).db, 'escalations'), where('areaPath', 'array-contains', 'b1'), where('level', '==', level)));
  await assertSucceeds(area('sv1', 'supervisor'));
  await assertFails(area('sv1', 'zonal_secretary'));                                                     // not yet at their level
  await assertSucceeds(area('zn1', 'zonal_secretary'));
  await assertFails(area('zn1', 'officer'));
  await assertSucceeds(area('of1', 'officer'));
  await assertFails(area('of2', 'officer'));                                                             // another block
  await assertFails(area('sup2', 'supervisor'));
  await assertSucceeds(getDoc(doc(user('sv1').db, 'escalations/e_sup')));
  await assertFails(getDoc(doc(user('sv1').db, 'escalations/e_off')));
  await assertSucceeds(getDocs(collection(user('co1').db, 'escalations')));                              // the Collector: everything
  await assertSucceeds(getDocs(collection(as('aud', 'aud@x.in').db, 'escalations')));                    // auditors: history
  await assertSucceeds(getDocs(query(collection(user('w1').db, 'escalations'), where('raisedBy', '==', 'w1'))));
  await assertSucceeds(getDoc(doc(user('w1').db, 'escalations/e_off')));                                 // the raiser follows it up the chain
  await assertFails(getDoc(doc(user('w2').db, 'escalations/e_off')));
  await assertSucceeds(getDocs(query(collection(user('oa3').db, 'escalations'), where('orgId', '==', 'orgA'))));
  await assertFails(getDocs(query(collection(user('oa3').db, 'escalations'), where('orgId', '==', 'orgB'))));
  await assertFails(getDocs(collection(user('w1').db, 'escalations')));                                  // no unfiltered listing for staff
  await assertFails(getDocs(collection(admin().db, 'escalations')));                                     // the System administrator sees no operations
});

test('escalations: the person at the current level acknowledges, resolves with a note, or passes it up; never down; never their own', async () => {
  await seedEsc('e1', { level: 'supervisor' });
  const sv = user('sv1');
  await assertFails(act(user('zn1'), 'e1', { status: 'acknowledged' }));                                 // not at the zonal level yet
  await assertFails(act(user('w1'), 'e1', { status: 'acknowledged' }));                                  // the raiser cannot handle their own
  await assertFails(act(sv, 'e1', { status: 'acknowledged', handledByName: 'Someone Else' }));
  await assertFails(act(sv, 'e1', { status: 'acknowledged', title: 'Renamed' }));                        // the content never changes
  await assertSucceeds(act(sv, 'e1', { status: 'acknowledged' }));
  await assertFails(act(sv, 'e1', { status: 'resolved' }));                                              // a note is required
  await assertFails(act(sv, 'e1', { status: 'resolved', handlerNote: 'Done', resolvedAt: Timestamp.now() })); // server time only
  await assertFails(act(sv, 'e1', { status: 'open', level: 'supervisor', handlerNote: 'Back' }));         // not upwards
  await assertFails(act(sv, 'e1', { status: 'open', level: 'worker', handlerNote: 'Down' }));
  await assertFails(act(sv, 'e1', { status: 'open', level: 'zonal_secretary' }));                        // passing up needs a note
  await assertSucceeds(act(sv, 'e1', { status: 'open', level: 'zonal_secretary', handlerNote: 'Needs the zonal team: road is blocked' }));
  await assertFails(act(sv, 'e1', { status: 'acknowledged' }));                                          // no longer theirs
  await assertSucceeds(act(user('zn1'), 'e1', { status: 'acknowledged' }));
  await assertSucceeds(act(user('zn1'), 'e1', { status: 'resolved', handlerNote: 'Cleared by the panchayat', resolvedAt: serverTimestamp() }));
  await assertFails(act(user('co1'), 'e1', { status: 'acknowledged' }));                                 // closed for good
  await assertFails(deleteDoc(doc(user('co1').db, 'escalations/e1')));
  // The Collector may act at any level.
  await seedEsc('e2', { level: 'officer' });
  await assertSucceeds(act(user('co1'), 'e2', { status: 'resolved', handlerNote: 'Taken up with the Collector', resolvedAt: serverTimestamp() }));
  // The raiser withdraws while it is open; nobody else can.
  await seedEsc('e3', { level: 'officer' });
  await assertFails(updateDoc(doc(user('w2').db, 'escalations/e3'), { status: 'withdrawn', updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(user('w1').db, 'escalations/e3'), { status: 'withdrawn', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(user('w1').db, 'escalations/e2'), { status: 'withdrawn', updatedAt: serverTimestamp() })); // already resolved
});

// ======================================================= sign-in by SMS code (mobile number)
// A phone sign-in token has phone_number and no e-mail. The person's pre-registration is filed
// under their number written +91XXXXXXXXXX (the "email" field holds the sign-in ID).
const asPhone = (uid, phone) => {
  const c = env.authenticatedContext(uid, { phone_number: phone });
  let db;
  return { uid, phone, get db() { return (db ??= c.firestore()); } };
};
const phoneAccount = (phone, extra = {}) => ({
  email: null, phone, displayName: 'Field Worker', status: 'active', createdAt: serverTimestamp(), orgId: null, employeeId: null, ...extra,
});
async function claimByPhone(who, { role = 'worker', areaIds = ['b1'], grantedBy = 'adm', accountData = phoneAccount(who.phone) } = {}) {
  const b = writeBatch(who.db);
  const id = `${who.uid}__${role}`;
  b.set(doc(who.db, `accounts/${who.uid}`), accountData);
  b.set(doc(who.db, `roleAssignments/${id}`), assignment(who.uid, role, {
    areaIds, designation: 'thoomai_kavalar', source: 'preregistration', grantedBy, auditId: audit(b, { uid: who.uid, email: null, db: who.db }, `roleAssignments/${id}`, 'account_claimed'),
  }));
  b.update(doc(who.db, `preregistrations/${who.phone}`), { claimedBy: who.uid, claimedAt: serverTimestamp() });
  return b.commit();
}
const prepareByPhone = (who, key, extra = {}, withAudit = true) => {
  const b = writeBatch(who.db);
  const data = { email: key, role: 'worker', areaIds: ['b1'], designation: 'thoomai_kavalar', createdBy: who.uid, createdAt: serverTimestamp(), ...extra };
  if (withAudit) data.auditId = audit(b, who, `preregistrations/${key}`, 'person_added');
  b.set(doc(who.db, `preregistrations/${key}`), data);
  return b.commit();
};

test('mobile sign-in: the administrator prepares a person by number; only a well-formed +91 number is accepted', async () => {
  await assertSucceeds(prepareByPhone(admin(), '+919000000001'));
  await assertFails(prepareByPhone(admin(), '9000000002'));                       // no +91
  await assertFails(prepareByPhone(admin(), '+9190000000'));                      // too short
  await assertFails(prepareByPhone(admin(), '+9190000000012'));                   // too long
  await assertFails(prepareByPhone(admin(), '+919000000003', {}, false));         // no audit entry
  await assertFails(prepareByPhone(as('w1', 'w1@x.in'), '+919000000004'));        // workers cannot add people
  await assertFails(prepareByPhone(admin(), 'not an id'));
});

test('mobile sign-in: a person gets exactly what was prepared for their verified number, once', async () => {
  await seed('preregistrations/+919000000001', { email: '+919000000001', role: 'worker', areaIds: ['b1'], designation: 'thoomai_kavalar', createdBy: 'adm' });
  const p = asPhone('ph1', '+919000000001');
  await assertFails(claimByPhone(p, { role: 'supervisor' }));                      // different role
  await assertFails(claimByPhone(p, { areaIds: ['d1'] }));                         // wider area
  await assertFails(claimByPhone(p, { accountData: phoneAccount('+919000000009') }));       // account with someone else's number
  await assertFails(claimByPhone(p, { accountData: phoneAccount(p.phone, { email: 'x@y.in' }) })); // invented e-mail
  await assertFails(claimByPhone(asPhone('ph2', '+919000000002')));               // that number was not prepared
  await assertSucceeds(claimByPhone(p));
  await assertFails(claimByPhone(asPhone('ph3', '+919000000001')));               // already claimed
});

test('mobile sign-in: a number reads only its own pre-registration; it can never become the first administrator', async () => {
  await seed('preregistrations/+919000000001', { email: '+919000000001', role: 'worker', areaIds: ['b1'], createdBy: 'adm' });
  await seed('preregistrations/+919000000002', { email: '+919000000002', role: 'worker', areaIds: ['b1'], createdBy: 'adm' });
  const p = asPhone('ph1', '+919000000001');
  await assertSucceeds(getDoc(doc(p.db, 'preregistrations/+919000000001')));
  await assertFails(getDoc(doc(p.db, 'preregistrations/+919000000002')));
  await assertFails(getDocs(collection(p.db, 'preregistrations')));
  // No access without a role: nothing operational is readable.
  await assertFails(getDocs(query(collection(p.db, 'attendanceSessions'), where('areaPath', 'array-contains', 'b1'))));
  await env.withSecurityRulesDisabled(async (c) => deleteDoc(doc(c.firestore(), 'meta/bootstrap')));
  const b = writeBatch(p.db);
  b.set(doc(p.db, 'accounts/ph1'), phoneAccount(p.phone));
  b.set(doc(p.db, 'roleAssignments/ph1__sys_admin'), assignment('ph1', 'sys_admin', {
    source: 'bootstrap', grantedBy: 'ph1', auditId: audit(b, { uid: 'ph1', email: null, db: p.db }, 'roleAssignments/ph1__sys_admin'),
  }));
  b.set(doc(p.db, 'meta/bootstrap'), { uid: 'ph1', email: 'x', at: serverTimestamp() });
  await assertFails(b.commit());
});
