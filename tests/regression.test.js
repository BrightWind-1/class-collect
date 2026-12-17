'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createService } = require('../src/app');

const PASSWORD = 'Test-Password-2026';

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
    this.csrf = '';
  }
  async request(method, urlPath, options) {
    const opts = options || {};
    const headers = Object.assign({}, opts.headers || {});
    let body;
    if (opts.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.raw !== undefined) body = opts.raw;
    const mutating = !['GET', 'HEAD'].includes(method);
    if (mutating && !opts.omitRequestHeader) headers['x-cc-request'] = '1';
    if (mutating && !opts.omitRequestHeader && opts.csrf !== null && (opts.csrf || this.csrf)) headers['x-csrf-token'] = opts.csrf || this.csrf;
    if (this.cookies.size) headers.cookie = Array.from(this.cookies, ([key, value]) => key + '=' + value).join('; ');
    const res = await fetch(this.base + urlPath, { method, headers, body });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0];
      const idx = pair.indexOf('=');
      const name = pair.slice(0, idx);
      const value = pair.slice(idx + 1);
      if (/Max-Age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }
  get(urlPath, opts) { return this.request('GET', urlPath, opts); }
  post(urlPath, json, opts) { return this.request('POST', urlPath, Object.assign({ json }, opts || {})); }
  postRaw(urlPath, raw, opts) { return this.request('POST', urlPath, Object.assign({ raw }, opts || {})); }
  put(urlPath, raw, opts) { return this.request('PUT', urlPath, Object.assign({ raw }, opts || {})); }
  async json(method, urlPath, options) {
    const res = await this.request(method, urlPath, options);
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch (error) { body = { raw: text }; }
    return { status: res.status, body, headers: res.headers };
  }
}

