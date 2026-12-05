/**
 * BIMA Meet — Backend Google Apps Script
 * ---------------------------------------
 * Menyimpan data meeting, daftar hadir, notulen dan action item ke Google Sheet.
 *
 * Cara pasang (ringkas, detail di README.md):
 * 1. Buat Google Sheet baru → Ekstensi → Apps Script → tempel file ini.
 * 2. Setelan proyek → Zona waktu: Asia/Makassar (atau sesuai kantor).
 * 3. Jalankan fungsi setup() sekali (izinkan akses).
 * 4. Terapkan → Deployment baru → Aplikasi web
 *      Jalankan sebagai : Saya
 *      Akses            : Siapa saja
 * 5. Salin URL Web App ke CONFIG.GAS_URL di index.html.
 */

const CFG = {
  MAX_PESERTA: 15,      // batas peserta per room
  STALE_MENIT: 3,       // peserta dianggap keluar jika tidak ada ping selama ini
  MAX_GAGAL_PIN: 5,     // salah PIN berturut-turut sebelum room dikunci sementara
  KUNCI_DETIK: 600      // lama kunci setelah terlalu banyak salah PIN (10 menit)
};

const SH = { MEETING: 'Meeting', HADIR: 'Kehadiran', NOTULEN: 'Notulen', ACTION: 'ActionItem' };

const HEAD = {
  Meeting:    ['Kode Room', 'Judul', 'Host', 'PIN Hash', 'Salt', 'Maks Peserta', 'Status', 'Dibuat', 'Selesai'],
  Kehadiran:  ['ID', 'Kode Room', 'Nama', 'Peer ID', 'Masuk', 'Keluar', 'Durasi (menit)', 'Terakhir Aktif'],
  Notulen:    ['Kode Room', 'Judul', 'Tanggal', 'Agenda', 'Catatan', 'Disimpan Oleh', 'Disimpan Pada'],
  ActionItem: ['Kode Room', 'No', 'Tugas', 'PIC', 'Target', 'Status', 'Disimpan Pada']
};

// Kolom (0-based) yang sering dipakai
const M = { CODE: 0, TITLE: 1, HOST: 2, HASH: 3, SALT: 4, MAX: 5, STATUS: 6, CREATED: 7, ENDED: 8 };
const H = { ID: 0, CODE: 1, NAME: 2, PEER: 3, IN: 4, OUT: 5, DUR: 6, SEEN: 7 };

/* ============ SETUP ============ */

function setup() {
  Object.keys(HEAD).forEach(sheet_);
  SpreadsheetApp.getActive().toast('Sheet BIMA Meet siap dipakai', 'BIMA Meet', 5);
}

function sheet_(name) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, HEAD[name].length).setValues([HEAD[name]])
      .setFontWeight('bold').setBackground('#E95225').setFontColor('#FFFFFF');
    sh.setFrozenRows(1);
  }
  return sh;
}

/* ============ ENTRY POINT ============ */

function doGet() {
  return json_({ ok: true, app: 'BIMA Meet API', time: new Date().toISOString() });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Format permintaan tidak valid' });
  }
  const fn = ACTIONS[req.action];
  if (!fn) return json_({ ok: false, error: 'Aksi tidak dikenal' });

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    return json_(fn(req));
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

const ACTIONS = {
  createMeeting: createMeeting_,
  checkRoom: checkRoom_,
  join: join_,
  ping: ping_,
  leave: leave_,
  attendance: attendance_,
  saveNotes: saveNotes_,
  endMeeting: endMeeting_
};

/* ============ AKSI ============ */

function createMeeting_(r) {
  const title = clean_(r.title, 100);
  const host = clean_(r.name, 60);
  const pin = String(r.pin || '');
  if (!title) throw new Error('Judul meeting wajib diisi');
  if (!host) throw new Error('Nama host wajib diisi');
  if (!/^\d{4,8}$/.test(pin)) throw new Error('PIN harus 4–8 digit angka');

  const sh = sheet_(SH.MEETING);
  const used = {};
  sh.getDataRange().getValues().slice(1).forEach(function (row) { used[norm_(row[M.CODE])] = true; });
  let code;
  do { code = newCode_(); } while (used[norm_(code)]);

  const salt = Utilities.getUuid();
  const now = new Date();
  sh.appendRow([code, title, host, hash_(salt, pin), salt, CFG.MAX_PESERTA, 'Aktif', now, '']);
  return { ok: true, room: code, title: title, host: host };
}

