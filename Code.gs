/**
 * BIMA Meet — Backend Google Apps Script
 * ---------------------------------------
 * Menyimpan data meeting, daftar hadir, notulen dan action item ke Google Sheet.
 * Login peserta memakai PIN Digital Badge Fusion4 SmartGate (karyawanTbl.DigitalPIN di Supabase),
 * diverifikasi di sisi server lewat RPC meet_login.
 *
 * Cara pasang (ringkas, detail di README.md):
 * 1. Buat Google Sheet baru → Ekstensi → Apps Script → tempel file ini.
 * 2. Setelan proyek → Zona waktu: Asia/Makassar (atau sesuai kantor).
 * 3. Jalankan fungsi setup() sekali (izinkan akses, termasuk "terhubung ke layanan eksternal").
 * 4. Terapkan → Deployment baru → Aplikasi web
 *      Jalankan sebagai : Saya
 *      Akses            : Siapa saja
 * 5. Salin URL Web App ke CONFIG.GAS_URL di index.html.
 */

const CFG = {
  MAX_PESERTA: 15,      // batas peserta per room
  STALE_MENIT: 3,       // peserta dianggap keluar jika tidak ada ping selama ini
  BUKA_SEBELUM_MENIT: 15, // peserta boleh masuk sekian menit sebelum jadwal
  KOSONG_TUTUP_MENIT: 30, // meeting aktif tanpa peserta selama ini dianggap selesai
  MAKS_HARI_JADWAL: 90,   // jadwal paling jauh ke depan
  // Supabase Fusion4 SmartGate (publishable key memang aman untuk sisi klien)
  SUPABASE_URL: 'https://nhmpwjriextmbotmvvbu.supabase.co',
  SUPABASE_KEY: 'sb_publishable_XNqLw7iz873TtrLn9ag8dQ_AkL2rImz',
  // TURN server (wajib agar peserta beda jaringan bisa tersambung). Pilih salah satu cara.
  // Cukup diisi SEKALI lalu jalankan setup(): nilainya disimpan di Script Properties,
  // jadi saat Code.gs diganti versi baru, baris ini boleh dibiarkan kosong.
  // Cara 1: username & password kredensial dari dashboard Metered (menu Credentials)
  TURN_USERNAME: '',
  TURN_PASSWORD: '',
  // Cara 2: URL API kredensial Metered, contoh 'https://NAMAAPP.metered.live/api/v1/turn/credentials?apiKey=XXXX'
  TURN_API_URL: ''
};

const SH = { MEETING: 'Meeting', HADIR: 'Kehadiran', NOTULEN: 'Notulen', ITEMS: 'Pembahasan', SIGN: 'TandaTangan', PROFIL: 'Profil', LAMP: 'Lampiran' };
const STATUS_ITEM = ['Open', 'On Progress', 'Closed', 'Info'];

const HEAD = {
  Meeting:    ['Kode Room', 'Judul', 'Host', 'ID Host', 'Jadwal Mulai', 'Durasi (menit)', 'Agenda', 'Maks Peserta', 'Status', 'Dibuat', 'Dimulai', 'Selesai'],
  Kehadiran:  ['ID', 'Kode Room', 'ID Karyawan', 'Nama', 'Peer ID', 'Masuk', 'Keluar', 'Durasi (menit)', 'Terakhir Aktif', 'Jabatan', 'Hak MoM', 'Akses Notulen'],
  Notulen:    ['Kode Room', 'Judul', 'Tanggal', 'Agenda', 'Catatan', 'Disimpan Oleh', 'Disimpan Pada', 'Status', 'Versi', 'MoM Hash', 'Difinalisasi Oleh', 'Difinalisasi Pada'],
  Pembahasan: ['Kode Room', 'No', 'Topik Bahasan', 'PIC', 'Status', 'Target Date', 'Remarks', 'Disimpan Pada', 'Lampiran'],
  Lampiran:   ['ID File', 'Kode Room', 'Nama File', 'Ukuran (KB)', 'Lebar', 'Tinggi', 'Diunggah Oleh', 'Waktu'],
  Profil:     ['ID Karyawan', 'Nama', 'Foto', 'Diubah'],
  TandaTangan: ['Kode Verifikasi', 'Kode Room', 'Judul', 'ID Karyawan', 'Nama', 'Jabatan', 'Waktu', 'MoM Hash', 'Versi']
};

// Kolom (0-based) yang sering dipakai
const M = { CODE: 0, TITLE: 1, HOST: 2, HOSTID: 3, SCHED: 4, DUR: 5, AGENDA: 6, MAX: 7, STATUS: 8, CREATED: 9, STARTED: 10, ENDED: 11 };
const JOINABLE = { 'Terjadwal': true, 'Aktif': true };
const H = { ID: 0, CODE: 1, KID: 2, NAME: 3, PEER: 4, IN: 5, OUT: 6, DUR: 7, SEEN: 8, JAB: 9, EDIT: 10, TEMP: 11 };
const N = { CODE: 0, TITLE: 1, DATE: 2, AGENDA: 3, NOTES: 4, BY: 5, AT: 6, STATUS: 7, VER: 8, HASH: 9, FBY: 10, FAT: 11 };
const T = { CODE: 0, ROOM: 1, TITLE: 2, KID: 3, NAME: 4, JAB: 5, AT: 6, HASH: 7, VER: 8 };