async function fresh(t, overrides) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'class-collect-test-'));
  const service = createService(Object.assign({ dataDir, host: '127.0.0.1', port: 0 }, overrides || {}));
  let address;
  try { address = await service.listen(); }
  catch (error) { fs.rmSync(dataDir, { recursive: true, force: true }); throw error; }
  t.after(async () => {
    await service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { service, base: 'http://127.0.0.1:' + address.port, dataDir };
}

async function setupAdmin(base, password) {
  const admin = new Client(base);
  const result = await admin.json('POST', '/api/admin/setup', { json: { password: password || PASSWORD } });
  assert.equal(result.status, 200);
  admin.csrf = result.body.csrfToken;
  return admin;
}

async function createTask(admin, task) {
  const result = await admin.json('POST', '/api/admin/task', { json: { task: task || { title: '实训报告' } } });
  assert.equal(result.status, 200);
  return result.body.task;
}

async function uploadFile(client, taskId, name, bytes, mime) {
  const created = await client.json('POST', '/api/uploads', { json: { taskId, name, size: bytes.length, mime: mime || 'application/octet-stream' } });
  assert.equal(created.status, 201);
  const id = created.body.upload.id;
  const put = await client.put('/api/uploads/' + id + '/content', bytes);
  assert.equal(put.status, 200);
  return id;
}

function rawRequest(client, method, urlPath, headers, body) {
  return client.request(method, urlPath, { raw: body === undefined ? Buffer.alloc(0) : body, headers, omitRequestHeader: true });
}

test('管理员初始化、Cookie 属性、CSRF 与登录保护', async (t) => {
  const { base } = await fresh(t);
  const publicRes = await new Client(base).get('/api/public');
  const pub = await publicRes.json();
  assert.equal(pub.identityMode, 'open');
  assert.equal(pub.roster, undefined);
  assert.ok(!JSON.stringify(pub).includes('adminPasswordHash'));

  const admin = new Client(base);
  const before = await admin.json('GET', '/api/admin/status');
  assert.equal(before.body.setupRequired, true);
  assert.equal(before.body.authenticated, false);

  const weak = await admin.json('POST', '/api/admin/setup', { json: { password: '1234' } });
  assert.equal(weak.status, 400);
  const setupRes = await admin.post('/api/admin/setup', { password: PASSWORD });
  assert.equal(setupRes.status, 200);
  const cookieLine = setupRes.headers.getSetCookie().join('\n');
  assert.match(cookieLine, /cc_admin=/);
  assert.match(cookieLine, /HttpOnly/i);
  assert.match(cookieLine, /SameSite=Strict/i);
  const setup = await setupRes.json();
  admin.csrf = setup.csrfToken;
  assert.ok(!cookieLine.includes(admin.csrf));

  const again = await new Client(base).json('POST', '/api/admin/setup', { json: { password: PASSWORD } });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'ADMIN_ALREADY_SETUP');

  const summaryRes = await admin.get('/api/admin/summary');
  const summaryText = await summaryRes.text();
  assert.equal(summaryRes.status, 200);
  assert.ok(!summaryText.includes(PASSWORD));
  assert.ok(!summaryText.includes('adminPasswordHash'));
  assert.equal(JSON.parse(summaryText).settings.hasAdminPassword, true);

  const missingHeader = await admin.json('POST', '/api/admin/settings', { json: { className: '一班' }, omitRequestHeader: true });
  assert.equal(missingHeader.status, 403);
  assert.equal(missingHeader.body.code, 'CSRF_REQUIRED');
  const missingCsrf = await admin.json('POST', '/api/admin/settings', { json: { className: '一班' }, csrf: null });
  assert.equal(missingCsrf.status, 403);
  assert.equal(missingCsrf.body.code, 'BAD_CSRF');
  const ok = await admin.json('POST', '/api/admin/settings', { json: { className: '高一（1）班' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.settings.className, '高一（1）班');

  const unauth = await new Client(base).json('GET', '/api/admin/summary');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.body.code, 'ADMIN_AUTH');

  const logout = await admin.post('/api/admin/logout', {});
  assert.equal(logout.status, 200);
  assert.equal((await admin.get('/api/admin/status')).status, 200);
  assert.equal((await admin.get('/api/admin/summary')).status, 401);
  const relogin = await admin.json('POST', '/api/admin/login', { json: { password: 'Wrong-Password-999' } });
  assert.equal(relogin.status, 401);
  const goodLogin = await admin.json('POST', '/api/admin/login', { json: { password: PASSWORD } });
  assert.equal(goodLogin.status, 200);
  assert.ok(goodLogin.body.csrfToken);
});

test('登录限流在服务端生效并返回 Retry-After', async (t) => {
  const { base } = await fresh(t, { rateLimits: { adminLogin: { limit: 2, windowMs: 60000 } } });
  await setupAdmin(base);
  const client = new Client(base);
  assert.equal((await client.json('POST', '/api/admin/login', { json: { password: 'Wrong-Password-1' } })).status, 401);
  assert.equal((await client.json('POST', '/api/admin/login', { json: { password: 'Wrong-Password-2' } })).status, 401);
  const limited = await client.json('POST', '/api/admin/login', { json: { password: PASSWORD } });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, 'RATE_LIMITED');
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  const fakeIp = await client.json('POST', '/api/admin/login', { json: { password: PASSWORD }, headers: { 'x-forwarded-for': '203.0.113.9' } });
  assert.equal(fakeIp.status, 429, '默认不信任伪造的 X-Forwarded-For');
});