function checkRoom_(r) {
  const m = findMeeting_(r.room);
  const active = activeRows_(m.code);
  return { ok: true, room: m.code, title: m.title, host: m.host, active: active.length, max: m.max };
}

function join_(r) {
  const m = findMeeting_(r.room);
  const name = clean_(r.name, 60);
  const peerId = String(r.peerId || '');
  if (!name) throw new Error('Nama wajib diisi');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(peerId)) throw new Error('ID koneksi tidak valid');

  // Batasi percobaan PIN salah
  const cache = CacheService.getScriptCache();
  const failKey = 'pinfail_' + norm_(m.code);
  const fails = Number(cache.get(failKey) || 0);
  if (fails >= CFG.MAX_GAGAL_PIN) {
    throw new Error('Terlalu banyak PIN salah. Room dikunci sementara, coba lagi 10 menit lagi.');
  }
  if (hash_(m.salt, String(r.pin || '')) !== m.hash) {
    cache.put(failKey, String(fails + 1), CFG.KUNCI_DETIK);
    throw new Error('PIN salah. Sisa percobaan: ' + (CFG.MAX_GAGAL_PIN - fails - 1));
  }
  cache.remove(failKey);

  const active = activeRows_(m.code);
  if (active.length >= m.max) throw new Error('Room penuh (maks. ' + m.max + ' peserta)');

  const now = new Date();
  const id = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  sheet_(SH.HADIR).appendRow([id, m.code, name, peerId, now, '', '', now]);

  return {
    ok: true,
    attendId: id,
    room: m.code,
    title: m.title,
    host: m.host,
    max: m.max,
    startedAt: iso_(m.created),
    joinedAt: now.toISOString(),
    peers: active.map(function (a) {
      return { peerId: a.row[H.PEER], name: a.row[H.NAME], joinedAt: iso_(a.row[H.IN]) };
    })
  };
}

function ping_(r) {
  const a = findAttend_(r.attendId);
  const m = findMeeting_(a.row[H.CODE], true);
  if (a.row[H.OUT]) return { ok: true, closed: true, status: m.status };
  sheet_(SH.HADIR).getRange(a.rowNo, H.SEEN + 1).setValue(new Date());
  const active = activeRows_(a.row[H.CODE]).filter(function (x) { return x.row[H.ID] !== a.row[H.ID]; });
  return {
    ok: true,
    status: m.status,
    peers: active.map(function (x) {
      return { peerId: x.row[H.PEER], name: x.row[H.NAME], joinedAt: iso_(x.row[H.IN]) };
    })
  };
}

function leave_(r) {
  const a = findAttend_(r.attendId);
  if (!a.row[H.OUT]) closeAttend_(a.rowNo, a.row, new Date());
  return { ok: true };
}

function attendance_(r) {
  const a = findAttend_(r.attendId);
  const code = norm_(a.row[H.CODE]);
  const staleLimit = Date.now() - CFG.STALE_MENIT * 60000;
  const rows = sheet_(SH.HADIR).getDataRange().getValues().slice(1)
    .filter(function (x) { return norm_(x[H.CODE]) === code; })
    .map(function (x) {
      const out = x[H.OUT] ? iso_(x[H.OUT]) : '';
      const stale = !out && new Date(x[H.SEEN]).getTime() < staleLimit;
      return {
        name: x[H.NAME],
        in: iso_(x[H.IN]),
        out: out,
        dur: x[H.DUR] === '' ? '' : Number(x[H.DUR]),
        state: out ? 'Keluar' : (stale ? 'Terputus' : 'Di room')
      };
    });
  return { ok: true, rows: rows };
}