let migratedItems_ = false;

/* ============ SETUP ============ */

function setup() {
  saveTurnProps_();
  migrateMeetingSheet_();
  migrateItemsSheet_();
  imgRoot_(); // memicu izin Google Drive untuk lampiran gambar
  Object.keys(HEAD).forEach(function (name) {
    const sh = sheet_(name);
    // pastikan baris judul sesuai versi terbaru
    sh.getRange(1, 1, 1, HEAD[name].length).setValues([HEAD[name]])
      .setFontWeight('bold').setBackground('#E95225').setFontColor('#FFFFFF');
  });
  // uji koneksi ke Supabase (sekaligus memicu izin layanan eksternal)
  UrlFetchApp.fetch(CFG.SUPABASE_URL + '/rest/v1/', { headers: { apikey: CFG.SUPABASE_KEY }, muteHttpExceptions: true });
  SpreadsheetApp.getActive().toast('Sheet BIMA Meet siap dipakai', 'BIMA Meet', 5);
}

// Ubah sheet Meeting versi lama (8 kolom) ke format terjadwal (12 kolom)
function migrateMeetingSheet_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SH.MEETING);
  if (!sh) return;
  const vals = sh.getDataRange().getValues();
  if (String(vals[0][4]) !== 'Maks Peserta') return;
  const rows = vals.slice(1).map(function (o) {
    return [o[0], o[1], o[2], o[3], o[6], 60, '', o[4], o[5], o[6], o[6], o[7]];
  });
  sh.clearContents();
  sh.getRange(1, 1, 1, HEAD.Meeting.length).setValues([HEAD.Meeting]);
  if (rows.length) sh.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
}

// Sisipkan kolom Target Date (sebelum Remarks) di sheet Pembahasan versi lama
function migrateItemsSheet_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SH.ITEMS);
  if (!sh || String(sh.getRange(1, 6).getValue()) !== 'Remarks') return;
  sh.insertColumnBefore(6);
  sh.getRange(1, 1, 1, HEAD.Pembahasan.length).setValues([HEAD.Pembahasan])
    .setFontWeight('bold').setBackground('#E95225').setFontColor('#FFFFFF');
}

function sheet_(name) {
  if (name === SH.ITEMS && !migratedItems_) { migratedItems_ = true; migrateItemsSheet_(); }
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

  if (NO_LOCK[req.action]) {
    try { return json_(fn(req)); } catch (err) { return json_({ ok: false, error: String((err && err.message) || err) }); }
  }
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
  searchKaryawan: searchKaryawan_,
  createMeeting: createMeeting_,
  listMyMeetings: listMyMeetings_,
  listUpcoming: listUpcoming_,
  cancelMeeting: cancelMeeting_,
  checkRoom: checkRoom_,
  join: join_,
  ping: ping_,
  leave: leave_,
  attendance: attendance_,
  saveNotes: saveNotes_,
  getMom: getMom_,
  finalizeMom: finalizeMom_,
  reviseMom: reviseMom_,
  signMom: signMom_,
  verifySign: verifySign_,
  setPhoto: setPhoto_,
  endMeeting: endMeeting_,
  uploadImage: uploadImage_,
  grantNotes: grantNotes_,
  getImages: getImages_
};
// Aksi yang tidak perlu mengantre kunci script (tidak mengubah data sheet yang dibaca bersamaan)
const NO_LOCK = { uploadImage: true, getImages: true };

/* ---------- Lampiran gambar MoM (disimpan di Google Drive, daftar di sheet Lampiran) ---------- */
function imgRoot_() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('IMG_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (_) {} }
  const f = DriveApp.createFolder('BIMA Meet - Lampiran MoM');
  p.setProperty('IMG_FOLDER_ID', f.getId());
  return f;
}

function uploadImage_(r) {
  const a = findAttend_(r.attendId);
  requireNotes_(a);
  const room = String(a.row[H.CODE]);
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+\/=]+)$/.exec(String(r.data || ''));
  if (!m) throw new Error('Format gambar tidak valid');
  if (m[1].length > 2000000) throw new Error('Gambar terlalu besar');
  const root = imgRoot_();
  const it = root.getFoldersByName(room);
  const folder = it.hasNext() ? it.next() : root.createFolder(room);
  const name = clean_(r.name, 80).replace(/[^\w .()-]/g, '') || 'gambar';
  const bytes = Utilities.base64Decode(m[1]);
  const file = folder.createFile(Utilities.newBlob(bytes, 'image/jpeg', name.replace(/\.\w+$/, '') + '.jpg'));
  const w = Math.round(Number(r.w)) || 0, h = Math.round(Number(r.h)) || 0;
  sheet_(SH.LAMP).appendRow([file.getId(), room, name, Math.round(bytes.length / 1024), w, h, a.row[H.NAME], new Date()]);
  return { ok: true, id: file.getId(), w: w, h: h };
}