test('班级码与设备绑定：一名同学只能绑定一台设备，互相看不到文件', async (t) => {
  const { base, service } = await fresh(t);
  const admin = await setupAdmin(base);
  assert.equal((await admin.json('POST', '/api/admin/roster', { json: { text: '张三\n李四\n王五' } })).status, 200);
  const settings = await admin.json('POST', '/api/admin/settings', { json: { identityMode: 'class', className: '软件2301' } });
  assert.equal(settings.status, 200);
  const joinCode = settings.body.joinCode;
  assert.ok(joinCode && joinCode.length >= 9);
  const publicInfo = await new Client(base).json('GET', '/api/public');
  assert.equal(publicInfo.body.roster, undefined);
  assert.equal(publicInfo.body.hasRoster, true);
  assert.ok(!JSON.stringify(publicInfo.body).includes('张三'));

  const verifyWrong = await new Client(base).json('POST', '/api/student/class/verify', { json: { code: 'WRONG-CODE' } });
  assert.equal(verifyWrong.status, 401);
  const verify = await new Client(base).json('POST', '/api/student/class/verify', { json: { code: joinCode } });
  assert.equal(verify.status, 200);
  const [zhang, li, wang] = verify.body.students;
  assert.equal(verify.body.students.length, 3);

  const deviceA = new Client(base);
  const joinA = await deviceA.json('POST', '/api/student/class/join', { json: { code: joinCode, studentId: zhang.id } });
  assert.equal(joinA.status, 200);
  const boundCookie = deviceA.cookies.has('cc_student');
  assert.ok(boundCookie);
  const secondDevice = new Client(base);
  const stolen = await secondDevice.json('POST', '/api/student/class/join', { json: { code: joinCode, studentId: zhang.id } });
  assert.equal(stolen.status, 409);
  assert.equal(stolen.body.code, 'NAME_BOUND');
  const switchName = await deviceA.json('POST', '/api/student/class/join', { json: { code: joinCode, studentId: li.id } });
  assert.equal(switchName.status, 409);
  assert.equal(switchName.body.code, 'DEVICE_ALREADY_BOUND');
  const deviceB = new Client(base);
  assert.equal((await deviceB.json('POST', '/api/student/class/join', { json: { code: joinCode, studentId: li.id } })).status, 200);
  assert.equal((await new Client(base).json('POST', '/api/student/class/join', { json: { code: joinCode, studentId: wang.id } })).status, 200);

  const task = await createTask(admin, { title: '第一次作业', noteLabel: '学号后四位' });
  const noHeaderUpload = await deviceA.json('POST', '/api/uploads', { json: { taskId: task.id, name: 'a.txt', size: 5 }, omitRequestHeader: true });
  assert.equal(noHeaderUpload.status, 403);
  const uploadId = await uploadFile(deviceA, task.id, '作业.txt', Buffer.from('hello'), 'text/plain');
  const submit = await deviceA.json('POST', '/api/submissions', { json: { taskId: task.id, uploadIds: [uploadId], note: '0421' } });
  assert.equal(submit.status, 200);
  assert.equal(submit.body.updated, false);
  const subId = submit.body.id;
  const mine = await deviceA.json('GET', '/api/my');
  assert.equal(mine.body.mine.length, 1);
  assert.equal(mine.body.mine[0].name, '张三');
  assert.equal(mine.body.mine[0].files[0].url, '/api/files/' + subId + '/0');
  assert.ok(!JSON.stringify(mine.body).includes('tokenHash'));

  const ownFile = await deviceA.get('/api/files/' + subId + '/0');
  assert.equal(ownFile.status, 200);
  assert.equal(ownFile.headers.get('content-type'), 'application/octet-stream');
  assert.equal(ownFile.headers.get('x-content-type-options'), 'nosniff');
  assert.match(ownFile.headers.get('content-security-policy'), /sandbox/);
  assert.match(ownFile.headers.get('content-disposition'), /^attachment;/);
  assert.match(ownFile.headers.get('cache-control'), /no-store/);
  assert.equal(Buffer.from(await ownFile.arrayBuffer()).toString(), 'hello');

  const otherFile = await deviceB.get('/api/files/' + subId + '/0');
  assert.equal(otherFile.status, 403);
  assert.equal((await new Client(base).get('/api/files/' + subId + '/0')).status, 401);
  const legacyNoQuery = await deviceA.get('/file?sid=' + subId + '&i=0');
  assert.equal(legacyNoQuery.status, 200);
  assert.equal(legacyNoQuery.headers.get('content-type'), 'application/octet-stream');
  const legacyQuery = await deviceA.get('/file?sid=' + subId + '&i=0&inline=1');
  assert.equal(legacyQuery.status, 200);
  assert.equal(legacyQuery.headers.get('content-type'), 'application/octet-stream');
  const legacyOther = await deviceB.get('/file?sid=' + subId + '&i=0');
  assert.equal(legacyOther.status, 403);
  assert.equal((await deviceB.json('GET', '/api/my')).body.mine.length, 0);
  const otherUnsend = await deviceB.json('POST', '/api/submissions/unsend', { json: { id: subId } });
  assert.equal(otherUnsend.status, 404);
  const adminFile = await admin.get('/api/files/' + subId + '/0');
  assert.equal(adminFile.status, 200);
  assert.equal(Buffer.from(await adminFile.arrayBuffer()).toString(), 'hello');

  const summary = await admin.json('GET', '/api/admin/summary');
  assert.equal(summary.body.submissions.length, 1);
  assert.equal(summary.body.submissions[0].name, '张三');
  assert.ok(!JSON.stringify(summary.body).includes('tokenHash'));
  assert.equal((await admin.json('POST', '/api/admin/bindings/reset', { json: { studentId: li.id } })).status, 200);
  assert.equal((await deviceB.json('GET', '/api/my')).status, 401);
  assert.equal((await deviceA.json('GET', '/api/my')).status, 200);

  const rotate = await admin.json('POST', '/api/admin/join-code/rotate', { json: {} });
  assert.equal(rotate.status, 200);
  assert.ok(rotate.body.joinCode && rotate.body.joinCode !== joinCode);
  assert.equal((await new Client(base).json('POST', '/api/student/class/verify', { json: { code: joinCode } })).status, 401);
  assert.equal((await new Client(base).json('POST', '/api/student/class/verify', { json: { code: rotate.body.joinCode } })).status, 200);
  assert.equal((await deviceA.json('GET', '/api/my')).status, 401);
  assert.ok(service.ctx.store.tmpDir);
});