function saveNotes_(r) {
  const a = findAttend_(r.attendId);
  const m = findMeeting_(a.row[H.CODE], true);
  const now = new Date();
  const by = clean_(r.savedBy, 60) || a.row[H.NAME];

  // Notulen: satu baris per room (ditimpa saat disimpan ulang)
  const nSh = sheet_(SH.NOTULEN);
  const nVals = nSh.getDataRange().getValues();
  const record = [m.code, m.title, m.created, clean_(r.agenda, 5000), clean_(r.catatan, 20000), by, now];
  let found = 0;
  for (let i = 1; i < nVals.length; i++) {
    if (norm_(nVals[i][0]) === norm_(m.code)) { found = i + 1; break; }
  }
  if (found) nSh.getRange(found, 1, 1, record.length).setValues([record]);
  else nSh.appendRow(record);

  // Action item: hapus milik room ini lalu tulis ulang
  const aSh = sheet_(SH.ACTION);
  const aVals = aSh.getDataRange().getValues();
  for (let i = aVals.length - 1; i >= 1; i--) {
    if (norm_(aVals[i][0]) === norm_(m.code)) aSh.deleteRow(i + 1);
  }
  const items = (Array.isArray(r.actions) ? r.actions : []).slice(0, 100)
    .filter(function (x) { return x && clean_(x.task, 500); })
    .map(function (x, i) {
      return [m.code, i + 1, clean_(x.task, 500), clean_(x.pic, 80), clean_(x.due, 20),
              x.done ? 'Selesai' : 'Terbuka', now];
    });
  if (items.length) aSh.getRange(aSh.getLastRow() + 1, 1, items.length, items[0].length).setValues(items);

  return { ok: true, savedAt: now.toISOString(), items: items.length };
}

function endMeeting_(r) {
  const a = findAttend_(r.attendId);
  const m = findMeeting_(a.row[H.CODE], true);
  const now = new Date();
  sheet_(SH.MEETING).getRange(m.rowNo, M.STATUS + 1, 1, 3).setValues([['Selesai', m.created, now]]);

  const hSh = sheet_(SH.HADIR);
  const vals = hSh.getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    if (norm_(vals[i][H.CODE]) === norm_(m.code) && !vals[i][H.OUT]) closeAttend_(i + 1, vals[i], now);
  }
  return { ok: true };
}

/* ============ HELPER ============ */

function findMeeting_(room, allowEnded) {
  const key = norm_(room);
  if (!key) throw new Error('Kode room wajib diisi');
  const sh = sheet_(SH.MEETING);
  const vals = sh.getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    const row = vals[i];
    if (norm_(row[M.CODE]) === key) {
      if (!allowEnded && row[M.STATUS] !== 'Aktif') throw new Error('Meeting ini sudah selesai');
      return {
        rowNo: i + 1, code: row[M.CODE], title: row[M.TITLE], host: row[M.HOST],
        hash: row[M.HASH], salt: row[M.SALT], max: Number(row[M.MAX]) || CFG.MAX_PESERTA,
        status: row[M.STATUS], created: row[M.CREATED]
      };
    }
  }
  throw new Error('Kode room tidak ditemukan');
}

function findAttend_(id) {
  id = String(id || '');
  if (!id) throw new Error('Sesi tidak valid');
  const vals = sheet_(SH.HADIR).getDataRange().getValues();
  for (let i = vals.length - 1; i >= 1; i--) {
    if (String(vals[i][H.ID]) === id) return { rowNo: i + 1, row: vals[i] };
  }
  throw new Error('Sesi tidak ditemukan');
}

function activeRows_(code) {
  const key = norm_(code);
  const staleLimit = Date.now() - CFG.STALE_MENIT * 60000;
  const vals = sheet_(SH.HADIR).getDataRange().getValues();
  const out = [];
  for (let i = 1; i < vals.length; i++) {
    const row = vals[i];
    if (norm_(row[H.CODE]) !== key || row[H.OUT]) continue;
    if (new Date(row[H.SEEN]).getTime() < staleLimit) continue;
    out.push({ rowNo: i + 1, row: row });
  }
  return out;
}

function closeAttend_(rowNo, row, when) {
  const lastSeen = new Date(row[H.SEEN]);
  // Jika peserta terputus lama (tanpa sempat keluar), pakai waktu ping terakhir
  const end = (when.getTime() - lastSeen.getTime() > CFG.STALE_MENIT * 60000) ? lastSeen : when;
  const dur = Math.max(0, Math.round((end.getTime() - new Date(row[H.IN]).getTime()) / 60000));
  sheet_(SH.HADIR).getRange(rowNo, H.OUT + 1, 1, 2).setValues([[end, dur]]);
}

function newCode_() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += A.charAt(Math.floor(Math.random() * A.length));
  return 'BMA-' + s.slice(0, 3) + '-' + s.slice(3);
}

function norm_(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function clean_(s, max) { return String(s == null ? '' : s).trim().slice(0, max || 200); }

function hash_(salt, pin) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + pin, Utilities.Charset.UTF_8);
  return Utilities.base64Encode(bytes);
}

function iso_(d) {
  if (!d) return '';
  const t = new Date(d);
  return isNaN(t.getTime()) ? '' : t.toISOString();
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