function getImages_(r) {
  const a = findAttend_(r.attendId);
  const room = norm_(a.row[H.CODE]);
  const want = (Array.isArray(r.ids) ? r.ids : []).slice(0, 8).map(String);
  // hanya file yang terdaftar untuk room ini yang boleh dibaca
  const allowed = {};
  sheet_(SH.LAMP).getDataRange().getValues().slice(1).forEach(function (x) { if (norm_(x[1]) === room) allowed[String(x[0])] = true; });
  const out = {};
  want.forEach(function (id) {
    if (!allowed[id]) return;
    try { out[id] = 'data:image/jpeg;base64,' + Utilities.base64Encode(DriveApp.getFileById(id).getBlob().getBytes()); } catch (_) {}
  });
  return { ok: true, images: out };
}

/* ============ AKSI ============ */

function searchKaryawan_(r) {
  const q = clean_(r.q, 60);
  if (q.length < 2) return { ok: true, rows: [] };
  const rows = rpc_('meet_search_karyawan', { p_query: q }) || [];
  return { ok: true, rows: rows.map(function (x) { return { id: x.id, nama: x.nama, kualifikasi: x.kualifikasi || '', canHost: !!x.can_host }; }) };
}

function createMeeting_(r) {
  const title = clean_(r.title, 100);
  if (!title) throw new Error('Judul meeting wajib diisi');
  const user = login_(r.karyawanId, r.pin);
  if (!user.can_host) throw new Error('Hanya karyawan dengan kode PIC MEET atau ALL yang bisa membuat meeting.');

  const now = new Date();
  let sched = now, status = 'Aktif', started = now;
  if (r.scheduledAt) {
    sched = new Date(r.scheduledAt);
    if (isNaN(sched.getTime())) throw new Error('Jadwal tidak valid');
    if (sched.getTime() < now.getTime() - 5 * 60000) throw new Error('Jadwal sudah lewat. Pilih waktu yang akan datang.');
    if (sched.getTime() > now.getTime() + CFG.MAKS_HARI_JADWAL * 86400000) throw new Error('Jadwal maksimal ' + CFG.MAKS_HARI_JADWAL + ' hari ke depan');
    status = 'Terjadwal'; started = '';
  }
  const dur = Math.min(480, Math.max(15, Number(r.duration) || 60));
  const agenda = clean_(r.agenda, 2000);

  const sh = sheet_(SH.MEETING);
  const used = {};
  sh.getDataRange().getValues().slice(1).forEach(function (row) { used[norm_(row[M.CODE])] = true; });
  let code;
  do { code = newCode_(); } while (used[norm_(code)]);

  sh.appendRow([code, title, user.nama, user.id, sched, dur, agenda, CFG.MAX_PESERTA, status, now, started, '']);
  return { ok: true, room: code, title: title, host: user.nama, status: status, scheduledAt: sched.toISOString(), duration: dur };
}

function listMyMeetings_(r) {
  const user = login_(r.karyawanId, r.pin);
  const rows = sheet_(SH.MEETING).getDataRange().getValues().slice(1)
    .filter(function (x) { return String(x[M.HOSTID]) === String(user.id) && JOINABLE[x[M.STATUS]]; })
    .map(function (x) {
      return { room: x[M.CODE], title: x[M.TITLE], host: x[M.HOST], status: x[M.STATUS],
               scheduledAt: iso_(x[M.SCHED] || x[M.CREATED]), duration: Number(x[M.DUR]) || 60, agenda: x[M.AGENDA] || '' };
    })
    .sort(function (a, b) { return a.scheduledAt < b.scheduledAt ? -1 : 1; });
  return { ok: true, name: user.nama, rows: rows };
}

// Daftar publik untuk halaman depan: meeting terjadwal (14 hari ke depan) dan yang sedang berlangsung
function listUpcoming_() {
  const now = Date.now(), until = now + 14 * 86400000;
  const staleLimit = now - CFG.STALE_MENIT * 60000;
  const live = {};
  sheet_(SH.HADIR).getDataRange().getValues().slice(1).forEach(function (h) {
    if (!h[H.OUT] && new Date(h[H.SEEN]).getTime() >= staleLimit) live[norm_(h[H.CODE])] = (live[norm_(h[H.CODE])] || 0) + 1;
  });
  const rows = [];
  sheet_(SH.MEETING).getDataRange().getValues().slice(1).forEach(function (x) {
    const st = x[M.STATUS], code = norm_(x[M.CODE]);
    const sched = new Date(x[M.SCHED] || x[M.CREATED]).getTime(), dur = Number(x[M.DUR]) || 60;
    if (st === 'Aktif' && live[code]) {
      rows.push({ room: x[M.CODE], title: x[M.TITLE], host: x[M.HOST], status: 'Aktif', scheduledAt: iso_(x[M.STARTED] || x[M.SCHED]), duration: dur, active: live[code] });
    } else if (st === 'Terjadwal' && sched + dur * 60000 >= now && sched <= until) {
      rows.push({ room: x[M.CODE], title: x[M.TITLE], host: x[M.HOST], status: 'Terjadwal', scheduledAt: iso_(x[M.SCHED]), duration: dur, active: 0 });
    }
  });
  rows.sort(function (a, b) { return a.status !== b.status ? (a.status === 'Aktif' ? -1 : 1) : (a.scheduledAt < b.scheduledAt ? -1 : 1); });
  return { ok: true, rows: rows.slice(0, 50) };
}