test('专属码模式与开放选名模式切换会使旧身份失效', async (t) => {
  const { base } = await fresh(t);
  const admin = await setupAdmin(base);
  await admin.json('POST', '/api/admin/roster', { json: { text: '张三\n李四' } });
  const classSettings = await admin.json('POST', '/api/admin/settings', { json: { identityMode: 'class' } });
  const classCode = classSettings.body.joinCode;
  const verify = await new Client(base).json('POST', '/api/student/class/verify', { json: { code: classCode } });
  const device = new Client(base);
  assert.equal((await device.json('POST', '/api/student/class/join', { json: { code: classCode, studentId: verify.body.students[0].id } })).status, 200);

  const modeCode = await admin.json('POST', '/api/admin/settings', { json: { identityMode: 'code' } });
  assert.equal(modeCode.status, 200);
  assert.equal(modeCode.body.settings.identityMode, 'code');
  assert.equal((await device.json('GET', '/api/my')).status, 401);
  assert.equal((await new Client(base).json('POST', '/api/student/class/verify', { json: { code: classCode } })).status, 409);
  const codes = await admin.json('POST', '/api/admin/student-codes', { json: { action: 'resetAll' } });
  assert.equal(codes.status, 200);
  assert.equal(codes.body.codes.length, 2);
  assert.match(codes.body.codes[0].code, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const codeClient = new Client(base);
  const wrong = await codeClient.json('POST', '/api/student/code-login', { json: { code: 'AAAA-BBBB-CCCC' } });
  assert.equal(wrong.status, 401);
  const loginCode = await codeClient.json('POST', '/api/student/code-login', { json: { code: codes.body.codes[1].code.toLowerCase() } });
  assert.equal(loginCode.status, 200);
  assert.equal(loginCode.body.name, '李四');
  assert.equal((await codeClient.json('GET', '/api/my')).body.mine.length, 0);
  const summaryText = JSON.stringify((await admin.json('GET', '/api/admin/summary')).body);
  assert.ok(!summaryText.includes(codes.body.codes[1].code));

  const modeOpen = await admin.json('POST', '/api/admin/settings', { json: { identityMode: 'open', allowOutside: false } });
  assert.equal(modeOpen.status, 200);
  assert.equal(modeOpen.body.settings.allowOutside, false);
  assert.equal((await codeClient.json('GET', '/api/my')).status, 401);
  const guest = new Client(base);
  const outsider = await guest.json('POST', '/api/student/select', { json: { name: '不是本班同学' } });
  assert.equal(outsider.status, 403);
  assert.equal(outsider.body.code, 'NOT_IN_ROSTER');
  const selected = await guest.json('POST', '/api/student/select', { json: { name: ' 张三 ' } });
  assert.equal(selected.status, 200);
  assert.equal(selected.body.name, '张三');
  const task = await createTask(admin, { title: '开放提交' });
  assert.equal((await guest.json('POST', '/api/submissions', { json: { taskId: task.id, note: '完成' } })).status, 200);
  const renameLocked = await guest.json('POST', '/api/student/select', { json: { name: '李四' } });
  assert.equal(renameLocked.status, 409);
  assert.equal(renameLocked.body.code, 'NAME_LOCKED');
  const sameNameAnotherDevice = new Client(base);
  const selectAgain = await sameNameAnotherDevice.json('POST', '/api/student/select', { json: { name: '张三' } });
  assert.equal(selectAgain.status, 200);
  const secondMine = await sameNameAnotherDevice.json('GET', '/api/my');
  assert.equal(secondMine.body.mine.length, 0, '开放模式同名的另一台设备是独立身份，不继承已有提交');
  const leave = await guest.json('POST', '/api/student/leave', { json: {} });
  assert.equal(leave.status, 200);
  assert.equal((await guest.json('GET', '/api/my')).status, 401);
});

test('上传限额、失败重交保留旧文件、成功重交清理旧文件', async (t) => {
  const { base, service } = await fresh(t, { maxFiles: 2, maxFileBytes: 8, maxSubmissionBytes: 12 });
  const admin = await setupAdmin(base);
  const task = await createTask(admin, { title: '小文件测试' });
  const student = new Client(base);
  assert.equal((await student.json('POST', '/api/student/select', { json: { name: '小明' } })).status, 200);

  const tooBig = await student.json('POST', '/api/uploads', { json: { taskId: task.id, name: 'big.bin', size: 9 } });
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.body.code, 'FILE_TOO_LARGE');

  const first = await uploadFile(student, task.id, 'one.txt', Buffer.from('12345'), 'text/plain');
  const second = await uploadFile(student, task.id, 'two.txt', Buffer.from('123456'), 'text/plain');
  const firstSubmit = await student.json('POST', '/api/submissions', { json: { taskId: task.id, uploadIds: [first, second] } });
  assert.equal(firstSubmit.status, 200);
  const subId = firstSubmit.body.id;
  const oldSub = service.ctx.store.db.submissions.find((sub) => sub.id === subId);
  const oldDir = path.join(service.ctx.store.uploadDir, oldSub.storageId);
  assert.ok(fs.existsSync(path.join(oldDir, '0.bin')) && fs.existsSync(path.join(oldDir, '1.bin')));

  const declaredSmall = await student.json('POST', '/api/uploads', { json: { taskId: task.id, name: 'bad.bin', size: 5 } });
  assert.equal(declaredSmall.status, 201);
  const badId = declaredSmall.body.upload.id;
  const overActual = await student.put('/api/uploads/' + badId + '/content', Buffer.from('123456789'));
  assert.equal(overActual.status, 413);
  const failedSubmit = await student.json('POST', '/api/submissions', { json: { taskId: task.id, uploadIds: [badId] } });
  assert.ok([400, 409, 413].includes(failedSubmit.status));
  assert.equal((await student.get('/api/files/' + subId + '/0')).status, 200);
  assert.equal(Buffer.from(await (await student.get('/api/files/' + subId + '/1')).arrayBuffer()).toString(), '123456');
  assert.ok(fs.existsSync(oldDir), '重交失败后旧目录必须保留');

  const validNew = await uploadFile(student, task.id, 'new.txt', Buffer.from('ABCD'), 'text/plain');
  const pendingId = declaredSmall.body.upload.id;
  const pendingWithValid = await student.json('POST', '/api/submissions', { json: { taskId: task.id, uploadIds: [validNew, pendingId] } });
  assert.equal(pendingWithValid.status, 409);
  assert.equal(pendingWithValid.body.code, 'UPLOAD_INCOMPLETE');
  assert.ok(fs.existsSync(oldDir));
  const replaced = await student.json('POST', '/api/submissions', { json: { taskId: task.id, uploadIds: [validNew] } });
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.updated, true);
  const newSub = service.ctx.store.db.submissions.find((sub) => sub.id === subId);
  assert.equal(newSub.files.length, 1);
  assert.equal(newSub.resubmits, 1);
  assert.notEqual(newSub.storageId, oldSub.storageId);
  assert.ok(!fs.existsSync(oldDir), '成功重交后应清掉旧目录');
  const newDir = path.join(service.ctx.store.uploadDir, newSub.storageId);
  assert.equal((await student.get('/api/files/' + subId + '/0')).status, 200);
  assert.equal((await student.get('/api/files/' + subId + '/1')).status, 404);

  const noteOnly = await student.json('POST', '/api/submissions', { json: { taskId: task.id, note: '只有备注' } });
  assert.equal(noteOnly.status, 200);
  assert.equal(service.ctx.store.db.submissions.find((sub) => sub.id === subId).files.length, 0);
  assert.ok(!fs.existsSync(newDir), '清空文件重交应清理旧目录');
  const empty = await student.json('POST', '/api/submissions', { json: { taskId: task.id } });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.code, 'EMPTY_SUBMISSION');
  const unsend = await student.json('POST', '/api/submissions/unsend', { json: { id: subId } });
  assert.equal(unsend.status, 200);
  assert.equal(service.ctx.store.db.submissions.length, 0);
  assert.equal((await student.json('GET', '/api/my')).body.mine.length, 0);
});

