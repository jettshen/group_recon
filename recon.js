/* 團購對帳:比對邏輯。瀏覽器與 node 共用,不做任何網路請求、不儲存資料。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Recon = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const VERSION = '1.0.0';

  const toHalf = s => String(s ?? '')
    .replace(/[\uFF10-\uFF19]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[\uFF0C]/g, ',').replace(/[\uFF0E]/g, '.').replace(/[\uFF0B]/g, '+').replace(/[\uFF0D]/g, '-')
    .replace(/\u3000/g, ' ');

  // ---- CSV ----
  function parseCsv(text) {
    text = String(text ?? '').replace(/^\uFEFF/, '');
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(f); f = ''; rows.push(row); row = [];
      } else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter(r => r.some(x => String(x).trim() !== ''));
  }
  function toCsv(rows) {
    const e = v => { v = String(v ?? ''); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return rows.map(r => r.map(e).join(',')).join('\r\n');
  }
  // UTF-8 失敗時改用 Big5(許多銀行匯出檔是 Big5)
  function decodeBuffer(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch (e) { return new TextDecoder('big5').decode(buf); }
  }

  // ---- 數字 / 末五碼 ----
  function parseAmount(v) {
    let s = toHalf(v).replace(/NT\$|NTD|TWD|\$|元|,|\s/g, '');
    if (s === '' || s === '-') return null;
    const neg = /^\(.*\)$/.test(s); if (neg) s = s.slice(1, -1);
    if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
    const n = parseFloat(s); return neg ? -n : n;
  }
  // 取最後 5 碼數字;不足 5 碼回 null
  function normalizeLast5(v) {
    const d = toHalf(v).replace(/\D/g, '');
    return d.length >= 5 ? d.slice(-5) : null;
  }
  const cents = n => Math.round(n * 100);

  // ---- 欄位偵測 ----
  const PATTERNS = {
    orders: {
      last5: /末\s*5|後\s*5|末五|後五|帳號|account/i,
      name: /姓名|名字|暱稱|稱呼|name/i,
      amount: /應付|金額|總計|合計|小計|價|amount|total/i,
    },
    bank: {
      date: /日期|date|時間/i,
      credit: /存入|貸方|入帳金額|收入|credit|存款/i,
      debit: /支出|提款|借方|debit/i,
      acct: /轉出|對方|轉入|帳號|account/i,
      memo: /備註|說明|memo|附言/i,
      summary: /摘要/i,
      amount: /金額|amount/i,
    },
  };
  function matchField(headers, re, taken) {
    for (let i = 0; i < headers.length; i++) if (!taken.has(i) && re.test(String(headers[i]))) return i;
    return -1;
  }
  function detectColumns(headers, kind) {
    const taken = new Set(), out = {};
    for (const [k, re] of Object.entries(PATTERNS[kind])) {
      const i = matchField(headers, re, taken); out[k] = i; if (i >= 0) taken.add(i);
    }
    return out;
  }
  // 找表頭列(銀行檔表頭前常有雜訊列)
  function findHeaderRow(rows, kind) {
    const pats = Object.values(PATTERNS[kind]);
    let best = 0, bestScore = -1;
    for (let r = 0; r < Math.min(rows.length, 30); r++) {
      const score = pats.filter(re => rows[r].some(c => re.test(String(c)))).length;
      if (score > bestScore) { best = r; bestScore = score; }
    }
    return best;
  }

  // ---- 由原始列建立訂單 / 入帳資料 ----
  function buildOrders(rows, headerRow, map) {
    const out = [];
    for (let r = headerRow + 1; r < rows.length; r++) {
      const x = rows[r];
      const name = String(map.name >= 0 ? x[map.name] ?? '' : '').trim();
      const amount = map.amount >= 0 ? parseAmount(x[map.amount]) : null;
      const raw5 = map.last5 >= 0 ? String(x[map.last5] ?? '').trim() : '';
      if (!name && amount == null && !raw5) continue;
      out.push({ row: r + 1, name, last5: normalizeLast5(raw5), raw5, amount });
    }
    return out;
  }
  function buildBank(rows, headerRow, map) {
    const out = [];
    for (let r = headerRow + 1; r < rows.length; r++) {
      const x = rows[r];
      let amt = null;
      if (map.credit >= 0) { const v = parseAmount(x[map.credit]); if (v != null && v > 0) amt = v; }
      else if (map.amount >= 0) {
        const v = parseAmount(x[map.amount]);
        const debit = map.debit >= 0 ? parseAmount(x[map.debit]) : null;
        if (v != null && v > 0 && !(debit > 0)) amt = v;
      }
      if (amt == null) continue; // 只取存入
      const memo = [map.memo, map.summary].filter(i => i >= 0).map(i => String(x[i] ?? '').trim()).filter(Boolean).join(' ');
      const acct = String(map.acct >= 0 ? x[map.acct] ?? '' : '').trim();
      let last5 = normalizeLast5(acct);
      if (!last5) { const m = toHalf(memo).match(/(?<!\d)\d{5}(?!\d)/); if (m) last5 = m[0]; }
      out.push({ row: r + 1, date: String(map.date >= 0 ? x[map.date] ?? '' : '').trim(), amount: amt, last5, acct, memo });
    }
    return out;
  }

  // ---- 比對 ----
  // status: paid | mismatch | suspect | unpaid
  function reconcile(orders, bank) {
    const used = new Set();
    const res = orders.map((o, i) => ({ idx: i, order: o, status: 'unpaid', bank: [], diff: 0, candidates: [], flags: [] }));

    // 旗標:末五碼無效、不同人撞號、同名多列
    const by5 = new Map(), byName = new Map();
    orders.forEach((o, i) => {
      if (o.last5) { if (!by5.has(o.last5)) by5.set(o.last5, new Set()); by5.get(o.last5).add(o.name || '#' + i); } // 沒有姓名時,每列視為不同人
      if (o.name) byName.set(o.name, (byName.get(o.name) || 0) + 1);
    });
    res.forEach(r => {
      const o = r.order;
      if (!o.last5) r.flags.push('badLast5');
      else if (by5.get(o.last5).size > 1) r.flags.push('dup5');
      if (o.name && byName.get(o.name) > 1) r.flags.push('dupName');
      if (o.amount == null) r.flags.push('noAmount');
    });
    const freeBank = pred => bank.map((b, i) => [b, i]).filter(([b, i]) => !used.has(i) && pred(b));
    const take = (r, list, status) => { list.forEach(([b, i]) => used.add(i)); r.bank = list.map(([b]) => b); r.status = status; };

    // 1) 末五碼 + 金額完全相同
    res.forEach(r => {
      const o = r.order; if (!o.last5 || o.amount == null) return;
      const hit = freeBank(b => b.last5 === o.last5 && cents(b.amount) === cents(o.amount))[0];
      if (hit) take(r, [hit], 'paid');
    });
    // 2) 同末五碼分次轉帳,加總剛好等於應付
    res.forEach(r => {
      const o = r.order; if (r.status !== 'unpaid' || !o.last5 || o.amount == null) return;
      const list = freeBank(b => b.last5 === o.last5);
      if (list.length > 1 && cents(list.reduce((s, [b]) => s + b.amount, 0)) === cents(o.amount)) { take(r, list, 'paid'); r.flags.push('split'); }
    });
    // 3) 末五碼相同但金額不同
    res.forEach(r => {
      const o = r.order; if (r.status !== 'unpaid' || !o.last5) return;
      const list = freeBank(b => b.last5 === o.last5);
      if (!list.length) return;
      list.sort((a, b) => Math.abs(a[0].amount - (o.amount ?? 0)) - Math.abs(b[0].amount - (o.amount ?? 0)));
      take(r, [list[0]], 'mismatch');
      r.diff = Math.round((list[0][0].amount - (o.amount ?? 0)) * 100) / 100;
    });
    // 4) 疑似:金額相同,但入帳沒有末五碼或末五碼不屬於任何訂單(可能填錯);不自動確認
    const known5 = new Set(orders.map(o => o.last5).filter(Boolean));
    const candIdx = new Set();
    res.forEach(r => {
      const o = r.order; if (r.status !== 'unpaid' || o.amount == null) return;
      const list = freeBank(b => cents(b.amount) === cents(o.amount) && (!b.last5 || !known5.has(b.last5)));
      if (list.length) { r.status = 'suspect'; r.candidates = list.map(([b]) => b); list.forEach(([, i]) => candIdx.add(i)); }
    });

    const unmatchedBank = bank.map((b, i) => ({ b, i })).filter(({ i }) => !used.has(i)).map(({ b, i }) => ({ bank: b, candidate: candIdx.has(i) }));

    const sum = a => a.reduce((s, x) => s + x, 0);
    const received = sum(res.flatMap(r => r.bank.map(b => b.amount)));
    const due = sum(orders.map(o => o.amount ?? 0));
    const count = s => res.filter(r => r.status === s).length;
    return {
      results: res, unmatchedBank,
      summary: { orders: orders.length, due, received, outstanding: Math.round((due - received) * 100) / 100,
        paid: count('paid'), mismatch: count('mismatch'), suspect: count('suspect'), unpaid: count('unpaid'), unknownBank: unmatchedBank.length },
    };
  }

  // ---- XLSX(不靠任何套件:手寫最小的 zip「存放」格式)----
  const CRC_T = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = u8 => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  function zipStore(files) { // files: [[name, string]]
    const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
    const u16 = n => [n & 255, (n >>> 8) & 255], u32 = n => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
    for (const [name, text] of files) {
      const nm = enc.encode(name), data = enc.encode(text), crc = crc32(data);
      const common = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nm.length), ...u16(0)];
      parts.push(Uint8Array.from([0x50, 0x4B, 3, 4, ...common]), nm, data);
      cen.push(Uint8Array.from([0x50, 0x4B, 1, 2, ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), nm);
      off += 30 + nm.length + data.length;
    }
    const cenLen = cen.reduce((s, a) => s + a.length, 0);
    const end = Uint8Array.from([0x50, 0x4B, 5, 6, 0, 0, 0, 0, ...u16(files.length), ...u16(files.length), ...u32(cenLen), ...u32(off), 0, 0]);
    const all = [...parts, ...cen, end], out = new Uint8Array(all.reduce((s, a) => s + a.length, 0)); let p = 0;
    for (const a of all) { out.set(a, p); p += a.length; }
    return out;
  }
  const xe = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  const colName = i => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  // sheets: [{ name, rows }];第一列當表頭(粗體)。數字存成數字,其餘存成文字。
  function toXlsx(sheets) {
    const sheetXml = rows => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols><col min="1" max="' + Math.max(1, ...rows.map(r => r.length)) + '" width="18" customWidth="1"/></cols><sheetData>' +
      rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => {
        const ref = colName(ci) + (ri + 1), st = ri === 0 ? ' s="1"' : '';
        if (v === '' || v == null) return '';
        if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"' + st + '><v>' + v + '</v></c>';
        return '<c r="' + ref + '" t="inlineStr"' + st + '><is><t xml:space="preserve">' + xe(v) + '</t></is></c>';
      }).join('') + '</row>').join('') + '</sheetData></worksheet>';
    const files = [
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') + '</Types>'],
      ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets.map((s, i) => '<sheet name="' + xe(s.name.replace(/[\\\/?*\[\]:]/g, ' ').slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') + '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
      ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
      ...sheets.map((s, i) => ['xl/worksheets/sheet' + (i + 1) + '.xml', sheetXml(s.rows)]),
    ];
    return zipStore(files);
  }

  const fmt = n => (Math.round(n * 100) / 100).toLocaleString('en-US');
  // 給 LINE 群組貼用的未付款名單(未收 + 金額不符 + 疑似)
  function unpaidText(results, title) {
    const lines = results.filter(r => r.status !== 'paid').map(r => {
      const o = r.order, nm = o.name || (o.raw5 ? `末五碼 ${o.raw5}` : `第 ${o.row} 列`);
      if (r.status === 'mismatch') return `${nm} 應付 ${fmt(o.amount ?? 0)},收到 ${fmt(r.bank[0].amount)}(${r.diff < 0 ? '少' : '多'} ${fmt(Math.abs(r.diff))})`;
      return `${nm} ${o.amount != null ? fmt(o.amount) + ' 元' : ''}`.trim();
    });
    return (title ? title + '\n' : '') + (lines.length ? '尚未確認收款:\n' + lines.map(l => '・' + l).join('\n') : '全部已收款');
  }


  return { VERSION, parseCsv, toCsv, decodeBuffer, parseAmount, normalizeLast5, detectColumns, findHeaderRow,
    buildOrders, buildBank, reconcile, unpaidText, toHalf, toXlsx };
});