function cancelMeeting_(r) {
  const user = login_(r.karyawanId, r.pin);
  const m = findMeeting_(r.room, true);
  if (String(m.hostId) !== String(user.id)) throw new Error('Hanya pembuat meeting yang bisa membatalkan.');
  if (m.status !== 'Terjadwal') throw new Error('Hanya meeting yang belum dimulai yang bisa dibatalkan.');
  const sh = sheet_(SH.MEETING);
  sh.getRange(m.rowNo, M.STATUS + 1).setValue('Dibatalkan');
  sh.getRange(m.rowNo, M.ENDED + 1).setValue(new Date());
  return { ok: true };
}

function checkRoom_(r) {
  const m = findMeeting_(r.room);
  if (expireIfAbandoned_(m)) throw new Error('Meeting ini sudah selesai');
  const active = activeRows_(m.code);
  return { ok: true, room: m.code, title: m.title, host: m.host, active: active.length, max: m.max,
           status: m.status, scheduledAt: iso_(m.sched), duration: m.duration,
           opensAt: new Date(new Date(m.sched).getTime() - CFG.BUKA_SEBELUM_MENIT * 60000).toISOString() };
}

function join_(r) {
  const m = findMeeting_(r.room);
  const peerId = String(r.peerId || '');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(peerId)) throw new Error('ID koneksi tidak valid');
  const user = login_(r.karyawanId, r.pin);
  if (expireIfAbandoned_(m)) throw new Error('Meeting ini sudah selesai');
  const canEdit = !!user.can_host || String(m.hostId) === String(user.id);

  const now = new Date();
  let startedAt = m.started || m.created;
  if (m.status === 'Terjadwal') {
    const opens = new Date(new Date(m.sched).getTime() - CFG.BUKA_SEBELUM_MENIT * 60000);
    const isHost = String(m.hostId) === String(user.id) || user.can_host;
    if (now < opens && !isHost) {
      throw new Error('Meeting belum dibuka. Peserta bisa masuk mulai ' + fmt_(opens) + ' (' + CFG.BUKA_SEBELUM_MENIT + ' menit sebelum jadwal ' + fmt_(m.sched) + ').');
    }
    const msh = sheet_(SH.MEETING);
    msh.getRange(m.rowNo, M.STATUS + 1).setValue('Aktif');
    msh.getRange(m.rowNo, M.STARTED + 1).setValue(now);
    startedAt = now;
  }
  // Tutup sesi lama orang yang sama di room ini (misalnya refresh / pindah perangkat)
  const hSh = sheet_(SH.HADIR);
  const vals = hSh.getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    if (norm_(vals[i][H.CODE]) === norm_(m.code) && String(vals[i][H.KID]) === String(user.id) && !vals[i][H.OUT]) {
      closeAttend_(i + 1, vals[i], now);
    }
  }

  const active = activeRows_(m.code);
  if (active.length >= m.max) throw new Error('Room penuh (maks. ' + m.max + ' peserta)');

  const id = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  hSh.appendRow([id, m.code, user.id, user.nama, peerId, now, '', '', now, user.kualifikasi || '', canEdit]);

  return {
    ok: true,
    attendId: id,
    name: user.nama,
    karyawanId: user.id,
    canEdit: canEdit,
    hostId: m.hostId,
    room: m.code,
    title: m.title,
    host: m.host,
    max: m.max,
    startedAt: iso_(startedAt),
    agenda: m.agenda,
    photo: (findProfil_(user.id) || {}).photo || '',
    iceServers: iceServers_(),
    badgePhoto: user.foto || '',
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
        jabatan: x[H.JAB] || '',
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
  requireNotes_(a);
  const m = findMeeting_(a.row[H.CODE], true);
  const cur = findNotulen_(m.code);
  if (cur && cur.row[N.STATUS] === 'Final') {
    throw new Error('MoM sudah difinalisasi dan sedang ditandatangani. Host perlu klik "Revisi MoM" dulu untuk mengubah.');
  }
  return writeNotes_(m, r, clean_(r.savedBy, 60) || a.row[H.NAME]);
}

function writeNotes_(m, r, by) {
  const now = new Date();
  // Notulen: satu baris per room (ditimpa saat disimpan ulang). Kolom status/hash tidak disentuh di sini.
  const nSh = sheet_(SH.NOTULEN);
  const record = [m.code, m.title, m.started || m.sched, clean_(r.agenda, 5000), '', by, now];
  const cur = findNotulen_(m.code);
  let rowNo;
  if (cur) { rowNo = cur.rowNo; nSh.getRange(rowNo, 1, 1, record.length).setValues([record]); }
  else { nSh.appendRow(record.concat(['Draft', 0, '', '', ''])); rowNo = nSh.getLastRow(); }

  // Hasil pembahasan: hapus milik room ini lalu tulis ulang
  const iSh = sheet_(SH.ITEMS);
  const iVals = iSh.getDataRange().getValues();
  for (let i = iVals.length - 1; i >= 1; i--) {
    if (norm_(iVals[i][0]) === norm_(m.code)) iSh.deleteRow(i + 1);
  }
  const items = cleanItems_(r.items).map(function (x, i) {
    return [m.code, i + 1, x.topic, x.pic, x.status, x.target, x.remarks, now, x.imgs.map(function (g) { return g.id + '|' + g.w + '|' + g.h; }).join(',')];
  });
  if (items.length) iSh.getRange(iSh.getLastRow() + 1, 1, items.length, items[0].length).setValues(items);

  return { ok: true, savedAt: now.toISOString(), items: items.length, rowNo: rowNo };
}