test('服务端强制截止时间、归档与禁止重交', async (t) => {
  const { base } = await fresh(t);
  const admin = await setupAdmin(base);
  const student = new Client(base);
  assert.equal((await student.json('POST', '/api/student/select', { json: { name: '小红' } })).status, 200);
  const expiredTask = await createTask(admin, { title: '过期任务', deadline: '2020-01-01T00:00:00.000Z' });
  const pub = await new Client(base).json('GET', '/api/public');
  assert.equal(pub.body.tasks.find((task) => task.id === expiredTask.id).expired, true);
  const expiredCreate = await student.json('POST', '/api/uploads', { json: { taskId: expiredTask.id, name: 'a.txt', size: 1 } });
  assert.equal(expiredCreate.status, 409);
  assert.equal(expiredCreate.body.code, 'DEADLINE_PASSED');
  const expiredSubmit = await student.json('POST', '/api/submissions', { json: { taskId: expiredTask.id, note: '迟到' } });
  assert.equal(expiredSubmit.status, 409);
  assert.equal(expiredSubmit.body.code, 'DEADLINE_PASSED');

  const deadline = new Date(Date.now() + 900).toISOString();
  const closingTask = await createTask(admin, { title: '即将截止', deadline });
  const accepted = await student.json('POST', '/api/submissions', { json: { taskId: closingTask.id, note: '按时' } });
  assert.equal(accepted.status, 200);
  const subId = accepted.body.id;
  await new Promise((resolve) => setTimeout(resolve, Math.max(1000, Date.parse(deadline) - Date.now() + 120)));
  assert.ok(Date.prototype.toISOString);
  const lateUnsend = await student.json('POST', '/api/submissions/unsend', { json: { id: subId } });
  assert.equal(lateUnsend.status, 409);
  assert.equal(lateUnsend.body.code, 'DEADLINE_PASSED');
  const lateResubmit = await student.json('POST', '/api/submissions', { json: { taskId: closingTask.id, note: '补交' } });
  assert.equal(lateResubmit.status, 409);
  assert.equal(lateResubmit.body.code, 'DEADLINE_PASSED');
  assert.equal((await student.json('GET', '/api/my')).body.mine.length, 1);

  const onceTask = await createTask(admin, { title: '只收一次', allowResubmit: false });
  assert.equal((await student.json('POST', '/api/submissions', { json: { taskId: onceTask.id, note: '第一次' } })).status, 200);
  const again = await student.json('POST', '/api/submissions', { json: { taskId: onceTask.id, note: '第二次' } });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'RESUBMIT_NOT_ALLOWED');
  const onceSubId = (await student.json('GET', '/api/my')).body.mine.find((sub) => sub.taskId === onceTask.id).id;
  const forbiddenUnsend = await student.json('POST', '/api/submissions/unsend', { json: { id: onceSubId } });
  assert.equal(forbiddenUnsend.status, 409);
  assert.equal(forbiddenUnsend.body.code, 'UNSEND_NOT_ALLOWED');
  const againAfterUnsend = await student.json('POST', '/api/submissions', { json: { taskId: onceTask.id, note: '绕过重交' } });
  assert.equal(againAfterUnsend.status, 409);
  assert.equal(againAfterUnsend.body.code, 'RESUBMIT_NOT_ALLOWED');
  const stillOriginal = (await student.json('GET', '/api/my')).body.mine.find((sub) => sub.taskId === onceTask.id);
  assert.equal(stillOriginal.id, onceSubId);
  assert.equal(stillOriginal.note, '第一次');

  const archiveTask = await createTask(admin, { title: '归档任务' });
  const archivedSub = await student.json('POST', '/api/submissions', { json: { taskId: archiveTask.id, note: '待归档' } });
  assert.equal(archivedSub.status, 200);
  const archive = await admin.json('POST', '/api/admin/task', { json: { task: { id: archiveTask.id, archived: true } } });
  assert.equal(archive.status, 200);
  assert.equal(archive.body.task.status, 'archived');
  const closed = await student.json('POST', '/api/submissions', { json: { taskId: archiveTask.id, note: '再交' } });
  assert.equal(closed.status, 409);
  assert.equal(closed.body.code, 'TASK_CLOSED');
  const closedUnsend = await student.json('POST', '/api/submissions/unsend', { json: { id: archivedSub.body.id } });
  assert.equal(closedUnsend.status, 409);
  assert.equal(closedUnsend.body.code, 'TASK_CLOSED');
});

