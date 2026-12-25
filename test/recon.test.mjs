import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url)('../recon.js');
const F = n => new URL('./fixtures/' + n, import.meta.url);

const O = (name, last5, amount, row = 1) => ({ row, name, last5, raw5: last5, amount });
const B = (amount, last5, row = 1) => ({ row, date: '', amount, last5, acct: '', memo: '' });
const st = (rs, i) => rs.results[i].status;

test('完全相符', () => {
  const r = R.reconcile([O('甲', '12345', 500)], [B(500, '12345')]);
  assert.equal(st(r, 0), 'paid'); assert.equal(r.summary.outstanding, 0);
});
test('金額不符:少付', () => {
  const r = R.reconcile([O('甲', '12345', 500)], [B(450, '12345')]);
  assert.equal(st(r, 0), 'mismatch'); assert.equal(r.results[0].diff, -50);
});
test('未收', () => {
  const r = R.reconcile([O('甲', '12345', 500)], []);
  assert.equal(st(r, 0), 'unpaid'); assert.equal(r.summary.outstanding, 500);
});
test('疑似:入帳沒有末五碼、金額相同', () => {
  const r = R.reconcile([O('甲', '12345', 500)], [B(500, null)]);
  assert.equal(st(r, 0), 'suspect'); assert.equal(r.results[0].candidates.length, 1);
  assert.equal(r.unmatchedBank[0].candidate, true);
});
test('疑似:買家末五碼填錯(入帳末五碼不屬於任何訂單)', () => {
  const r = R.reconcile([O('甲', '11111', 500)], [B(500, '99999')]);
  assert.equal(st(r, 0), 'suspect');
});
test('一筆入帳不會配給兩個訂單', () => {
  const r = R.reconcile([O('甲', '12345', 500), O('乙', '12345', 500)], [B(500, '12345')]);
  assert.deepEqual(r.results.map(x => x.status), ['paid', 'unpaid']);
});
test('同金額多筆各配各的', () => {
  const r = R.reconcile([O('甲', '11111', 500), O('乙', '22222', 500)], [B(500, '22222'), B(500, '11111')]);
  assert.deepEqual(r.results.map(x => x.status), ['paid', 'paid']);
  assert.equal(r.results[0].bank[0].last5, '11111');
});
test('撞號旗標(不同人同末五碼)', () => {
  const r = R.reconcile([O('甲', '12345', 500), O('乙', '12345', 300)], [B(500, '12345'), B(300, '12345')]);
  assert.ok(r.results.every(x => x.flags.includes('dup5')));
  assert.deepEqual(r.results.map(x => x.status), ['paid', 'paid']);
});
test('同人多列不算撞號', () => {
  const r = R.reconcile([O('甲', '12345', 500), O('甲', '12345', 300)], []);
  assert.ok(!r.results[0].flags.includes('dup5')); assert.ok(r.results[0].flags.includes('dupName'));
});
test('末五碼無效', () => {
  const r = R.reconcile([O('甲', null, 500)], [B(500, '12345')]);
  assert.ok(r.results[0].flags.includes('badLast5')); assert.equal(st(r, 0), 'suspect');
});
test('分次轉帳加總相符', () => {
  const r = R.reconcile([O('甲', '12345', 500)], [B(200, '12345'), B(300, '12345')]);
  assert.equal(st(r, 0), 'paid'); assert.ok(r.results[0].flags.includes('split'));
});
test('不明入帳', () => {
  const r = R.reconcile([O('甲', '12345', 500)], [B(500, '12345'), B(77, '55555')]);
  assert.equal(r.summary.unknownBank, 1); assert.equal(r.unmatchedBank[0].candidate, false);
});