/* ---------- MoM: finalisasi & tanda tangan digital ---------- */

function getMom_(r) {
  const a = findAttend_(r.attendId);
  return { ok: true, mom: momState_(a.row[H.CODE]) };
}

function finalizeMom_(r) {
  const a = findAttend_(r.attendId);
  requireEditor_(a);
  const m = findMeeting_(a.row[H.CODE], true);
  const by = a.row[H.NAME];
  const content = momContent_(m, r);
  const hash = sha256Hex_(JSON.stringify(content));
  const cur = findNotulen_(m.code);
  if (cur && cur.row[N.STATUS] === 'Final') {
    if (cur.row[N.HASH] === hash) return { ok: true, mom: momState_(m.code) };
    throw new Error('MoM sudah final. Klik "Revisi MoM" dulu sebelum mengubah isinya.');
  }
  const res = writeNotes_(m, r, by);
  const nSh = sheet_(SH.NOTULEN);
  const prevVer = Number(nSh.getRange(res.rowNo, N.VER + 1).getValue()) || 0;
  const now = new Date();
  nSh.getRange(res.rowNo, N.STATUS + 1, 1, 5).setValues([['Final', prevVer + 1, hash, by, now]]);
  return { ok: true, mom: momState_(m.code) };
}

function reviseMom_(r) {
  const a = findAttend_(r.attendId);
  requireEditor_(a);
  const cur = findNotulen_(a.row[H.CODE]);
  if (!cur || cur.row[N.STATUS] !== 'Final') return { ok: true, mom: momState_(a.row[H.CODE]) };
  sheet_(SH.NOTULEN).getRange(cur.rowNo, N.STATUS + 1).setValue('Draft');
  return { ok: true, mom: momState_(a.row[H.CODE]) };
}

function signMom_(r) {
  const a = findAttend_(r.attendId);
  const code = a.row[H.CODE];
  const cur = findNotulen_(code);
  if (!cur || cur.row[N.STATUS] !== 'Final') throw new Error('MoM belum difinalisasi oleh host.');
  if (String(r.hash || '') !== String(cur.row[N.HASH])) throw new Error('Versi MoM sudah berubah. Muat ulang tab Notulen lalu tanda tangani versi terbaru.');

  const sSh = sheet_(SH.SIGN);
  const vals = sSh.getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    if (norm_(vals[i][T.ROOM]) === norm_(code) && String(vals[i][T.KID]) === String(a.row[H.KID]) && vals[i][T.HASH] === cur.row[N.HASH]) {
      return { ok: true, already: true, mom: momState_(code) };
    }
  }
  const sigCode = 'SIG-' + Utilities.getUuid().replace(/-/g, '').toUpperCase().slice(0, 10);
  sSh.appendRow([sigCode, code, cur.row[N.TITLE], a.row[H.KID], a.row[H.NAME], a.row[H.JAB] || '', new Date(), cur.row[N.HASH], cur.row[N.VER]]);
  return { ok: true, code: sigCode, mom: momState_(code) };
}

function verifySign_(r) {
  const key = String(r.code || '').trim().toUpperCase();
  if (!/^SIG-[A-Z0-9]{10}$/.test(key)) throw new Error('Kode verifikasi tidak valid');
  const vals = sheet_(SH.SIGN).getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    if (String(vals[i][T.CODE]).toUpperCase() === key) {
      const s = vals[i];
      const cur = findNotulen_(s[T.ROOM]);
      const valid = !!cur && cur.row[N.STATUS] === 'Final' && cur.row[N.HASH] === s[T.HASH];
      let mDate = '';
      try { const m = findMeeting_(s[T.ROOM], true); mDate = iso_(m.started || m.sched); } catch (_) {}
      return { ok: true, sign: {
        code: s[T.CODE], room: s[T.ROOM], title: s[T.TITLE], name: s[T.NAME], jabatan: s[T.JAB],
        signedAt: iso_(s[T.AT]), version: s[T.VER], hash: s[T.HASH], meetingAt: mDate,
        valid: valid,
        reason: valid ? 'Tanda tangan sah untuk MoM versi final saat ini.' :
          (cur && cur.row[N.STATUS] !== 'Final' ? 'MoM sedang direvisi, tanda tangan ini menunggu versi final baru.' : 'MoM telah direvisi setelah tanda tangan ini dibuat.')
      } };
    }
  }
  throw new Error('Kode verifikasi tidak ditemukan');
}