test('备份包含数据库和上传文件，损坏恢复被拒绝，完整恢复会重新要求管理员登录', async (t) => {
  const { base, service } = await fresh(t);
  const admin = await setupAdmin(base);
  const task = await createTask(admin, { title: '备份测试任务' });
  const student = new Client(base);
  await student.json('POST', '/api/student/select', { json: { name: '备份同学' } });
  const uploadId = await uploadFile(student, task.id, '重要资料.txt', Buffer.from('backup-content'), 'text/plain');
  const submit = await student.json('POST', '/api/submissions', { json: { taskId: task.id, uploadIds: [uploadId], note: '备份验证' } });
  assert.equal(submit.status, 200);
  const subId = submit.body.id;

  const backupRes = await admin.get('/api/admin/backup');
  assert.equal(backupRes.status, 200);
  assert.equal(backupRes.headers.get('content-type'), 'application/zip');
  const backup = Buffer.from(await backupRes.arrayBuffer());
  assert.equal(backup.subarray(0, 2).toString(), 'PK');
  assert.ok(fs.existsSync(service.ctx.store.tmpDir), '下载备份后不应删除 tmp 目录');
  const zipText = backup.toString('latin1');
  assert.ok(zipText.includes('manifest.json'));
  assert.ok(zipText.includes('db.json'));
  assert.ok(zipText.includes('uploads/'));
  assert.ok(!zipText.includes('verify-code-secret'));

  const clear = await admin.json('POST', '/api/admin/task-delete', { json: { id: task.id } });
  assert.equal(clear.status, 200);
  assert.equal(service.ctx.store.db.submissions.length, 0);
  assert.equal((await admin.json('GET', '/api/admin/summary')).body.submissions.length, 0);

  const invalid = await admin.postRaw('/api/admin/restore', Buffer.from('definitely not a zip'), { headers: { 'content-type': 'application/zip' } });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, 'BAD_BACKUP');
  assert.equal((await admin.json('GET', '/api/admin/summary')).status, 200);

  const restoreRes = await admin.postRaw('/api/admin/restore', backup, { headers: { 'content-type': 'application/zip' } });
  const restored = await restoreRes.json();
  assert.equal(restoreRes.status, 200, JSON.stringify(restored));
  assert.equal(restored.ok, true);
  assert.equal(restored.reauthRequired, true);
  assert.equal(restored.restored.submissions, 1);
  assert.equal((await admin.json('GET', '/api/admin/summary')).status, 401);
  assert.equal((await student.json('GET', '/api/my')).status, 401);
  const login = await admin.json('POST', '/api/admin/login', { json: { password: PASSWORD } });
  assert.equal(login.status, 200);
  admin.csrf = login.body.csrfToken;
  const summary = await admin.json('GET', '/api/admin/summary');
  assert.equal(summary.status, 200);
  assert.equal(summary.body.submissions.length, 1);
  assert.equal(summary.body.submissions[0].note, '备份验证');
  assert.equal(summary.body.tasks.length, 1);
  assert.equal((await admin.json('POST', '/api/admin/roster', { json: { text: '备份同学' } })).status, 200);

  // Restore deleted student identity for file verification through a fresh open selection.
  const afterLogin = new Client(base);
  await afterLogin.json('POST', '/api/student/select', { json: { name: '备份同学2' } });
  // Admin can always download restored files.
  const restoredFile = await admin.get('/api/files/' + subId + '/0');
  assert.equal(restoredFile.status, 200);
  assert.equal(Buffer.from(await restoredFile.arrayBuffer()).toString(), 'backup-content');
});