test('金額與末五碼解析:千分位、全形、+、元', () => {
  assert.equal(R.parseAmount('1,250'), 1250);
  assert.equal(R.parseAmount('+1,250.50'), 1250.5);
  assert.equal(R.parseAmount('NT$ 300 元'), 300);
  assert.equal(R.parseAmount('１２００'), 1200);
  assert.equal(R.parseAmount('abc'), null);
  assert.equal(R.normalizeLast5('1２3 45'), '12345');
  assert.equal(R.normalizeLast5('****98765'), '98765');
  assert.equal(R.normalizeLast5('822-0123456789012'), '89012');
  assert.equal(R.normalizeLast5('1234'), null);
});
test('CSV 解析:引號、換行、BOM', () => {
  const rows = R.parseCsv('\uFEFFa,b\r\n"x,1","he said ""hi"""\r\n"l1\nl2",z\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['x,1', 'he said "hi"'], ['l1\nl2', 'z']]);
});

test('端到端:訂單 CSV + 帶雜訊的 Big5 銀行 CSV', () => {
  const orders = R.parseCsv(fs.readFileSync(F('orders.csv'), 'utf8'));
  const oh = R.findHeaderRow(orders, 'orders'); const om = R.detectColumns(orders[oh], 'orders');
  assert.deepEqual([om.name, om.last5, om.amount].every(i => i >= 0), true);
  const bankRows = R.parseCsv(R.decodeBuffer(fs.readFileSync(F('bank_big5.csv'))));
  const bh = R.findHeaderRow(bankRows, 'bank'); const bm = R.detectColumns(bankRows[bh], 'bank');
  assert.ok(bh > 0, '應跳過表頭前的雜訊列');
  assert.ok(bm.date >= 0 && bm.credit >= 0 && bm.acct >= 0 && bm.memo >= 0);
  assert.notEqual(bm.acct, bm.credit);
  const r = R.reconcile(R.buildOrders(orders, oh, om), R.buildBank(bankRows, bh, bm));
  const by = n => r.results.find(x => x.order.name === n);
  assert.equal(by('王小明').status, 'paid');
  assert.equal(by('陳美玲').status, 'mismatch'); assert.equal(by('陳美玲').diff, -100);
  assert.equal(by('林大華').status, 'suspect');
  assert.equal(by('張志強').status, 'unpaid');
  assert.equal(by('李雅婷').status, 'paid'); // 帳號欄為空,末五碼在備註
  assert.ok(r.summary.unknownBank >= 1);
});
test('未付款文字', () => {
  const r = R.reconcile([O('甲', '12345', 500), O('乙', '22222', 300)], [B(500, '12345')]);
  const t = R.unpaidText(r.results, '標題');
  assert.match(t, /乙 300 元/); assert.doesNotMatch(t, /甲/);
});

test('訂單沒有姓名欄:只靠末五碼與金額', () => {
  const rows = R.parseCsv('後五碼,金額\n12345,"1,000"\n22222,300\n33333,450\n');
  const m = R.detectColumns(rows[0], 'orders');
  assert.equal(m.name, -1); assert.ok(m.last5 >= 0 && m.amount >= 0);
  const orders = R.buildOrders(rows, 0, m);
  assert.equal(orders.length, 3); assert.equal(orders[0].name, '');
  const r = R.reconcile(orders, [B(1000, '12345'), B(250, '22222')]);
  assert.deepEqual(r.results.map(x => x.status), ['paid', 'mismatch', 'unpaid']);
  assert.match(R.unpaidText(r.results), /末五碼 33333 450 元/);
});
test('沒有姓名且末五碼相同的兩列會警告撞號', () => {
  const r = R.reconcile([O('', '12345', 500), O('', '12345', 300)], []);
  assert.ok(r.results.every(x => x.flags.includes('dup5')));
});
test('toXlsx 產生合法的 zip,內含工作表與數字/文字儲存格', () => {
  const u8 = R.toXlsx([{ name: '對帳結果', rows: [['姓名', '金額'], ['王<小>&明', 1250], ['', '']] }, { name: '不明入帳', rows: [['a']] }]);
  assert.equal(String.fromCharCode(u8[0], u8[1]), 'PK');
  const txt = Buffer.from(u8).toString('utf8');
  for (const n of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) assert.ok(txt.includes(n), n);
  assert.ok(txt.includes('王&lt;小&gt;&amp;明')); assert.ok(txt.includes('<v>1250</v>'));
});
test('版本號為 semver', () => { assert.match(R.VERSION, /^\d+\.\d+\.\d+$/); });