function momState_(code) {
  const cur = findNotulen_(code);
  if (!cur) return { status: 'Draft', version: 0, hash: '', signatures: [] };
  const row = cur.row;
  const items = sheet_(SH.ITEMS).getDataRange().getValues().slice(1)
    .filter(function (x) { return norm_(x[0]) === norm_(code); })
    .sort(function (a, b) { return Number(a[1]) - Number(b[1]); })
    .map(function (x) { return { topic: String(x[2] || ''), pic: String(x[3] || ''), status: String(x[4] || 'Open'), target: dateStr_(x[5]), remarks: String(x[6] || ''), imgs: parseImgs_(x[8]) }; });
  const sigs = sheet_(SH.SIGN).getDataRange().getValues().slice(1)
    .filter(function (x) { return norm_(x[T.ROOM]) === norm_(code) && row[N.HASH] && x[T.HASH] === row[N.HASH]; })
    .map(function (x) { return { code: x[T.CODE], karyawanId: x[T.KID], name: x[T.NAME], jabatan: x[T.JAB], signedAt: iso_(x[T.AT]) }; });
  return {
    status: row[N.STATUS] || 'Draft', version: Number(row[N.VER]) || 0, hash: row[N.HASH] || '',
    finalBy: row[N.FBY] || '', finalAt: iso_(row[N.FAT]),
    agenda: String(row[N.AGENDA] || ''), items: items,
    signatures: row[N.STATUS] === 'Final' ? sigs : []
  };
}

function momContent_(m, r) {
  return {
    room: m.code, title: m.title,
    agenda: clean_(r.agenda, 5000),
    items: cleanItems_(r.items).map(function (x) { return [x.topic, x.pic, x.status, x.target, x.remarks].concat(x.imgs.length ? [x.imgs.map(function (g) { return g.id; })] : []); })
  };
}

// Target Date: simpan YYYY-MM-DD (atau teks bebas pendek)
function dateStr_(v) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return clean_(v, 40);
}

function cleanImgs_(list) {
  return (Array.isArray(list) ? list : []).slice(0, 30)
    .filter(function (g) { return g && /^[\w-]{10,80}$/.test(String(g.id)); })
    .map(function (g) { return { id: String(g.id), w: Math.round(Number(g.w)) || 0, h: Math.round(Number(g.h)) || 0 }; });
}
function parseImgs_(v) {
  return cleanImgs_(String(v || '').split(',').filter(String).map(function (t) { const p = t.split('|'); return { id: p[0], w: p[1], h: p[2] }; }));
}

function cleanItems_(list) {
  return (Array.isArray(list) ? list : []).slice(0, 100)
    .filter(function (x) { return x && clean_(x.topic, 1000); })
    .map(function (x) {
      const st = STATUS_ITEM.indexOf(String(x.status)) >= 0 ? String(x.status) : 'Open';
      return { topic: clean_(x.topic, 1000), pic: clean_(x.pic, 80), status: st, target: dateStr_(x.target), remarks: clean_(x.remarks, 1000), imgs: cleanImgs_(x.imgs) };
    });
}

/* ---------- TURN server: Cloudflare (jika diisi), penyedia lain via TURN_URLS, atau Metered ---------- */
function turnCfg_() {
  const p = PropertiesService.getScriptProperties();
  return {
    user: CFG.TURN_USERNAME || p.getProperty('TURN_USERNAME') || '',
    pass: CFG.TURN_PASSWORD || p.getProperty('TURN_PASSWORD') || '',
    url: CFG.TURN_API_URL || p.getProperty('TURN_API_URL') || ''
  };
}

function saveTurnProps_() {
  const p = PropertiesService.getScriptProperties();
  if (CFG.TURN_USERNAME && CFG.TURN_PASSWORD) p.setProperties({ TURN_USERNAME: CFG.TURN_USERNAME, TURN_PASSWORD: CFG.TURN_PASSWORD });
  if (CFG.TURN_API_URL) p.setProperty('TURN_API_URL', CFG.TURN_API_URL);
}

// Cloudflare Realtime TURN: kredensial sementara (24 jam) dari API, di-cache 6 jam.
// Isi Script Properties: CF_TURN_KEY_ID dan CF_TURN_TOKEN (jangan ditulis di kode).
function cloudflareIce_(fresh) {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('CF_TURN_KEY_ID'), tok = p.getProperty('CF_TURN_TOKEN');
  if (!id || !tok) return null;
  const cache = CacheService.getScriptCache();
  if (!fresh) { const hit = cache.get('ice_cf'); if (hit) return JSON.parse(hit); }
  try {
    const res = UrlFetchApp.fetch('https://rtc.live.cloudflare.com/v1/turn/keys/' + encodeURIComponent(id.trim()) + '/credentials/generate-ice-servers', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + tok.trim() }, payload: JSON.stringify({ ttl: 86400 })
    });
    const code = res.getResponseCode();
    if (code !== 200 && code !== 201) { Logger.log('Cloudflare TURN HTTP ' + code + ': ' + res.getContentText().slice(0, 300)); return null; }
    const body = JSON.parse(res.getContentText());
    let list = Array.isArray(body.iceServers) ? body.iceServers : (body.iceServers ? [body.iceServers] : []);
    // browser memblokir port 53, buang alamat itu
    list = list.map(function (x) {
      const urls = (Array.isArray(x.urls) ? x.urls : [x.urls]).filter(function (u) { return u && !/:53(\?|$)/.test(u); });
      const o = { urls: urls }; if (x.username) { o.username = x.username; o.credential = x.credential; } return o;
    }).filter(function (x) { return x.urls.length; });
    if (!list.length) return null;
    cache.put('ice_cf', JSON.stringify(list), 21600);
    return list;
  } catch (e) { Logger.log('Cloudflare TURN error: ' + e); return null; }
}