test('管理员导出 CSV（未交名单和公式注入防护）与 ZIP 打包', async (t) => {
  const { base } = await fresh(t);
  const admin = await setupAdmin(base);
  await admin.json('POST', '/api/admin/roster', { json: { text: '张三\n李四\n=王五' } });
  const task = await createTask(admin, { title: '导出测试' });
  const a = new Client(base);
  await a.json('POST', '/api/student/select', { json: { name: '张三' } });
  const uploadId = await uploadFile(a, task.id, 'code.txt', Buffer.from('console.log(1);'), 'text/plain');
  assert.equal((await a.json('POST', '/api/submissions', { json: { taskId: task.id, uploadIds: [uploadId], note: '=HYPERLINK("http://bad")' } })).status, 200);
  const csvAll = await admin.get('/api/admin/export/csv?taskId=' + task.id);
  assert.equal(csvAll.status, 200);
  assert.match(csvAll.headers.get('content-type'), /text\/csv/);
  assert.match(csvAll.headers.get('content-disposition'), /^attachment;/);
  const textAll = Buffer.from(await csvAll.arrayBuffer()).toString('utf8');
  assert.equal(textAll.charCodeAt(0), 0xFEFF);
  assert.ok(textAll.includes('张三,已提交'));
  assert.ok(textAll.includes('李四,未提交'));
  assert.ok(textAll.includes("'=王五,未提交"));
  assert.ok(textAll.includes("'=HYPERLINK"), JSON.stringify(textAll));
  const csvMissing = await admin.get('/api/admin/export/csv?taskId=' + task.id + '&onlyMissing=1');
  const textMissing = Buffer.from(await csvMissing.arrayBuffer()).toString('utf8');
  assert.ok(!textMissing.includes('张三,已提交'));
  assert.ok(textMissing.includes('李四,未提交'));
  assert.ok(textMissing.includes("'=王五,未提交"));
  const zipRes = await admin.get('/api/admin/export/zip?taskId=' + task.id);
  assert.equal(zipRes.status, 200);
  assert.equal(zipRes.headers.get('content-type'), 'application/zip');
  const zip = Buffer.from(await zipRes.arrayBuffer());
  assert.equal(zip.subarray(0, 2).toString(), 'PK');
  assert.ok(zip.toString('latin1').includes('code.txt'));
  assert.equal((await new Client(base).get('/api/admin/backup')).status, 401);
  assert.equal((await admin.json('POST', '/api/admin/task-delete', { json: { id: 't_ffffffffffffffff' } })).status, 404);
});