function iceServers_() {
  const cf = cloudflareIce_();
  if (cf) return cf;
  const tc = turnCfg_();
  // Penyedia lain (mis. ExpressTURN): isi Script Properties TURN_URLS (dipisah koma),
  // contoh: turn:relay1.expressturn.com:3478?transport=udp,turn:relay1.expressturn.com:3478?transport=tcp,turns:relay1.expressturn.com:443?transport=tcp
  const custom = String(PropertiesService.getScriptProperties().getProperty('TURN_URLS') || '')
    .split(',').map(function (x) { return x.trim(); }).filter(function (x) { return /^turns?:/.test(x); });
  if (tc.user && tc.pass && custom.length) {
    const stun = custom[0].replace(/^turns?:([^:?]+).*$/, 'stun:$1:3478');
    return [{ urls: stun }, { urls: custom, username: tc.user, credential: tc.pass }];
  }
  if (tc.user && tc.pass) {
    const u = tc.user, c = tc.pass;
    return [
      { urls: 'stun:stun.relay.metered.ca:80' },
      { urls: 'turn:global.relay.metered.ca:80', username: u, credential: c },
      { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: u, credential: c },
      { urls: 'turn:global.relay.metered.ca:443', username: u, credential: c },
      { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: u, credential: c }
    ];
  }
  if (!tc.url) return [];
  const cache = CacheService.getScriptCache();
  const hit = cache.get('ice_servers');
  if (hit) return JSON.parse(hit);
  try {
    const res = UrlFetchApp.fetch(tc.url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return [];
    const list = JSON.parse(res.getContentText());
    if (!Array.isArray(list)) return [];
    cache.put('ice_servers', JSON.stringify(list), 21600);
    return list;
  } catch (e) { return []; }
}

// Jalankan manual dari editor untuk mengecek TURN sudah benar
function testTurn() {
  saveTurnProps_();
  CacheService.getScriptCache().removeAll(['ice_servers', 'ice_cf']);
  const cf = cloudflareIce_(true);
  Logger.log(cf ? 'Memakai Cloudflare TURN' : 'Cloudflare TURN belum diisi / gagal, memakai Metered');
  const list = iceServers_();
  Logger.log(list.length ? ('OK, ' + list.length + ' server TURN/STUN diterima: ' + list.map(function (x) { return x.urls; }).join(', ')) : 'GAGAL: isi TURN_USERNAME + TURN_PASSWORD (atau TURN_API_URL) di CFG');
}

/* ---------- foto profil (disimpan per ID karyawan, dipakai lagi di meeting berikutnya) ---------- */
function setPhoto_(r) {
  const a = findAttend_(r.attendId);
  const photo = String(r.photo || '');
  const sh = sheet_(SH.PROFIL);
  const cur = findProfil_(a.row[H.KID]);
  if (!photo) {
    if (cur) sh.deleteRow(cur.rowNo);
    return { ok: true, photo: '' };
  }
  if (!/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+\/=]+$/.test(photo)) throw new Error('Format foto tidak valid');
  if (photo.length > 45000) throw new Error('Ukuran foto terlalu besar');
  const rec = [a.row[H.KID], a.row[H.NAME], photo, new Date()];
  if (cur) sh.getRange(cur.rowNo, 1, 1, rec.length).setValues([rec]);
  else sh.appendRow(rec);
  return { ok: true, photo: photo };
}

function findProfil_(kid) {
  const vals = sheet_(SH.PROFIL).getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    if (String(vals[i][0]) === String(kid)) return { rowNo: i + 1, photo: String(vals[i][2] || '') };
  }
  return null;
}

function findNotulen_(code) {
  const vals = sheet_(SH.NOTULEN).getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    if (norm_(vals[i][N.CODE]) === norm_(code)) return { rowNo: i + 1, row: vals[i] };
  }
  return null;
}

function sha256Hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function endMeeting_(r) {
  const a = findAttend_(r.attendId);
  requireEditor_(a);
  const m = findMeeting_(a.row[H.CODE], true);
  const now = new Date();
  const msh = sheet_(SH.MEETING);
  msh.getRange(m.rowNo, M.STATUS + 1).setValue('Selesai');
  msh.getRange(m.rowNo, M.ENDED + 1).setValue(now);

  const hSh = sheet_(SH.HADIR);
  const vals = hSh.getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    if (norm_(vals[i][H.CODE]) === norm_(m.code) && !vals[i][H.OUT]) closeAttend_(i + 1, vals[i], now);
  }
  return { ok: true };
}

/* ============ HELPER ============ */