test('页面与静态资源使用外部脚本、严格 CSP 且未登录不泄露名单', async (t) => {
  const { base } = await fresh(t);
  for (const urlPath of ['/', '/index.html', '/admin', '/admin.html']) {
    const res = await new Client(base).get(urlPath);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<link[^>]+href="\/app\.css"/);
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), urlPath + ' 不应包含内联脚本');
    assert.ok(!/\son[a-z]+\s*=/i.test(html), urlPath + ' 不应包含内联事件');
    assert.ok(!/<style[\s>]/i.test(html));
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
  }
  for (const asset of ['app.css', 'common.js', 'student.js', 'admin.js', 'favicon.svg']) {
    const res = await new Client(base).get('/' + asset);
    assert.equal(res.status, 200, asset);
    assert.ok(!/<script[^>]*>alert/i.test(await res.text()));
  }
  assert.equal((await new Client(base).get('/missing.js')).status, 404);
  assert.equal((await new Client(base).get('/..%2Fsrc%2Fserver.js')).status, 404);
  assert.equal((await new Client(base).get('/api/nope')).status, 404);
});

test('文件下载按身份隔离，HTML 附件强制下载，禁止重交的任务不能撤回', async (t) => {
  const { base } = await fresh(t);
  const admin = await setupAdmin(base);
  await admin.json('POST', '/api/admin/roster', { json: { text: '张三\n李四' } });
  const task = await createTask(admin, { title: '只交一次', allowResubmit: false });
  const zhang = new Client(base);
  await zhang.json('POST', '/api/student/select', { json: { name: '张三' } });
  const html = '<script>alert(document.cookie)</script>';
  const page = await zhang.json('POST', '/api/uploads', { json: { taskId: task.id, name: 'evil.html', size: Buffer.byteLength(html), mime: 'text/html' } });
  assert.equal(page.status, 201);
  assert.equal((await zhang.put('/api/uploads/' + page.body.upload.id + '/content', Buffer.from(html))).status, 200);
  const submitted = await zhang.json('POST', '/api/submissions', { json: { taskId: task.id, note: '', uploadIds: [page.body.upload.id] } });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.updated, false);

  const filePath = '/api/files/' + submitted.body.id + '/0?inline=1';
  assert.equal((await new Client(base).get(filePath)).status, 401);
  const other = new Client(base);
  await other.json('POST', '/api/student/select', { json: { name: '李四' } });
  assert.equal((await other.get(filePath)).status, 403);
  const ownFile = await zhang.get(filePath);
  assert.equal(ownFile.status, 200);
  assert.equal(ownFile.headers.get('content-type'), 'application/octet-stream');
  assert.match(ownFile.headers.get('content-disposition'), /^attachment;/);
  assert.match(ownFile.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
  assert.equal(ownFile.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await ownFile.text(), html);
  assert.equal((await admin.get(filePath)).status, 200);

  const unsend = await zhang.json('POST', '/api/submissions/unsend', { json: { id: submitted.body.id } });
  assert.equal(unsend.status, 409);
  assert.equal(unsend.body.code, 'UNSEND_NOT_ALLOWED');
  assert.equal((await zhang.get(filePath)).status, 200);
  const publicInfo = await (await new Client(base).get('/api/public')).text();
  assert.ok(!publicInfo.includes('张三') && !publicInfo.includes('李四'));
});