// Hak menulis MoM & mengakhiri meeting: pembuat meeting atau karyawan dengan PIC MEET/ALL
// Akses notulen sementara (diberi PIC/host): boleh mengisi & impor notulen, tidak boleh finalisasi/akhiri meeting
function requireNotes_(a) {
  const t = a.row[H.TEMP];
  if (t === true || String(t).toUpperCase() === 'TRUE') return;
  requireEditor_(a);
}

function grantNotes_(r) {
  const a = findAttend_(r.attendId);
  requireEditor_(a);
  const room = norm_(a.row[H.CODE]), kid = String(r.kid || ''), on = !!r.on;
  if (!kid) throw new Error('Peserta tidak valid');
  const sh = sheet_(SH.HADIR);
  if (!sh.getRange(1, H.TEMP + 1).getValue()) sh.getRange(1, H.TEMP + 1).setValue(HEAD.Kehadiran[H.TEMP]).setFontWeight('bold').setBackground('#E95225').setFontColor('#FFFFFF');
  const vals = sh.getDataRange().getValues();
  let n = 0;
  for (let i = 1; i < vals.length; i++) {
    if (norm_(vals[i][H.CODE]) === room && String(vals[i][H.KID]) === kid && !vals[i][H.OUT]) { sh.getRange(i + 1, H.TEMP + 1).setValue(on ? true : ''); n++; }
  }
  if (!n) throw new Error('Peserta tidak sedang berada di meeting ini');
  return { ok: true, on: on };
}

function requireEditor_(a) {
  const v = a.row[H.EDIT];
  if (!(v === true || String(v).toUpperCase() === 'TRUE')) {
    throw new Error('Hanya pembuat meeting atau PIC dengan hak MoM (MEET/ALL) yang bisa melakukan ini.');
  }
}

// Meeting "Aktif" yang ditinggal semua peserta lebih dari KOSONG_TUTUP_MENIT otomatis ditutup
function expireIfAbandoned_(m) {
  if (m.status !== 'Aktif') return false;
  const key = norm_(m.code), now = Date.now(), staleLimit = now - CFG.STALE_MENIT * 60000;
  let last = new Date(m.started || m.created).getTime(), anyActive = false;
  sheet_(SH.HADIR).getDataRange().getValues().slice(1).forEach(function (h) {
    if (norm_(h[H.CODE]) !== key) return;
    const seen = new Date(h[H.SEEN]).getTime(), out = h[H.OUT] ? new Date(h[H.OUT]).getTime() : 0;
    if (!h[H.OUT] && seen >= staleLimit) anyActive = true;
    last = Math.max(last, seen || 0, out || 0);
  });
  if (anyActive || now - last < CFG.KOSONG_TUTUP_MENIT * 60000) return false;
  const msh = sheet_(SH.MEETING);
  msh.getRange(m.rowNo, M.STATUS + 1).setValue('Selesai');
  msh.getRange(m.rowNo, M.ENDED + 1).setValue(new Date(last));
  return true;
}

function findMeeting_(room, allowEnded) {
  const key = norm_(room);
  if (!key) throw new Error('Kode room wajib diisi');
  const sh = sheet_(SH.MEETING);
  const vals = sh.getDataRange().getValues();
  for (let i = 1; i < vals.length; i++) {
    const row = vals[i];
    if (norm_(row[M.CODE]) === key) {
      if (!allowEnded && !JOINABLE[row[M.STATUS]]) {
        throw new Error(row[M.STATUS] === 'Dibatalkan' ? 'Meeting ini sudah dibatalkan' : 'Meeting ini sudah selesai');
      }
      return {
        rowNo: i + 1, code: row[M.CODE], title: row[M.TITLE], host: row[M.HOST], hostId: row[M.HOSTID],
        sched: row[M.SCHED] || row[M.CREATED], duration: Number(row[M.DUR]) || 60, agenda: String(row[M.AGENDA] || ''),
        max: Number(row[M.MAX]) || CFG.MAX_PESERTA,
        status: row[M.STATUS], created: row[M.CREATED], started: row[M.STARTED]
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

function fmt_(d) {
  return Utilities.formatDate(new Date(d), Session.getScriptTimeZone(), "EEE dd/MM/yyyy HH:mm");
}

function norm_(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function clean_(s, max) { return String(s == null ? '' : s).trim().slice(0, max || 200); }

function rpc_(fn, payload) {
  const res = UrlFetchApp.fetch(CFG.SUPABASE_URL + '/rest/v1/rpc/' + fn, {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: CFG.SUPABASE_KEY },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code >= 300) throw new Error('Server data karyawan tidak merespons (' + code + ')');
  return JSON.parse(res.getContentText() || 'null');
}

function login_(karyawanId, pin) {
  const id = Number(karyawanId);
  pin = String(pin || '').trim();
  if (!id) throw new Error('Pilih nama karyawan dari daftar');
  if (!pin) throw new Error('PIN wajib diisi');
  const u = rpc_('meet_login', { p_id: id, p_pin: pin });
  if (!u || u.error) throw new Error((u && u.error) || 'Login gagal');
  return u;
}

function iso_(d) {
  if (!d) return '';
  const t = new Date(d);
  return isNaN(t.getTime()) ? '' : t.toISOString();
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
